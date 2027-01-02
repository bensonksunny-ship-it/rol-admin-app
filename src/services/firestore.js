import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  setDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  Timestamp,
  writeBatch,
  serverTimestamp,
  onSnapshot,
  increment,
  getDocsFromServer,
  arrayUnion,
  arrayRemove,
  deleteField,
  runTransaction,
  FieldPath,
} from 'firebase/firestore'
import { isYesAnswer } from '../constants/applicationReviewTemplates'
import { activeFormQuestions, normalizeCustomQuestion, FORM_KEYS } from '../constants/applicationFormQuestions'
import { normalizeLayout } from '../constants/applicationFormLayout'
import { EXAM_SET_KEYS, normalizeExamBank, normalizeExamSet, examSetComplete, pickExamSet, gradeExam } from '../constants/baptismExam'
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage'
import { auth, db, storage, functions, httpsCallable } from '../lib/firebase'
import { ROLES, deriveRoleFromPositions, departmentNameVariants } from '../constants/roles'
import { renameEventParticipants } from '../utils/caringEventNames'
import { isNewYearEvent, eventNewYearThemeOn, newYearOf, newYearThemeEnd, newYearThemeLive } from '../utils/newYearTheme'
import { categorizeMemberByAttendance } from '../utils/cellMemberCategory'
import { unlockDocId } from '../utils/financeEntryLock'
import { normalizeEngagementType } from '../utils/pcsEngagement'
import { subDeptMatchKey } from '../utils/subDeptMatch'
import { mergeFamilyIntoProfile } from '../utils/familyDetails'
import { applicationPcsTargets, mergeVerifiedValues, describeSyncedFields } from '../utils/applicationPcsSync'
import { userLinksToCellGroup } from '../utils/cellReportPermissions'
import { SCHEDULER_FIELDS, schedulerFields, schedulerStamp } from '../utils/songScheduler'
import { splitNames } from '../utils/programPeople'
import { TEMP_ACCESS_COLLECTION, TEMP_ACCESS_LOG_COLLECTION, TEMP_ACCESS_GRANTEE_DEPARTMENT, MAX_TEMP_ACCESS_HOURS, isGrantableDepartment } from '../utils/tempAccess'
import { normalizeMemberName, cellConflictMessage } from '../utils/cellDuplicates'
import { couplePartnerOf, dedupeBaptismParticipants } from '../constants/caringEvents'
import { extractApplicationDocuments, sharedDocsFingerprint, mergeIntoVault, vaultToSharedDocuments, applicationDisplayName, sharedDocTypeLabel } from '../utils/sharedDocuments'
import { resolveCertificateFields } from '../utils/baptismCertificate'
// Firestore's writes reject any `undefined` field value, including ones nested inside
// array elements (e.g. one row of a dynamically-built assignments array). Recursively
// drops them so payloads assembled from loosely-typed UI state can't fail the write.
// Leaves Timestamp/FieldValue instances (anything not a plain object/array) untouched.
function stripUndefinedDeep(value) {
  if (Array.isArray(value)) return value.map(stripUndefinedDeep)
  if (value !== null && typeof value === 'object' && value.constructor === Object) {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue
      out[k] = stripUndefinedDeep(v)
    }
    return out
  }
  return value
}

function normalizeGlobalRole(v) {
  const s = v == null ? '' : String(v).trim()
  if (s === 'FOUNDER') return s
  return ''
}

const toDate = (v) => (v?.toDate ? v.toDate() : v)

// ── Visitor-first rule ──────────────────────────────────────────────────────
// Every new person enters through D-Light Visitor Entry. Roster adds (cell,
// department, worship) must link an existing directory record; this error is
// thrown — and shown by the calling screen — when one tries to create a person
// from a typed name instead. `createdSource` tags where each new record came from:
// 'visitor_form' | 'cell_leader' | 'admin_import' | 'pcs_direct'.
export const VISITOR_REQUIRED_MESSAGE =
  'Pick this person from the People Directory. New people must first be registered through D-Light Visitor Entry.'
function requireLinkedPerson(...ids) {
  if (!ids.some(Boolean)) throw new Error(VISITOR_REQUIRED_MESSAGE)
}

// Number-one Cell rule: a person is on only one cell roster. Thrown by every add /
// reactivate / transfer path; its message names the cell they're already in.
export class CellMemberConflictError extends Error {
  constructor(cellName, cellId) {
    super(cellConflictMessage(cellName))
    this.name = 'CellMemberConflictError'
    this.cellId = cellId
    this.cellName = cellName
  }
}
// A cell leader is also a member of their own cell, so their roster row can't be
// removed, deactivated or transferred while they lead it.
export class CellLeaderMemberError extends Error {
  constructor(memberName, cellName) {
    super(`${memberName || 'This person'} leads ${cellName || 'this cell'}, and a leader stays on its roster. Appoint a new leader first.`)
    this.name = 'CellLeaderMemberError'
  }
}
export const isCellMemberConflict = (err) => err?.name === 'CellMemberConflictError' || err?.name === 'CellLeaderMemberError'

// Users (read/update by auth)
export async function getUser(uid) {
  const ref = doc(db, 'users', uid)
  const snap = await getDoc(ref)
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export async function updateUser(uid, data) {
  await updateDoc(doc(db, 'users', uid), data)
}

// Department assignments (e.g., D Light Assign tab)
export async function getDepartmentAssignments(departmentSlug) {
  if (!db || !departmentSlug) return null
  const ref = doc(db, 'department_assignments', String(departmentSlug))
  const snap = await getDoc(ref)
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export async function setDepartmentAssignments(departmentSlug, payload) {
  if (!db || !departmentSlug) return
  const ref = doc(db, 'department_assignments', String(departmentSlug))
  await setDoc(ref, payload, { merge: true })
}

// D-Light Assign tab — per-Sunday duty assignments, one doc per service date
// (doc id = 'YYYY-MM-DD'). Distinct from the generic, undated
// department_assignments doc above, which other departments' Assign tabs still use.
const DLIGHT_ASSIGNMENTS_COLLECTION = 'dlight_assignments'

export async function getDlightAssignmentsForDate(serviceDate) {
  if (!db || !serviceDate) return null
  const id = String(serviceDate).slice(0, 10)
  const snap = await getDoc(doc(db, DLIGHT_ASSIGNMENTS_COLLECTION, id))
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export async function setDlightAssignmentsForDate(serviceDate, assignments, updatedBy) {
  if (!db || !serviceDate) return
  const id = String(serviceDate).slice(0, 10)
  await setDoc(doc(db, DLIGHT_ASSIGNMENTS_COLLECTION, id), {
    serviceDate: id,
    assignments,
    updatedAt: Timestamp.now(),
    updatedBy: updatedBy || 'unknown',
  }, { merge: true })
}

/**
 * Every saved D-Light duty roster, newest Sunday first — backs the Archives tab.
 * Ordered by the `serviceDate` field rather than doc id so a doc written before
 * that field existed still sorts correctly once backfilled.
 */
export async function getDlightAssignmentsArchive(maxWeeks = 104) {
  if (!db) return []
  const q = query(
    collection(db, DLIGHT_ASSIGNMENTS_COLLECTION),
    orderBy('serviceDate', 'desc'),
    limit(maxWeeks)
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      serviceDate: data.serviceDate || d.id,
      assignments: data.assignments && typeof data.assignments === 'object' ? data.assignments : {},
      updatedAt: toDate(data.updatedAt),
      updatedBy: data.updatedBy || '',
    }
  })
}

// Users – admin management helpers
export async function getAllUsers() {
  if (!db) return []
  const snap = await getDocs(collection(db, 'users'))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

// Logins that signed in but have no users/{uid} profile yet (Founder-only read).
export async function getPendingLogins() {
  if (!db) return []
  const snap = await getDocs(collection(db, 'pending_logins'))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

function normalizePositions(positions) {
  if (!Array.isArray(positions)) return []
  return positions
    .filter((p) => p && (p.department || p.position || p.role))
    .slice(0, 10)
    .map((p) => {
      const out = {
        department: String(p.department || ''),
      }
      // new schema
      if (p.role != null && p.role !== '') out.role = String(p.role)
      // legacy schema
      if (p.position != null && p.position !== '') out.position = String(p.position)
      return out
    })
}

export async function createUserByAdmin(data) {
  if (!db) return null
  const positions = normalizePositions(data.positions)
  const depts = positions.length
    ? [...new Set(positions.map((p) => p.department).filter(Boolean))]
    : (Array.isArray(data.departments) ? data.departments : data.department ? [data.department] : [])
  const globalRole = normalizeGlobalRole(data.globalRole)
  const role = data.role != null && data.role !== '' ? data.role : (positions.length ? deriveRoleFromPositions(positions) : 'Viewer')
  const ref = await addDoc(collection(db, 'users'), {
    name: data.name || '',
    email: (data.email || '').toLowerCase(),
    phone: data.phone || '',
    membershipNumber: data.membershipNumber || '',
    role,
    globalRole: globalRole || null,
    department: depts[0] || data.department || '',
    departments: depts,
    positions,
    cellGroup: data.cellGroup || '',
    cellId: data.cellId || '',
    status: data.status || 'active',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateUserByAdmin(id, data) {
  if (!db || !id) return
  const positions = data.positions !== undefined ? normalizePositions(data.positions) : undefined
  const depts = positions !== undefined
    ? [...new Set(positions.map((p) => p.department).filter(Boolean))]
    : undefined
  const globalRole = data.globalRole !== undefined ? normalizeGlobalRole(data.globalRole) : undefined
  const role = data.role !== undefined
    ? String(data.role)
    : (positions !== undefined && positions.length ? deriveRoleFromPositions(positions) : undefined)
  const department = depts && depts[0] ? depts[0] : (data.department !== undefined ? data.department : undefined)
  const payload = {
    name: data.name !== undefined ? String(data.name) : undefined,
    email: data.email !== undefined ? String(data.email).toLowerCase() : undefined,
    phone: data.phone !== undefined ? String(data.phone) : undefined,
    membershipNumber: data.membershipNumber !== undefined ? String(data.membershipNumber) : undefined,
    role: role !== undefined ? role : (data.role !== undefined ? String(data.role) : undefined),
    globalRole: globalRole !== undefined ? (globalRole || null) : undefined,
    department,
    departments: depts !== undefined ? depts : (data.departments !== undefined ? (Array.isArray(data.departments) ? data.departments : [data.departments].filter(Boolean)) : undefined),
    positions: positions !== undefined ? positions : undefined,
    cellGroup: data.cellGroup !== undefined ? String(data.cellGroup) : undefined,
    cellId: data.cellId !== undefined ? String(data.cellId) : undefined,
    status: data.status !== undefined ? String(data.status) : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, 'users', id), clean)
}

export async function setUserStatus(id, status) {
  if (!db || !id) return
  await updateDoc(doc(db, 'users', id), { status })
}

// Departments
export async function getDepartments() {
  const snap = await getDocs(collection(db, 'departments'))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

export async function getDepartment(id) {
  const ref = doc(db, 'departments', id)
  const snap = await getDoc(ref)
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export async function createDepartment(data) {
  const ref = await addDoc(collection(db, 'departments'), {
    ...data,
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateDepartment(id, data) {
  await updateDoc(doc(db, 'departments', id), data)
}

// Tasks
export async function getTasks(filters = {}) {
  let q = collection(db, 'tasks')
  const constraints = []
  if (filters.department) constraints.push(where('department', '==', filters.department))
  if (filters.status) constraints.push(where('status', '==', filters.status))
  if (constraints.length) q = query(q, ...constraints, orderBy('createdAt', 'desc'))
  else q = query(q, orderBy('createdAt', 'desc'))
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, deadline: toDate(data.deadline) }
  })
}

export async function createTask(data) {
  const ref = await addDoc(collection(db, 'tasks'), {
    ...data,
    deadline: data.deadline ? Timestamp.fromDate(new Date(data.deadline)) : null,
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateTask(id, data) {
  const payload = { ...data }
  if (data.deadline) payload.deadline = Timestamp.fromDate(new Date(data.deadline))
  await updateDoc(doc(db, 'tasks', id), payload)
}

export async function deleteTask(id) {
  await deleteDoc(doc(db, 'tasks', id))
}

// Status transitions for the global To-Do List (ToDoListCard) — stamp their own
// timestamp so completed/turned-down items can still be shown (greyed out) for their
// 30-day retention window instead of disappearing the instant they're actioned.
export async function markTaskCompleted(id) {
  await updateDoc(doc(db, 'tasks', id), { status: 'Completed', completedAt: Timestamp.now() })
}

export async function markTaskTurnedDown(id) {
  await updateDoc(doc(db, 'tasks', id), { status: 'Turned Down', turnedDownAt: Timestamp.now() })
}

function taskDocToRecord(d) {
  const data = d.data()
  return {
    id: d.id,
    ...data,
    deadline: toDate(data.deadline),
    createdAt: toDate(data.createdAt),
    completedAt: toDate(data.completedAt),
    turnedDownAt: toDate(data.turnedDownAt),
  }
}

export function subscribeTasksByDepartment(department, onChange) {
  if (!db || !department) return () => {}
  const q = query(collection(db, 'tasks'), where('department', '==', department), orderBy('createdAt', 'desc'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map(taskDocToRecord))
  }, () => {})
}

// Live feed for My Workspace's To-Do List — pass `null` for "no department filter"
// (Founder: every task); pass an array to scope to just those departments. No
// orderBy here on purpose: a Firestore `in` filter combined with orderBy on a
// different field needs a composite index, so callers sort the results themselves.
export function subscribeTasksForDepartments(departments, onChange) {
  if (!db) return () => {}
  if (Array.isArray(departments) && departments.length === 0) {
    onChange([])
    return () => {}
  }
  const q = Array.isArray(departments)
    ? query(collection(db, 'tasks'), where('department', 'in', departments.slice(0, 30)))
    : collection(db, 'tasks')
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map(taskDocToRecord))
  }, () => {})
}

// SP Office Control Center → Follow-up desk: tasks the office secretary assigned to
// other departments (spOfficeFollowUp: true). Each one still lives under its target
// `department`, so it lands on that department's own To-Do ribbon as usual; the
// flag is what lets SP Office read back just these (see firestore.rules /tasks).
export function subscribeSpOfficeFollowUps(onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, 'tasks'), where('spOfficeFollowUp', '==', true))
  return onSnapshot(q, (snap) => onChange(snap.docs.map(taskDocToRecord)),
    (err) => { console.error('subscribeSpOfficeFollowUps:', err); onError?.(err) })
}

// Real-time listener for cell-leader referrals sent to the Caring department
export function subscribeCellMemberReferralTasks(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, 'tasks'), where('department', '==', 'Caring'))
  return onSnapshot(q, (snap) => {
    const all = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    onChange(all.filter(t =>
      t.status !== 'Completed' &&
      t.status !== 'Dismissed' &&
      (t.cellMemberReferral === true || (t.notes && t.notes.includes('Referred from Cell')))
    ))
  }, () => {})
}

// Real-time listener for pending PCS referral tasks sent to the Cell department
export function subscribePCSReferralTasks(onChange) {
  if (!db) return () => {}
  const q = query(
    collection(db, 'tasks'),
    where('department', '==', 'Cell')
  )
  return onSnapshot(q, (snap) => {
    const all = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    onChange(all.filter(t =>
      t.status !== 'Completed' &&
      (t.pcsReferral === true || (t.notes && t.notes.includes('Referred from Caring PCS')))
    ))
  }, () => {})
}

// Real-time listener for "consult D Light Director" requests raised from the Cell
// Director's Unassigned drawer — read by both Cell (for the row status badge) and
// D Light (to respond with a recommendation).
export function subscribeCellDlightConsultTasks(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, 'tasks'), where('department', '==', 'D Light'))
  return onSnapshot(q, (snap) => {
    const all = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    onChange(all.filter(t => t.cellAssignConsult === true && t.status !== 'Completed'))
  }, () => {})
}

// Department entries (director data: team, budget, participation – same data for pastor insights)
export async function getDepartmentEntries(department, filters = {}) {
  if (!db) return []
  const constraints = [where('department', '==', department)]
  if (filters.period) constraints.push(where('period', '==', filters.period))
  let q = query(
    collection(db, 'department_entries'),
    ...constraints,
    orderBy('createdAt', 'desc')
  )
  if (filters.limit) q = query(q, limit(filters.limit))
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, createdAt: toDate(data.createdAt) }
  })
}

export async function addDepartmentEntry(data) {
  if (!db) return null
  const ref = await addDoc(collection(db, 'department_entries'), {
    ...data,
    createdAt: Timestamp.now(),
  })
  return ref.id
}

// Worship detailed budget items (spreadsheet-style budget for the department)
export async function getWorshipBudgetItems(department) {
  if (!db) return []
  const q = query(
    collection(db, 'worship_budget_items'),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, createdAt: toDate(data.createdAt) }
  })
  // Sort similar to Excel view: by category then subCategory then description
  list.sort((a, b) => {
    const cat = (a.category || '').localeCompare(b.category || '')
    if (cat !== 0) return cat
    const sub = (a.subCategory || '').localeCompare(b.subCategory || '')
    if (sub !== 0) return sub
    return (a.description || '').localeCompare(b.description || '')
  })
  return list
}

export async function addWorshipBudgetItem(department, data, addedBy) {
  if (!db) return null
  const payload = {
    department,
    category: data.category || '',
    subCategory: data.subCategory || '',
    description: data.description || '',
    quantity: Number(data.quantity) || 0,
    unitCost: Number(data.unitCost) || 0,
    totalCost: Number(data.totalCost ?? data.quantity * data.unitCost) || 0,
    type: data.type || '',
    expectedDate: data.expectedDate || '',
    notes: data.notes || '',
    addedBy: addedBy || 'unknown',
    createdAt: Timestamp.now(),
  }
  const ref = await addDoc(collection(db, 'worship_budget_items'), payload)
  return ref.id
}

export async function updateWorshipBudgetItem(id, data) {
  if (!db) return
  const payload = { ...data }
  if (payload.quantity != null) payload.quantity = Number(payload.quantity) || 0
  if (payload.unitCost != null) payload.unitCost = Number(payload.unitCost) || 0
  if (payload.totalCost != null) payload.totalCost = Number(payload.totalCost) || 0
  await updateDoc(doc(db, 'worship_budget_items', id), payload)
}

export async function deleteWorshipBudgetItem(id) {
  if (!db) return
  await deleteDoc(doc(db, 'worship_budget_items', id))
}

// Worship Songs Directory
const WORSHIP_SONGS_COLLECTION = 'worship_songs'

export async function getWorshipSongs() {
  if (!db) return []
  const snap = await getDocs(query(collection(db, WORSHIP_SONGS_COLLECTION), orderBy('title', 'asc')))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

export async function addWorshipSong(data, addedBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, WORSHIP_SONGS_COLLECTION), {
    title: data.title || '',
    artist: data.artist || '',
    key: data.key || '',
    tempo: data.tempo ? Number(data.tempo) : null,
    notes: data.notes || '',
    sections: Array.isArray(data.sections) ? data.sections : [],
    blocks: Array.isArray(data.blocks) ? data.blocks : [],
    rawText: data.rawText || '',
    designedBy: data.designedBy || addedBy || '',
    createdBy: addedBy || '',
    // Owner key for the Songs Directory's "My songs" view (older songs only have names).
    createdByUid: auth?.currentUser?.uid || '',
    createdAt: serverTimestamp(),
  })
  return ref.id
}

export async function updateWorshipSong(id, data) {
  if (!db || !id) return
  await updateDoc(doc(db, WORSHIP_SONGS_COLLECTION, id), { ...data })
}

export async function deleteWorshipSong(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, WORSHIP_SONGS_COLLECTION, id))
}

// Sunday Ministry team members (director's team list)
const SUNDAY_MINISTRY_DEPT = 'Sunday Ministry'
export async function getSundayMinistryTeamMembers(options = {}) {
  if (!db) return []
  const q = query(
    collection(db, 'sunday_ministry_team_members'),
    where('department', '==', SUNDAY_MINISTRY_DEPT)
  )
  const snap = await getDocs(q)
  let list = snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, createdAt: toDate(data.createdAt) }
  })
  list.sort((a, b) => (a.memberSince || '').localeCompare(b.memberSince || ''))
  if (options.former === true) list = list.filter((m) => m.isFormer)
  if (options.former === false) list = list.filter((m) => !m.isFormer)
  return list
}

export async function addSundayMinistryTeamMember(data, addedBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, 'sunday_ministry_team_members'), {
    department: SUNDAY_MINISTRY_DEPT,
    name: data.name,
    memberSince: data.memberSince || new Date().toISOString().slice(0, 10),
    isFormer: data.isFormer ?? false,
    addedBy: addedBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateSundayMinistryTeamMember(id, data) {
  if (!db) return
  await updateDoc(doc(db, 'sunday_ministry_team_members', id), data)
}

export async function deleteSundayMinistryTeamMember(id) {
  if (!db) return
  await deleteDoc(doc(db, 'sunday_ministry_team_members', id))
}

// Sunday Ministry budget items (spreadsheet-style)
export async function getSundayMinistryBudgetItems() {
  if (!db) return []
  const q = query(
    collection(db, 'sunday_ministry_budget_items'),
    where('department', '==', SUNDAY_MINISTRY_DEPT)
  )
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, createdAt: toDate(data.createdAt) }
  })
  list.sort((a, b) => (a.category || '').localeCompare(b.category || ''))
  return list
}

export async function addSundayMinistryBudgetItem(data, addedBy) {
  if (!db) return null
  const payload = {
    department: SUNDAY_MINISTRY_DEPT,
    category: data.category || '',
    subCategory: data.subCategory || '',
    description: data.description || '',
    quantity: Number(data.quantity) || 0,
    unitCost: Number(data.unitCost) || 0,
    totalCost: Number(data.totalCost ?? data.quantity * data.unitCost) || 0,
    type: data.type || '',
    expectedDate: data.expectedDate || '',
    notes: data.notes || '',
    addedBy: addedBy || 'unknown',
    createdAt: Timestamp.now(),
  }
  const ref = await addDoc(collection(db, 'sunday_ministry_budget_items'), payload)
  return ref.id
}

export async function updateSundayMinistryBudgetItem(id, data) {
  if (!db) return
  const payload = { ...data }
  if (payload.quantity != null) payload.quantity = Number(payload.quantity) || 0
  if (payload.unitCost != null) payload.unitCost = Number(payload.unitCost) || 0
  if (payload.totalCost != null) payload.totalCost = Number(payload.totalCost) || 0
  await updateDoc(doc(db, 'sunday_ministry_budget_items', id), payload)
}

export async function deleteSundayMinistryBudgetItem(id) {
  if (!db) return
  await deleteDoc(doc(db, 'sunday_ministry_budget_items', id))
}

// Worship team members (director's full team list + former members)
// No orderBy to avoid composite index; sort in memory
export async function getWorshipTeamMembers(department, options = {}) {
  if (!db) return []
  const q = query(
    collection(db, 'worship_team_members'),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  let list = snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, createdAt: toDate(data.createdAt) }
  })
  list.sort((a, b) => (a.memberSince || '').localeCompare(b.memberSince || ''))
  if (options.former === true) list = list.filter((m) => m.isFormer === true)
  if (options.former === false) list = list.filter((m) => m.isFormer !== true)
  return list
}

export async function addWorshipTeamMember(department, data, addedBy) {
  if (!db) return null
  requireLinkedPerson(data.visitorId, data.personId)
  const ref = await addDoc(collection(db, 'worship_team_members'), {
    department,
    name: data.name,
    // Foreign-key binding to the People Directory — previously dropped entirely even
    // when the caller supplied them (the Add Member picker always passed a visitorId),
    // leaving every newly-added team member permanently disconnected from their
    // underlying directory record, matched only by name string thereafter.
    visitorId: data.visitorId || '',
    personId: data.personId || '',
    memberSince: data.memberSince || new Date().toISOString().slice(0, 10),
    isFormer: data.isFormer ?? false,
    positions: Array.isArray(data.positions) ? data.positions : [],
    isWorshipDirector: !!data.isWorshipDirector,
    addedBy: addedBy || 'unknown',
    createdSource: data.createdSource || 'admin_import',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateWorshipTeamMember(id, data) {
  if (!db) return
  // updatedAt is the last-resort end date PCS uses for a Former member with no
  // "Former since" date and no rehearsal attendance (see DepartmentHub teamEnd).
  await updateDoc(doc(db, 'worship_team_members', id), { ...data, updatedAt: Timestamp.now() })
}

export async function deleteWorshipTeamMember(id, { department, name } = {}) {
  if (!db) return
  if (department && name) {
    // Batch-delete all docs with this name to eliminate silent duplicates
    const q = query(
      collection(db, 'worship_team_members'),
      where('department', '==', department),
      where('name', '==', name)
    )
    const snap = await getDocs(q)
    const batch = writeBatch(db)
    snap.docs.forEach(d => batch.delete(d.ref))
    await batch.commit()
  } else {
    await deleteDoc(doc(db, 'worship_team_members', id))
  }
}

// Generic department team members (for all other departments)
// Query: department_team_members where department == current department (name).
// Stored fields: department, name, rolePosition, subDepartment (legacy), subDepartments (array), phone, status, memberSince, notes (optional), createdAt.
function normalizeSubDepartments(data) {
  if (Array.isArray(data.subDepartments)) return data.subDepartments.filter(Boolean)
  if (data.subDepartment) return [data.subDepartment]
  return []
}

// Some department rosters ended up with more than one `department_team_members`
// doc for the same person (e.g. assigning a second sub-department re-added them
// instead of updating their record). Collapse those into a single row per person
// — keyed by their linked directory/River Kids id, falling back to name — so the
// roster shows one row with every sub-department tag rather than duplicate rows.
function dedupeTeamMembersList(list) {
  const byId = Array.from(new Map(list.map((m) => [m.id, m])).values())
  const byPerson = new Map()
  for (const m of byId) {
    const key = m.visitorId || (m.childId ? `child:${m.childId}` : '') || `name:${String(m.name || '').trim().toLowerCase()}`
    const existing = byPerson.get(key)
    if (!existing) {
      byPerson.set(key, m)
      continue
    }
    const mergedSubDepts = Array.from(new Set([...(existing.subDepartments || []), ...(m.subDepartments || [])]))
    const primary = (existing.createdAt && m.createdAt && m.createdAt < existing.createdAt) ? m : existing
    byPerson.set(key, { ...primary, subDepartments: mergedSubDepts, subDepartment: mergedSubDepts[0] || primary.subDepartment })
  }
  return Array.from(byPerson.values())
}

export async function getDepartmentTeamMembers(department) {
  if (!db) return []
  const q = query(
    collection(db, 'department_team_members'),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => {
    const data = d.data()
    const rolePosition = data.rolePosition ?? data.role ?? ''
    const subDepts = normalizeSubDepartments(data)
    return {
      id: d.id,
      department: data.department,
      name: data.name,
      displayName: data.displayName || '',
      role: rolePosition,
      rolePosition,
      subDepartment: subDepts[0] || '',
      subDepartments: subDepts,
      phone: data.phone || '',
      status: data.status || 'active',
      memberSince: data.memberSince || '',
      notes: data.notes || '',
      isFormer: data.isFormer ?? false,
      formerDate: data.formerDate || '',
      updatedAt: toDate(data.updatedAt),
      isDirector: data.isDirector ?? false,
      memberType: data.memberType || 'core',
      visitorId: data.visitorId || '',
      source: data.source || '',
      childId: data.childId || '',
      createdAt: toDate(data.createdAt),
    }
  })
  const deduped = dedupeTeamMembersList(list)
  deduped.sort((a, b) => (a.memberSince || '').localeCompare(b.memberSince || ''))
  return deduped
}

export function subscribeDepartmentTeamMembers(department, onChange) {
  if (!db || !department) return () => {}
  const q = query(collection(db, 'department_team_members'), where('department', '==', department))
  return onSnapshot(q, (snap) => {
    const list = snap.docs.map((d) => {
      const data = d.data()
      const rolePosition = data.rolePosition ?? data.role ?? ''
      const subDepts = normalizeSubDepartments(data)
      return {
        id: d.id,
        department: data.department,
        name: data.name,
        displayName: data.displayName || '',
        role: rolePosition,
        rolePosition,
        subDepartment: subDepts[0] || '',
        subDepartments: subDepts,
        phone: data.phone || '',
        status: data.status || 'active',
        memberSince: data.memberSince || '',
        notes: data.notes || '',
        isFormer: data.isFormer ?? false,
        // Tenure end date for former members — see updateDepartmentTeamMember for when
        // this gets stamped, and formatMemberDuration/getMemberTenureEnd in
        // DepartmentHub.jsx for how it caps the "member since" duration instead of
        // letting a former member's tenure keep growing against today.
        formerDate: data.formerDate || '',
        updatedAt: toDate(data.updatedAt),
        isDirector: data.isDirector ?? false,
        memberType: data.memberType || 'core',
        visitorId: data.visitorId || '',
        source: data.source || '',
        childId: data.childId || '',
        createdAt: toDate(data.createdAt),
      }
    })
    const deduped = dedupeTeamMembersList(list)
    deduped.sort((a, b) => (a.memberSince || '').localeCompare(b.memberSince || ''))
    onChange(deduped)
  }, () => {})
}

export async function addDepartmentTeamMember(department, data, addedBy) {
  if (!db) return null
  const subDepts = Array.isArray(data.subDepartments) ? data.subDepartments.filter(Boolean) : (data.subDepartment ? [data.subDepartment] : [])
  requireLinkedPerson(data.visitorId, data.childId)
  const ref = await addDoc(collection(db, 'department_team_members'), {
    department,
    name: data.name || '',
    rolePosition: data.rolePosition ?? data.role ?? '',
    subDepartment: subDepts[0] || '',
    subDepartments: subDepts,
    phone: data.phone || '',
    status: data.status || 'active',
    memberSince: data.memberSince ? String(data.memberSince).slice(0, 10) : new Date().toISOString().slice(0, 10),
    notes: data.notes != null ? String(data.notes) : '',
    isFormer: data.isFormer ?? false,
    // Only meaningful when isFormer is true — caller stamps this to "today" (or an
    // explicit departure date) the moment a member is marked former, so their tenure
    // duration locks there instead of continuing to count against today. See
    // getMemberTenureEnd/formatMemberDuration in DepartmentHub.jsx.
    formerDate: data.isFormer ? (data.formerDate ? String(data.formerDate).slice(0, 10) : new Date().toISOString().slice(0, 10)) : '',
    updatedAt: Timestamp.now(),
    isDirector: data.isDirector ?? false,
    memberType: data.memberType === 'guest' ? 'guest' : 'core',
    // Link references — previously dropped on add, so a member picked from the
    // directory search saved unlinked and showed the "Unlinked" badge until an
    // edit + re-save. `source: 'river_kids'` + `childId` identify a River Kids
    // child (who has no adult visitor record, so `visitorId` stays empty).
    visitorId: data.visitorId || '',
    source: data.source || '',
    childId: data.childId || '',
    addedBy: addedBy || 'unknown',
    createdSource: data.createdSource || 'admin_import',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateDepartmentTeamMember(id, data) {
  if (!db) return
  const subDepts = data.subDepartments !== undefined
    ? (Array.isArray(data.subDepartments) ? data.subDepartments.filter(Boolean) : [])
    : undefined
  const payload = {
    name: data.name != null ? String(data.name) : undefined,
    rolePosition: (data.rolePosition !== undefined || data.role !== undefined) ? (data.rolePosition ?? data.role ?? '') : undefined,
    subDepartment: subDepts !== undefined ? (subDepts[0] || '') : (data.subDepartment != null ? String(data.subDepartment) : undefined),
    subDepartments: subDepts,
    phone: data.phone != null ? String(data.phone) : undefined,
    status: data.status != null ? String(data.status) : undefined,
    memberSince: data.memberSince != null ? String(data.memberSince).slice(0, 10) : undefined,
    notes: data.notes != null ? String(data.notes) : undefined,
    isFormer: data.isFormer !== undefined ? !!data.isFormer : undefined,
    // Caller-driven, not auto-derived here: DepartmentHub.jsx stamps today's date (or
    // an explicit one) when isFormer flips to true, and clears it back to '' when a
    // former member is reactivated — this function has no prior-doc read to detect
    // that transition itself.
    formerDate: data.formerDate !== undefined ? String(data.formerDate) : undefined,
    isDirector: data.isDirector !== undefined ? !!data.isDirector : undefined,
    memberType: data.memberType !== undefined ? (data.memberType === 'guest' ? 'guest' : 'core') : undefined,
    visitorId: data.visitorId !== undefined ? String(data.visitorId) : undefined,
    source: data.source !== undefined ? String(data.source) : undefined,
    childId: data.childId !== undefined ? String(data.childId) : undefined,
    // Legacy former records (marked former before formerDate existed) have no way to
    // know their true departure date; this "last touched" timestamp is the fallback
    // getMemberTenureEnd uses so their tenure stops growing even without one.
    updatedAt: Timestamp.now(),
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, 'department_team_members', id), clean)
}

export async function deleteDepartmentTeamMember(id) {
  if (!db) return
  await deleteDoc(doc(db, 'department_team_members', id))
}

// Assigns additional sub-department(s) to a person already on the roster —
// merges into their existing record instead of the caller inserting a new
// `department_team_members` doc (which used to render as a duplicate row).
export async function addSubDepartmentsToTeamMember(id, subDepartments) {
  if (!db) return
  const subDepts = Array.isArray(subDepartments) ? subDepartments.filter(Boolean) : []
  if (!subDepts.length) return
  await updateDoc(doc(db, 'department_team_members', id), {
    subDepartments: arrayUnion(...subDepts),
  })
}

// Department sub-departments (all departments except Cell & Worship use this)
const DEPARTMENT_SUBDEPARTMENTS_COLLECTION = 'department_sub_departments'

function mapDepartmentSubDepartments(department, snap) {
  const list = snap.docs.map((d) => ({
    id: d.id,
    department,
    name: d.data().name || '',
    servingArea: d.data().servingArea || '',
    // River Kids groups its sub-departments under a fixed set of category keys
    // (see RK_CLASS_GROUPS in DepartmentHub.jsx); every other department leaves
    // this blank and keeps the flat list.
    category: d.data().category || '',
    // Director-set display position (see reorderDepartmentSubDepartments).
    // Rows never reordered have no `order` and fall after ordered ones, by name.
    order: typeof d.data().order === 'number' ? d.data().order : null,
    createdAt: toDate(d.data().createdAt),
  }))
  return sortDepartmentSubDepartments(list)
}

export function sortDepartmentSubDepartments(list) {
  const rank = (sd) => (typeof sd.order === 'number' ? sd.order : Number.POSITIVE_INFINITY)
  return [...list].sort((a, b) => (rank(a) - rank(b)) || (a.name || '').localeCompare(b.name || ''))
}

export async function getDepartmentSubDepartments(department) {
  if (!db || !department) return []
  const q = query(
    collection(db, DEPARTMENT_SUBDEPARTMENTS_COLLECTION),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  return mapDepartmentSubDepartments(department, snap)
}

/** Live version of getDepartmentSubDepartments — sub-departments added, renamed,
 *  reordered or deleted elsewhere show up without a reload. Returns unsubscribe. */
export function subscribeDepartmentSubDepartments(department, callback, onError) {
  if (!db || !department) {
    callback([])
    return () => {}
  }
  const q = query(
    collection(db, DEPARTMENT_SUBDEPARTMENTS_COLLECTION),
    where('department', '==', department)
  )
  return onSnapshot(
    q,
    (snap) => callback(mapDepartmentSubDepartments(department, snap)),
    (err) => {
      console.error('subscribeDepartmentSubDepartments', err)
      if (onError) onError(err)
    }
  )
}

/** Persists display order: writes `order: index` for each id, in the given sequence. */
export async function reorderDepartmentSubDepartments(orderedIds) {
  if (!db || !Array.isArray(orderedIds) || !orderedIds.length) return
  const batch = writeBatch(db)
  orderedIds.forEach((id, index) => {
    batch.update(doc(db, DEPARTMENT_SUBDEPARTMENTS_COLLECTION, id), { order: index })
  })
  await batch.commit()
}

export async function addDepartmentSubDepartment(department, name, addedBy, servingArea = '', category = '') {
  if (!db || !department || !name) return null
  const ref = await addDoc(collection(db, DEPARTMENT_SUBDEPARTMENTS_COLLECTION), {
    department,
    name,
    servingArea: String(servingArea || '').trim(),
    category: String(category || '').trim(),
    addedBy: addedBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

/**
 * Team members keep their sub-departments as name strings, so a rename or delete of
 * the sub-department itself is cascaded onto every member of that department who has
 * it (matched case / spacing / plural tolerant). Member tables, profile popups and
 * the Assign pickers all read the live team subscription, so they update at once.
 * newName = null removes the sub-department from those members instead.
 */
async function cascadeSubDepartmentToTeamMembers(department, oldName, newName) {
  if (!db || !department || !String(oldName || '').trim()) return
  const oldKey = subDeptMatchKey(oldName)
  if (newName != null && subDeptMatchKey(newName) === oldKey && String(newName).trim() === String(oldName).trim()) return
  const snap = await getDocs(query(collection(db, 'department_team_members'), where('department', '==', department)))
  let batch = writeBatch(db)
  let pending = 0
  for (const d of snap.docs) {
    const current = normalizeSubDepartments(d.data())
    if (!current.some((s) => subDeptMatchKey(s) === oldKey)) continue
    const next = []
    for (const s of current) {
      const v = subDeptMatchKey(s) === oldKey ? newName : s
      if (v != null && String(v).trim() && !next.some((x) => subDeptMatchKey(x) === subDeptMatchKey(v))) next.push(String(v).trim())
    }
    batch.update(d.ref, { subDepartments: next, subDepartment: next[0] || '' })
    if (++pending === 450) { await batch.commit(); batch = writeBatch(db); pending = 0 }
  }
  if (pending) await batch.commit()
}

export async function updateDepartmentSubDepartment(id, data) {
  if (!db || !id) return
  const before = data.name != null ? await getDoc(doc(db, DEPARTMENT_SUBDEPARTMENTS_COLLECTION, id)) : null
  const payload = {
    name: data.name != null ? String(data.name) : undefined,
    servingArea: data.servingArea != null ? String(data.servingArea) : undefined,
    category: data.category != null ? String(data.category) : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, DEPARTMENT_SUBDEPARTMENTS_COLLECTION, id), clean)
  if (before?.exists() && clean.name != null) {
    await cascadeSubDepartmentToTeamMembers(before.data().department, before.data().name, clean.name.trim())
  }
}

export async function deleteDepartmentSubDepartment(id) {
  if (!db || !id) return
  const before = await getDoc(doc(db, DEPARTMENT_SUBDEPARTMENTS_COLLECTION, id))
  await deleteDoc(doc(db, DEPARTMENT_SUBDEPARTMENTS_COLLECTION, id))
  if (before.exists()) await cascadeSubDepartmentToTeamMembers(before.data().department, before.data().name, null)
}

// Children roster per department (e.g. River Kids)
const DEPARTMENT_CHILDREN_COLLECTION = 'department_children'

export async function getDepartmentChildren(department) {
  if (!db || !department) return []
  const q = query(collection(db, DEPARTMENT_CHILDREN_COLLECTION), where('department', '==', department))
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => ({
    id: d.id,
    department,
    name: d.data().name || '',
    dob: d.data().dob || '',
    fatherName: d.data().fatherName || '',
    motherName: d.data().motherName || '',
    currentPlace: d.data().currentPlace || '',
    // Legacy docs only ever had a single `group` string — normalize those into a
    // one-item array here so every consumer can treat classGroups as the one true
    // shape regardless of when the record was created.
    classGroups: Array.isArray(d.data().classGroups) ? d.data().classGroups : (d.data().group ? [d.data().group] : []),
    joinedDate: d.data().joinedDate || '',
    joinedVia: d.data().joinedVia || '',
    active: d.data().active !== false,
    createdAt: toDate(d.data().createdAt),
  }))
  list.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
  return list
}

export async function addDepartmentChild(department, childData, addedBy) {
  if (!db || !department || !String(childData?.name || '').trim()) return null
  const name = String(childData.name).trim()
  const ref = await addDoc(collection(db, DEPARTMENT_CHILDREN_COLLECTION), {
    department,
    name,
    dob: childData.dob || '',
    fatherName: (childData.fatherName || '').trim(),
    motherName: (childData.motherName || '').trim(),
    currentPlace: (childData.currentPlace || '').trim(),
    classGroups: Array.isArray(childData.classGroups) ? childData.classGroups : [],
    joinedDate: childData.joinedDate || '',
    joinedVia: childData.joinedVia || '',
    active: true,
    addedBy: addedBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  if (department === 'River Kids') {
    setDoc(doc(db, RIVER_KIDS_LOOKUP_COLLECTION, ref.id), { name }).catch(() => {})
  }
  return ref.id
}

export async function updateDepartmentChild(id, data, department) {
  if (!db || !id) return
  const payload = {}
  if (data.name !== undefined) payload.name = String(data.name || '').trim()
  if (data.active !== undefined) payload.active = data.active !== false
  if (data.dob !== undefined) payload.dob = data.dob || ''
  if (data.fatherName !== undefined) payload.fatherName = (data.fatherName || '').trim()
  if (data.motherName !== undefined) payload.motherName = (data.motherName || '').trim()
  if (data.currentPlace !== undefined) payload.currentPlace = (data.currentPlace || '').trim()
  if (data.classGroups !== undefined) payload.classGroups = Array.isArray(data.classGroups) ? data.classGroups : []
  if (data.joinedDate !== undefined) payload.joinedDate = data.joinedDate || ''
  if (data.joinedVia !== undefined) payload.joinedVia = data.joinedVia || ''
  if (Object.keys(payload).length) await updateDoc(doc(db, DEPARTMENT_CHILDREN_COLLECTION, id), payload)
  // Keep the name-only river_kids_lookup index (used by cross-department team-member
  // search) in step. Only the caller that knows this is a River Kids child passes
  // `department`; others leave the lookup untouched.
  if (department === 'River Kids') {
    if (payload.active === false) {
      deleteDoc(doc(db, RIVER_KIDS_LOOKUP_COLLECTION, id)).catch(() => {})
    } else if (payload.name !== undefined || payload.active === true) {
      const lookup = {}
      if (payload.name !== undefined) lookup.name = payload.name
      setDoc(doc(db, RIVER_KIDS_LOOKUP_COLLECTION, id), lookup, { merge: true }).catch(() => {})
    }
  }
}

export async function deleteDepartmentChild(id) {
  if (!db || !id) return
  await updateDoc(doc(db, DEPARTMENT_CHILDREN_COLLECTION, id), { active: false })
  deleteDoc(doc(db, RIVER_KIDS_LOOKUP_COLLECTION, id)).catch(() => {})
}

// ── River Kids lookup ─────────────────────────────────────────────────────────
// Name-only index of active River Kids children, readable by any signed-in user
// so the team-member picker in every department can offer children by name
// without exposing the full department_children record (DOB, parent names).
// Doc id === the department_children doc id. A doc exists iff the child is active.
// Mirrors the pcs_lookup pattern above.
const RIVER_KIDS_LOOKUP_COLLECTION = 'river_kids_lookup'

export async function getRiverKidsLookup() {
  if (!db) return []
  const snap = await getDocs(collection(db, RIVER_KIDS_LOOKUP_COLLECTION))
  return snap.docs.map((d) => ({ id: d.id, name: d.data().name || '' }))
}

// Bulk-sync active River Kids children into river_kids_lookup (run by a River Kids
// director on the register/attendance tab load). Backfills legacy rosters.
export async function syncAllRiverKidsToLookup(children) {
  if (!db || !Array.isArray(children)) return
  const existing = await getDocs(collection(db, RIVER_KIDS_LOOKUP_COLLECTION))
  const existingById = new Map(existing.docs.map((d) => [d.id, d.data().name || '']))
  const activeIds = new Set()
  const batch = writeBatch(db)
  let dirty = false
  children.forEach((c) => {
    if (c.active === false) return
    activeIds.add(c.id)
    const name = String(c.name || '').trim()
    if (existingById.get(c.id) !== name) {
      batch.set(doc(db, RIVER_KIDS_LOOKUP_COLLECTION, c.id), { name })
      dirty = true
    }
  })
  existing.docs.forEach((d) => {
    if (!activeIds.has(d.id)) { batch.delete(d.ref); dirty = true }
  })
  if (dirty) await batch.commit()
}

// Daily attendance: present[classGroup][childId] = true/false — nested by class/
// group (not a single flat childId map) because a child can now belong to more
// than one classGroup (e.g. Sunday School + River Kids-1); a flat map would have
// conflated the same child's presence across every group tab they appear under.
const DEPARTMENT_CHILD_ATTENDANCE_COLLECTION = 'department_child_attendance'

export async function getDepartmentChildAttendance(department, dateStr) {
  if (!db || !department || !dateStr) return { id: null, department, date: dateStr, present: {} }
  const q = query(
    collection(db, DEPARTMENT_CHILD_ATTENDANCE_COLLECTION),
    where('department', '==', department),
    where('date', '==', String(dateStr).slice(0, 10)),
    limit(1)
  )
  const snap = await getDocs(q)
  if (snap.empty) return { id: null, department, date: dateStr, present: {} }
  const d = snap.docs[0]
  const data = d.data()
  return {
    id: d.id,
    department: data.department,
    date: data.date,
    present: typeof data.present === 'object' && data.present !== null ? data.present : {},
    updatedAt: toDate(data.updatedAt),
  }
}

// `classGroup` scopes the write to that one group's sub-map inside the shared
// department+date doc (read-fresh-merge-write) — every other group's attendance
// already saved for this date is preserved untouched.
export async function setDepartmentChildAttendance(department, dateStr, classGroup, presentForGroup, updatedBy) {
  if (!db || !department || !dateStr || !classGroup) return
  const date = String(dateStr).slice(0, 10)
  const existing = await getDepartmentChildAttendance(department, date)
  const payload = {
    department,
    date,
    present: {
      ...existing.present,
      [classGroup]: presentForGroup && typeof presentForGroup === 'object' ? presentForGroup : {},
    },
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }
  if (existing.id) {
    await updateDoc(doc(db, DEPARTMENT_CHILD_ATTENDANCE_COLLECTION, existing.id), payload)
    return existing.id
  }
  await addDoc(collection(db, DEPARTMENT_CHILD_ATTENDANCE_COLLECTION), {
    ...payload,
    createdAt: Timestamp.now(),
  })
}

// Department events (e.g. Event M) — program / budget / team as text fields
const DEPARTMENT_EVENTS_COLLECTION = 'department_events'

export async function getDepartmentEvents(department) {
  if (!db || !department) return []
  const q = query(collection(db, DEPARTMENT_EVENTS_COLLECTION), where('department', '==', department))
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => {
    const x = d.data()
    return {
      id: d.id,
      department,
      name: x.name || '',
      programs: Array.isArray(x.programs) ? x.programs : [],
      liveCellAttendance: x.liveCellAttendance && typeof x.liveCellAttendance === 'object' ? x.liveCellAttendance : {},
      // Visitors / non-cell walk-ins for the headcount only (never PCS / directory): [{ id, name, eventId }].
      liveNonCellAttendees: Array.isArray(x.liveNonCellAttendees) ? x.liveNonCellAttendees : [],
      program: x.program || '',
      programScheduleStartTime: x.programScheduleStartTime || '',
      budget: x.budget || '',
      team: x.team || '',
      // When / where (Event Management Hub spotlight): date 'YYYY-MM-DD', time 'HH:mm'.
      date: x.date || '',
      time: x.time || '',
      venue: x.venue || '',
      theme: x.theme || '',
      // Publish Event + Enable Christmas / New Year App Theme (see syncEventAppTheme).
      isPublished: x.isPublished === true,
      publishedAt: toDate(x.publishedAt),
      publishedBy: x.publishedBy || '',
      christmasTheme: typeof x.christmasTheme === 'boolean' ? x.christmasTheme : null,
      newYearTheme: typeof x.newYearTheme === 'boolean' ? x.newYearTheme : null,
      createdAt: toDate(x.createdAt),
    }
  })
  list.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0))
  return list
}

export async function addDepartmentEvent(department, name, createdBy, details = {}) {
  if (!db || !department || !String(name || '').trim()) return null
  const ref = await addDoc(collection(db, DEPARTMENT_EVENTS_COLLECTION), {
    department,
    name: String(name).trim(),
    date: String(details.date || ''),
    time: String(details.time || ''),
    venue: String(details.venue || '').trim(),
    theme: String(details.theme || '').trim(),
    program: '',
    programs: [],
    liveCellAttendance: {},
    programScheduleStartTime: '',
    budget: '',
    team: '',
    createdBy: createdBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

// options.mirror === false: skip copying to the event's live share link (used when
// the change came from that link — see useEventLiveSync).
export async function updateDepartmentEvent(id, data, options = {}) {
  if (!db || !id) return
  const payload = {}
  if (data.name !== undefined) payload.name = String(data.name || '').trim()
  if (data.program !== undefined) payload.program = String(data.program || '')
  if (data.programs !== undefined) payload.programs = Array.isArray(data.programs) ? data.programs : []
  if (data.liveCellAttendance !== undefined) payload.liveCellAttendance = data.liveCellAttendance && typeof data.liveCellAttendance === 'object' ? data.liveCellAttendance : {}
  if (data.liveNonCellAttendees !== undefined) payload.liveNonCellAttendees = (Array.isArray(data.liveNonCellAttendees) ? data.liveNonCellAttendees : [])
    .map((a) => ({ id: String(a?.id || ''), name: String(a?.name || '').trim(), eventId: String(a?.eventId || id) }))
    .filter((a) => a.id && a.name)
  if (data.budget !== undefined) payload.budget = String(data.budget || '')
  if (data.team !== undefined) payload.team = String(data.team || '')
  if (data.programScheduleStartTime !== undefined) payload.programScheduleStartTime = String(data.programScheduleStartTime || '')
  for (const k of ['date', 'time', 'venue', 'theme']) {
    if (data[k] !== undefined) payload[k] = String(data[k] || '').trim()
  }
  if (data.isPublished !== undefined) {
    payload.isPublished = data.isPublished === true
    // Who published / when (display name only — shown on the Published badge).
    if (payload.isPublished) { payload.publishedAt = serverTimestamp(); payload.publishedBy = String(data.publishedBy || '') }
    else { payload.unpublishedAt = serverTimestamp(); payload.unpublishedBy = String(data.publishedBy || '') }
  }
  if (data.christmasTheme !== undefined) payload.christmasTheme = data.christmasTheme === true
  if (data.newYearTheme !== undefined) payload.newYearTheme = data.newYearTheme === true
  payload.updatedAt = Timestamp.now()
  await updateDoc(doc(db, DEPARTMENT_EVENTS_COLLECTION, id), payload)
  if (options.mirror !== false) mirrorEventToLive(id, payload).catch(() => {})
}

export async function deleteDepartmentEvent(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, DEPARTMENT_EVENTS_COLLECTION, id))
  // A deleted event's Live Control share link stops working too.
  revokeEventLiveLink(id).catch(() => {})
  // ...and if it was driving the Christmas / New Year app theme, that ends.
  syncEventAppTheme({ id, isPublished: false }).catch(() => {})
}

// Worship schedule by date: one doc per date, assignments = [{ role, memberId, memberName }]
export async function updateWorshipScheduleById(id, data) {
  if (!db || !id) return
  await updateDoc(doc(db, 'worship_schedule', id), data)
}

export async function getAllWorshipSchedules(department) {
  if (!db) return []
  const q = query(collection(db, 'worship_schedule'), where('department', '==', department))
  const snap = await getDocs(q)
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

export async function getWorshipScheduleByDate(department, date) {
  if (!db) return { date, assignments: [] }
  const q = query(
    collection(db, 'worship_schedule'),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  const d = snap.docs.find((doc) => doc.data().date === date)
  return d ? { id: d.id, ...d.data() } : { date, assignments: [], songs: [] }
}

// Worship rehearsals
const WORSHIP_REHEARSALS_COLLECTION = 'worship_rehearsals'

export async function getWorshipRehearsals(department) {
  if (!db) return []
  const q = query(collection(db, WORSHIP_REHEARSALS_COLLECTION), where('department', '==', department))
  const snap = await getDocs(q)
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

export async function getWorshipRehearsalByDate(department, date) {
  if (!db) return null
  const q = query(
    collection(db, WORSHIP_REHEARSALS_COLLECTION),
    where('department', '==', department),
    where('date', '==', date)
  )
  const snap = await getDocs(q)
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() }
}

export async function addWorshipRehearsal(department, data, createdBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, WORSHIP_REHEARSALS_COLLECTION), stripUndefinedDeep({
    department, ...data, createdBy, createdAt: Timestamp.now(),
  }))
  return ref.id
}

export async function updateWorshipRehearsal(id, data) {
  if (!db || !id) return
  await updateDoc(doc(db, WORSHIP_REHEARSALS_COLLECTION, id), stripUndefinedDeep(data))
}

export async function deleteWorshipRehearsal(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, WORSHIP_REHEARSALS_COLLECTION, id))
}

// A worship_schedule doc's `date` is always a Sunday service date — snaps any other
// weekday forward to its nearest Sunday so a stray caller (a free-typed date input, a
// timezone-shifted date string, etc.) can never persist a non-Sunday "service" record
// that Archives/Records would then have to filter back out. Anchored to noon so the
// day-of-week check itself is never off by one from a timezone shift.
function normalizeToSunday(dateStr) {
  const d = new Date(String(dateStr).slice(0, 10) + 'T12:00:00')
  if (isNaN(d.getTime())) return dateStr
  const diff = (7 - d.getDay()) % 7
  d.setDate(d.getDate() + diff)
  // Local date components, not toISOString() (which converts to UTC and can shift
  // the calendar date near midnight in timezones far from UTC).
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export async function setWorshipScheduleByDate(department, date, assignments, updatedBy, extra = {}) {
  if (!db) return null
  const normalizedDate = normalizeToSunday(date)
  const q = query(
    collection(db, 'worship_schedule'),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  const existing = snap.docs.find((doc) => doc.data().date === normalizedDate)
  const payload = stripUndefinedDeep({
    department, date: normalizedDate, assignments, updatedBy: updatedBy || '', updatedAt: Timestamp.now(), ...extra,
  })
  if (existing) {
    await updateDoc(doc(db, 'worship_schedule', existing.id), payload)
    return existing.id
  }
  const ref = await addDoc(collection(db, 'worship_schedule'), payload)
  return ref.id
}

// Live view of one Sunday's worship_schedule doc (Upcoming Sunday) so a song
// scheduled from the Songs Directory shows up without a reload.
export function subscribeWorshipScheduleByDate(department, date, onData, onError) {
  if (!db) { onData({ date, assignments: [], songs: [] }); return () => {} }
  const q = query(collection(db, 'worship_schedule'), where('department', '==', department))
  return onSnapshot(q, (snap) => {
    const d = snap.docs.find((x) => x.data().date === date)
    onData(d ? { id: d.id, ...d.data() } : { date, assignments: [], songs: [] })
  }, onError)
}

// Every worship_schedule doc for a department, live (Songs → Schedule song page).
export function subscribeWorshipSchedules(department, onData, onError) {
  if (!db) { onData([]); return () => {} }
  const q = query(collection(db, 'worship_schedule'), where('department', '==', department))
  return onSnapshot(q, (snap) => onData(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), onError)
}

// Songs Directory / Schedule song → put a directory song into a Sunday setlist,
// strictly on one worship leader's own slot. Songs live on Lead Vocal rows; `leader`
// ({ memberId, memberName } — a worship_team_members entry) must already be rostered
// as a Lead Vocal that Sunday. The song fills that leader's first Lead Vocal row
// without a song; if all of theirs are taken it adds another Lead Vocal row for the
// same leader (a leader can lead several songs). Never touches anyone else's rows.
// Re-reads the schedule right before writing so it only adds to what's saved now.
// `claimSlot` (a leader scheduling for themselves, ahead of the roster): when they
// aren't rostered as a Lead Vocal that Sunday yet, a new Lead Vocal row is added
// for them with the song, i.e. they're put on as a lead for that Sunday.
// Returns 'added' | 'claimed' (added + leader newly put on as Lead Vocal) |
// 'already' (song already in that Sunday's setlist) | 'not-leading'.
const isLeadVocalRole = (r) => /^Lead Vocal(-\d+)?$/.test(String(r || ''))
const cleanScheduleRow = (a) => ({
  role: String(a.role ?? ''), memberId: String(a.memberId ?? ''), memberName: String(a.memberName ?? ''),
  songName: String(a.songName ?? ''), key: String(a.key ?? ''), songId: String(a.songId ?? ''),
  ...schedulerFields(a),
})

export async function scheduleWorshipSong(department, date, song, { leader = null, updatedBy = '', scheduler = null, claimSlot = false } = {}) {
  const sched = await getWorshipScheduleByDate(department, normalizeToSunday(date))
  const list = (sched.assignments || []).map((a) => ({ ...a }))
  const title = String(song.title || '').trim()
  if (list.some((a) => (a.songId && a.songId === song.id) || (!a.songId && title && String(a.songName || '').trim() === title))) return 'already'
  const mine = list.filter((a) => isLeadVocalRole(a.role) && leader?.memberId && a.memberId === leader.memberId)
  if (!mine.length && !(claimSlot && leader?.memberId)) return 'not-leading'
  const songFields = { songName: title, songId: String(song.id || ''), key: String(song.key || ''), ...schedulerStamp(scheduler || { email: updatedBy }) }
  const target = mine.find((a) => !a.songId && !a.songName)
  if (target) Object.assign(target, songFields)
  else {
    const maxIdx = list.reduce((m, a) => {
      if (!isLeadVocalRole(a.role)) return m
      const n = String(a.role).match(/-(\d+)$/)
      return Math.max(m, n ? Number(n[1]) : 1)
    }, 0)
    list.push({ role: `Lead Vocal-${maxIdx + 1}`, memberId: leader.memberId, memberName: mine[0]?.memberName || leader.memberName || '', ...songFields })
  }
  await setWorshipScheduleByDate(department, date, list.map(cleanScheduleRow), updatedBy)
  return mine.length ? 'added' : 'claimed'
}

// Undo from the Schedule song page: takes the song off that row. A row with no
// singer (older scheduling) goes entirely; an extra Lead Vocal row that only existed
// to hold this leader's additional song goes too; a leader's main slot just loses
// its song so they stay rostered.
export async function unscheduleWorshipSong(department, date, role, updatedBy = '') {
  const sched = await getWorshipScheduleByDate(department, normalizeToSunday(date))
  const rows = sched.assignments || []
  const row = rows.find((a) => a.role === role)
  if (!row) return
  const otherSlotsOfSameLeader = row.memberId && isLeadVocalRole(role)
    && rows.some((a) => a.role !== role && isLeadVocalRole(a.role) && a.memberId === row.memberId)
  const list = rows
    .filter((a) => !(a.role === role && (!a.memberId || otherSlotsOfSameLeader)))
    .map((a) => {
      const r = cleanScheduleRow(a)
      if (a.role !== role) return r
      for (const k of SCHEDULER_FIELDS) delete r[k]
      return { ...r, songName: '', key: '', songId: '' }
    })
  await setWorshipScheduleByDate(department, date, list, updatedBy)
}

// ── Media schedule ───────────────────────────────────────────────────────────
// Per-Sunday crew assignments for the Media department's Assign tab — same shape
// and Sunday-only date convention as worship_schedule above. One doc per service
// date: { department: 'Media', date, assignments: [{ subDeptId, role, memberId,
// memberName }], updatedBy, updatedAt }. Rows are generated from the
// department's Sub-Departments; `subDeptId` is the stable key and `role` is the
// sub-department name snapshotted at save time.
export async function getMediaScheduleByDate(date) {
  if (!db) return { date, assignments: [] }
  const q = query(collection(db, 'media_schedule'), where('department', '==', 'Media'))
  const snap = await getDocs(q)
  const d = snap.docs.find((doc) => doc.data().date === date)
  return d ? { id: d.id, ...d.data() } : { date, assignments: [] }
}

// Every Media crew schedule, oldest date first — feeds the Media Hub's coverage
// and serving-load insights.
export async function getMediaSchedules() {
  if (!db) return []
  const q = query(collection(db, 'media_schedule'), where('department', '==', 'Media'))
  const snap = await getDocs(q)
  return snap.docs
    .map((d) => ({ id: d.id, date: d.data().date || '', assignments: Array.isArray(d.data().assignments) ? d.data().assignments : [] }))
    .filter((s) => s.date)
    .sort((a, b) => a.date.localeCompare(b.date))
}

export async function setMediaScheduleByDate(date, assignments, updatedBy) {
  if (!db) return null
  const normalizedDate = normalizeToSunday(date)
  const q = query(collection(db, 'media_schedule'), where('department', '==', 'Media'))
  const snap = await getDocs(q)
  const existing = snap.docs.find((doc) => doc.data().date === normalizedDate)
  const payload = stripUndefinedDeep({
    department: 'Media',
    date: normalizedDate,
    assignments: Array.isArray(assignments) ? assignments : [],
    updatedBy: updatedBy || '',
    updatedAt: Timestamp.now(),
  })
  if (existing) {
    await updateDoc(doc(db, 'media_schedule', existing.id), payload)
    return existing.id
  }
  const ref = await addDoc(collection(db, 'media_schedule'), payload)
  return ref.id
}

// ── Sunday Ministry crew schedule ────────────────────────────────────────────
// Per-Sunday crew assignments for Sunday Ministry's Assign tab (SundayCrew.jsx) —
// same shape and convention as media_schedule above, since sub-departments are
// director-defined (not a fixed list) here too. One doc per service date:
// { department: 'Sunday Ministry', date, assignments: [{ subDeptId, role,
// memberId, memberName }], updatedBy, updatedAt }.
export async function getSundayCrewScheduleByDate(date) {
  if (!db) return { date, assignments: [] }
  const q = query(collection(db, 'sunday_crew_schedule'), where('department', '==', 'Sunday Ministry'))
  const snap = await getDocs(q)
  // Same normalization as the setter, so a date saved as its Sunday is found again.
  const normalizedDate = normalizeToSunday(date)
  const d = snap.docs.find((doc) => doc.data().date === normalizedDate)
  return d ? { id: d.id, ...d.data() } : { date: normalizedDate, assignments: [] }
}

export async function setSundayCrewScheduleByDate(date, assignments, updatedBy) {
  if (!db) return null
  const normalizedDate = normalizeToSunday(date)
  const q = query(collection(db, 'sunday_crew_schedule'), where('department', '==', 'Sunday Ministry'))
  const snap = await getDocs(q)
  const existing = snap.docs.find((doc) => doc.data().date === normalizedDate)
  const payload = stripUndefinedDeep({
    department: 'Sunday Ministry',
    date: normalizedDate,
    assignments: Array.isArray(assignments) ? assignments : [],
    updatedBy: updatedBy || '',
    updatedAt: Timestamp.now(),
  })
  if (existing) {
    await updateDoc(doc(db, 'sunday_crew_schedule', existing.id), payload)
    return existing.id
  }
  const ref = await addDoc(collection(db, 'sunday_crew_schedule'), payload)
  return ref.id
}

// Worship Ministry applications — a review queue, not a direct write into the
// People's Directory/PCS. The Worship Director hands the device to the applicant to
// fill out; submissions land here for the Director to read afterward and manually
// decide what (if anything) to copy into PD/PCS and the Worship Team roster.
const WORSHIP_APPLICATIONS_COLLECTION = 'worship_applications'

export async function getWorshipApplications(department) {
  if (!db) return []
  const q = query(collection(db, WORSHIP_APPLICATIONS_COLLECTION), where('department', '==', department))
  const snap = await getDocs(q)
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0))
}

export async function addWorshipApplication(department, data, submittedBy) {
  if (!db) return null
  const payload = stripUndefinedDeep({
    department,
    ...data,
    status: 'pending',
    submittedBy: submittedBy || '',
    createdAt: Timestamp.now(),
  })
  const ref = await addDoc(collection(db, WORSHIP_APPLICATIONS_COLLECTION), payload)
  return ref.id
}

// ── Application link sent to a candidate ──
// The Worship Director creates an 'invited' application whose doc id is an
// unguessable token; the link /worship-apply?token=… lets the candidate fill the
// form signed-out exactly once (status invited → pending), until it expires.
// Cell group names are copied onto the invite because a signed-out candidate
// can't read cell_groups.
const WORSHIP_INVITE_DAYS = 30

// The candidate is picked from the People Directory (WorshipInviteModal); personId /
// visitorId record which profile the link belongs to.
export async function createWorshipApplicationInvite(department, { candidateName = '', phone = '', cellGroupNames = [], personId = '', visitorId = '' } = {}, createdBy = '') {
  if (!db) throw new Error('No database')
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  const payload = {
    department,
    status: 'invited',
    inviteName: String(candidateName || '').trim(),
    invitePhone: String(phone || '').trim(),
    invitePersonId: personId || '',
    inviteVisitorId: visitorId || '',
    cellGroupNames: (cellGroupNames || []).filter(Boolean),
    createdBy: createdBy || '',
    createdAt: Timestamp.now(),
    expiresAt: Timestamp.fromDate(new Date(Date.now() + WORSHIP_INVITE_DAYS * 24 * 60 * 60 * 1000)),
  }
  await setDoc(doc(db, WORSHIP_APPLICATIONS_COLLECTION, token), payload)
  return { id: token, ...payload }
}

/** Public read by token — works signed-out while the invite is open and unexpired. */
export async function getWorshipApplicationByToken(token) {
  if (!db || !token) return null
  const snap = await getDoc(doc(db, WORSHIP_APPLICATIONS_COLLECTION, token))
  if (!snap.exists()) return null
  const data = snap.data()
  return { id: snap.id, ...data, expiresAt: toDate(data.expiresAt) }
}

/** Candidate submission from the public page — invited → pending, applicant fields only. */
export async function submitWorshipApplicationByToken(token, form) {
  if (!db || !token) throw new Error('Missing link')
  const { directoryPersonId: _p, directoryVisitorId: _v, ...fields } = form || {}
  await updateDoc(doc(db, WORSHIP_APPLICATIONS_COLLECTION, token), stripUndefinedDeep({
    ...fields,
    status: 'pending',
    submittedVia: 'link',
    submittedAt: Timestamp.now(),
  }))
}

export async function updateWorshipApplication(id, data) {
  if (!db || !id) return
  await updateDoc(doc(db, WORSHIP_APPLICATIONS_COLLECTION, id), stripUndefinedDeep(data))
}

export async function deleteWorshipApplication(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, WORSHIP_APPLICATIONS_COLLECTION, id))
}

// Attendance (Sunday Ministry)
export async function getAttendance(filters = {}) {
  let q = collection(db, 'attendance')
  if (filters.year) {
    const start = new Date(filters.year, 0, 1)
    const end = new Date(filters.year, 11, 31, 23, 59, 59)
    q = query(
      q,
      where('date', '>=', Timestamp.fromDate(start)),
      where('date', '<=', Timestamp.fromDate(end)),
      orderBy('date', 'desc')
    )
  } else {
    q = query(q, orderBy('date', 'desc'), limit(100))
  }
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, date: toDate(data.date) }
  })
}

export async function createAttendance(data) {
  const ref = await addDoc(collection(db, 'attendance'), {
    ...data,
    date: Timestamp.fromDate(new Date(data.date)),
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateAttendance(id, data) {
  const payload = { ...data }
  if (data.date) payload.date = Timestamp.fromDate(new Date(data.date))
  await updateDoc(doc(db, 'attendance', id), payload)
}

// Sunday Ministry Plans (one doc per date, sections filled by departments)
export async function getSundayPlan(dateStr) {
  if (!db) return null
  const ref = doc(db, 'sunday_plans', dateStr)
  const snap = await getDoc(ref)
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export async function setSundayPlanSection(dateStr, sectionKey, sectionData) {
  if (!db) return
  const ref = doc(db, 'sunday_plans', dateStr)
  const snap = await getDoc(ref)
  const dateTimestamp = Timestamp.fromDate(new Date(dateStr))
  if (snap.exists()) {
    await updateDoc(ref, {
      [sectionKey]: sectionData,
      updatedAt: Timestamp.now(),
    })
  } else {
    await setDoc(ref, {
      date: dateTimestamp,
      [sectionKey]: sectionData,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
  }
}

export async function setSundayPlanFull(dateStr, data) {
  if (!db) return
  const ref = doc(db, 'sunday_plans', dateStr)
  const dateTimestamp = Timestamp.fromDate(new Date(dateStr))
  const snap = await getDoc(ref)
  const payload = {
    ...data,
    date: dateTimestamp,
    updatedAt: Timestamp.now(),
  }
  if (snap.exists()) {
    await updateDoc(ref, payload)
  } else {
    await setDoc(ref, { ...payload, createdAt: Timestamp.now() })
  }
}

export async function getSundayPlansForYear(year) {
  if (!db) return []
  const start = new Date(year, 0, 1)
  const end = new Date(year, 11, 31, 23, 59, 59)
  const q = query(
    collection(db, 'sunday_plans'),
    where('date', '>=', Timestamp.fromDate(start)),
    where('date', '<=', Timestamp.fromDate(end)),
    orderBy('date', 'desc')
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, date: data.date?.toDate?.() ?? data.date }
  })
}

// Finance Income
export async function getFinanceIncome(filters = {}) {
  let q = collection(db, 'finance_income')
  const constraints = []
  if (filters.startDate && filters.endDate) {
    constraints.push(where('date', '>=', Timestamp.fromDate(filters.startDate)))
    constraints.push(where('date', '<=', Timestamp.fromDate(filters.endDate)))
  } else if (filters.month != null && filters.year != null) {
    const y = filters.year
    const m = filters.month
    const start = new Date(y, m, 1)
    const end = new Date(y, m + 1, 0, 23, 59, 59)
    constraints.push(where('date', '>=', Timestamp.fromDate(start)))
    constraints.push(where('date', '<=', Timestamp.fromDate(end)))
  } else if (filters.year) {
    const start = new Date(filters.year, 0, 1)
    const end = new Date(filters.year, 11, 31, 23, 59, 59)
    constraints.push(where('date', '>=', Timestamp.fromDate(start)))
    constraints.push(where('date', '<=', Timestamp.fromDate(end)))
  }
  if (constraints.length) q = query(q, ...constraints, orderBy('date', 'asc'))
  else q = query(q, orderBy('date', 'asc'), limit(200))
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, date: toDate(data.date) }
  })
}

export async function createFinanceIncome(data) {
  const [y, m, d] = String(data.date).split('-').map(Number)
  const ref = await addDoc(collection(db, 'finance_income'), {
    ...data,
    date: Timestamp.fromDate(new Date(y, m - 1, d)),
    amount: Number(data.amount) || 0,
    createdAt: Timestamp.now(),
  })
  return ref.id
}

// Bulk create for the Income "Paste from Excel" flow. Each chunk is one atomic
// writeBatch, so a paste either lands whole or not at all (per 450-doc chunk) —
// no half-saved paste with rows silently missing. Returns the new ids in input order.
export async function createFinanceIncomeMany(items) {
  const ids = []
  for (let i = 0; i < items.length; i += 450) {
    const batch = writeBatch(db)
    for (const data of items.slice(i, i + 450)) {
      const [y, m, d] = String(data.date).split('-').map(Number)
      const ref = doc(collection(db, 'finance_income'))
      batch.set(ref, {
        ...data,
        date: Timestamp.fromDate(new Date(y, m - 1, d)),
        amount: Number(data.amount) || 0,
        createdAt: Timestamp.now(),
      })
      ids.push(ref.id)
    }
    await batch.commit()
  }
  return ids
}

export async function updateFinanceIncome(id, data) {
  const [y, m, d] = String(data.date).split('-').map(Number)
  await updateDoc(doc(db, 'finance_income', id), {
    ...data,
    date: Timestamp.fromDate(new Date(y, m - 1, d)),
    amount: Number(data.amount) || 0,
    updatedAt: Timestamp.now(),
  })
}

export async function deleteFinanceIncome(id) {
  await deleteDoc(doc(db, 'finance_income', id))
}

/** Removes exactly the given income entries (used to undo an Income-tab paste). */
export async function deleteFinanceIncomeMany(ids) {
  if (!db || !Array.isArray(ids) || !ids.length) return
  for (let i = 0; i < ids.length; i += 450) {
    const batch = writeBatch(db)
    ids.slice(i, i + 450).forEach((id) => batch.delete(doc(db, 'finance_income', id)))
    await batch.commit()
  }
}

/** One Income card's "Save": writes only the changed fields of the changed
 *  entries in that card, atomically. updates = [{ id, data: { date?, amount?,
 *  giverName?, towards?, category? } }] — omitted fields are left untouched. */
export async function batchUpdateFinanceIncome(updates) {
  if (!db || !Array.isArray(updates) || !updates.length) return
  const batch = writeBatch(db)
  updates.forEach(({ id, data }) => {
    const payload = { updatedAt: Timestamp.now() }
    if (data.date != null) {
      const [y, m, d] = String(data.date).split('-').map(Number)
      payload.date = Timestamp.fromDate(new Date(y, m - 1, d))
    }
    if (data.amount != null) payload.amount = Number(data.amount) || 0
    ;['giverName', 'towards', 'category'].forEach((k) => {
      if (data[k] != null) payload[k] = String(data[k]).trim()
    })
    batch.update(doc(db, 'finance_income', id), payload)
  })
  await batch.commit()
}

/** Income tab spreadsheet grids: one cell edit, paste, row delete or undo,
 *  written as a single atomic batch (per 450-write chunk).
 *  ops = { creates: [{ date: 'yyyy-MM-dd', category, amount, giverName, towards }],
 *          updates: [{ id, data }] (same shape as batchUpdateFinanceIncome),
 *          deletes: [id] }. Returns the new ids in `creates` order. */
export async function applyFinanceIncomeOps({ creates = [], updates = [], deletes = [] }) {
  if (!db) return []
  const writes = [
    ...creates.map((data) => ({ kind: 'create', data })),
    ...updates.map((u) => ({ kind: 'update', ...u })),
    ...deletes.map((id) => ({ kind: 'delete', id })),
  ]
  const ids = []
  for (let i = 0; i < writes.length; i += 450) {
    const batch = writeBatch(db)
    writes.slice(i, i + 450).forEach((w) => {
      if (w.kind === 'create') {
        const [y, m, d] = String(w.data.date).split('-').map(Number)
        const ref = doc(collection(db, 'finance_income'))
        ids.push(ref.id)
        batch.set(ref, {
          ...w.data,
          date: Timestamp.fromDate(new Date(y, m - 1, d)),
          amount: Number(w.data.amount) || 0,
          createdAt: Timestamp.now(),
        })
      } else if (w.kind === 'update') {
        const payload = { updatedAt: Timestamp.now() }
        if (w.data.date != null) {
          const [y, m, d] = String(w.data.date).split('-').map(Number)
          payload.date = Timestamp.fromDate(new Date(y, m - 1, d))
        }
        if (w.data.amount != null) payload.amount = Number(w.data.amount) || 0
        ;['giverName', 'towards', 'category', 'paymentMode'].forEach((k) => {
          if (w.data[k] != null) payload[k] = String(w.data[k]).trim()
        })
        batch.update(doc(db, 'finance_income', w.id), payload)
      } else {
        batch.delete(doc(db, 'finance_income', w.id))
      }
    })
    await batch.commit()
  }
  return ids
}

export async function deleteAllFinanceIncomeForMonth(year, month) {
  if (!db) return
  const start = new Date(year, month, 1)
  const end = new Date(year, month + 1, 0, 23, 59, 59)
  const q = query(
    collection(db, 'finance_income'),
    where('date', '>=', Timestamp.fromDate(start)),
    where('date', '<=', Timestamp.fromDate(end))
  )
  const snap = await getDocs(q)
  const batch = writeBatch(db)
  snap.docs.forEach((d) => batch.delete(d.ref))
  await batch.commit()
}

// Finance Expense
export async function getFinanceExpense(filters = {}) {
  let q = collection(db, 'finance_expense')
  const constraints = []
  if (filters.startDate && filters.endDate) {
    constraints.push(where('date', '>=', Timestamp.fromDate(filters.startDate)))
    constraints.push(where('date', '<=', Timestamp.fromDate(filters.endDate)))
  } else if (filters.month != null && filters.year != null) {
    const y = filters.year
    const m = filters.month
    const start = new Date(y, m, 1)
    const end = new Date(y, m + 1, 0, 23, 59, 59)
    constraints.push(where('date', '>=', Timestamp.fromDate(start)))
    constraints.push(where('date', '<=', Timestamp.fromDate(end)))
  } else if (filters.year) {
    const start = new Date(filters.year, 0, 1)
    const end = new Date(filters.year, 11, 31, 23, 59, 59)
    constraints.push(where('date', '>=', Timestamp.fromDate(start)))
    constraints.push(where('date', '<=', Timestamp.fromDate(end)))
  }
  if (constraints.length) q = query(q, ...constraints, orderBy('date', 'asc'))
  else q = query(q, orderBy('date', 'asc'), limit(200))
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, date: toDate(data.date) }
  })
}

// Finance Tally — optional per-month opening-balance anchors. The Tally page normally
// carries the balance forward automatically (all income minus all non-pending expense
// before the month); a doc here overrides the opening balance for its month AND becomes
// the baseline every later month carries forward from. Doc id is the month key "yyyy-MM".
export async function getFinanceTallyAnchors() {
  const snap = await getDocs(collection(db, 'finance_tally'))
  return snap.docs.map((d) => ({ monthKey: d.id, ...d.data() }))
}

export async function setFinanceTallyAnchor(monthKey, { openingBalance, note, updatedBy } = {}) {
  await setDoc(
    doc(db, 'finance_tally', monthKey),
    {
      openingBalance: Number(openingBalance) || 0,
      note: note || '',
      updatedBy: updatedBy || '',
      updatedAt: Timestamp.now(),
    },
    { merge: true }
  )
}

export async function deleteFinanceTallyAnchor(monthKey) {
  await deleteDoc(doc(db, 'finance_tally', monthKey))
}

// ── Advance Payout Requests ───────────────────────────────────────────────────

const ADVANCE_PAYOUT_COLLECTION = 'advance_payout_requests'

export async function createAdvancePayoutRequest(data) {
  const ref = await addDoc(collection(db, ADVANCE_PAYOUT_COLLECTION), {
    ...data,
    status: 'pending',
    createdAt: serverTimestamp(),
    reviewedAt: null,
    reviewedBy: null,
  })
  return ref.id
}

export async function getAdvancePayoutRequests(filters = {}) {
  const constraints = []
  if (filters.status) constraints.push(where('status', '==', filters.status))
  if (filters.departmentSlug) constraints.push(where('departmentSlug', '==', filters.departmentSlug))
  const q = constraints.length
    ? query(collection(db, ADVANCE_PAYOUT_COLLECTION), ...constraints)
    : collection(db, ADVANCE_PAYOUT_COLLECTION)
  const snap = await getDocs(q)
  const data = snap.docs.map(d => {
    const raw = d.data()
    return { id: d.id, ...raw, createdAt: toDate(raw.createdAt), reviewedAt: toDate(raw.reviewedAt) }
  })
  data.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  return data
}

export async function updateAdvancePayoutRequest(id, data) {
  await updateDoc(doc(db, ADVANCE_PAYOUT_COLLECTION, id), {
    ...data,
    reviewedAt: serverTimestamp(),
  })
}

export function listenFinanceExpense(filters = {}, callback, onError) {
  let q = collection(db, 'finance_expense')
  const constraints = []
  if (filters.month != null && filters.year != null) {
    const y = filters.year
    const m = filters.month
    const start = new Date(y, m, 1)
    const end = new Date(y, m + 1, 0, 23, 59, 59)
    constraints.push(where('date', '>=', Timestamp.fromDate(start)))
    constraints.push(where('date', '<=', Timestamp.fromDate(end)))
  }
  if (constraints.length) q = query(q, ...constraints, orderBy('date', 'asc'))
  else q = query(q, orderBy('date', 'asc'), limit(200))
  return onSnapshot(
    q,
    snap => callback(snap.docs.map(d => ({ id: d.id, ...d.data(), date: toDate(d.data().date) }))),
    onError,
  )
}

export async function createFinanceExpense(data) {
  const [y, m, d] = String(data.date).split('-').map(Number)
  const ref = await addDoc(collection(db, 'finance_expense'), {
    ...data,
    date: Timestamp.fromDate(new Date(y, m - 1, d)),
    amount: Number(data.amount) || 0,
    status: data.status || 'pending',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateFinanceExpenseStatus(id, status, approvedBy, reason) {
  await updateDoc(doc(db, 'finance_expense', id), {
    status,
    approvedBy: approvedBy || '',
    approvedAt: Timestamp.now(),
    disapproveReason: status === 'disapproved' ? (reason || '') : '',
  })
}

export async function updateFinanceExpense(id, data) {
  const [y, m, d] = String(data.date).split('-').map(Number)
  await updateDoc(doc(db, 'finance_expense', id), {
    date: Timestamp.fromDate(new Date(y, m - 1, d)),
    department: data.department,
    item: data.item || '',
    billNo: data.billNo || '',
    amount: Number(data.amount) || 0,
    updatedAt: Timestamp.now(),
    // Finance Assistant edits send the bill back to the department for re-confirmation.
    ...(data.deptConfirmation ? { deptConfirmation: data.deptConfirmation, deptConfirmedBy: '', deptRejectReason: '' } : {}),
  })
}

/** Bill number only (department View Entries) — leaves every other field as it is. */
export async function updateFinanceExpenseBillNo(id, billNo) {
  if (!db || !id) return
  await updateDoc(doc(db, 'finance_expense', id), { billNo: String(billNo || '').trim(), updatedAt: Timestamp.now() })
}

export async function deleteFinanceExpense(id) {
  await deleteDoc(doc(db, 'finance_expense', id))
}

// Bulk-delete several finance_expense docs in one atomic batch — used by the
// Expense grid's checkbox "Delete Selected" action. Firestore caps a batch at
// 500 writes; a department card never holds that many rows, so a single batch is
// enough (chunk here if that ever changes).
export async function deleteFinanceExpenseMany(ids = []) {
  if (!db || !ids.length) return
  const batch = writeBatch(db)
  ids.forEach((id) => batch.delete(doc(db, 'finance_expense', id)))
  await batch.commit()
}

// `sheetYear`/`sheetMonth` are optional and independent of `date` — they record which
// month sheet an expense was deliberately entered/kept under, which can differ from its
// transaction date (e.g. a January-dated entry kept under the July sheet on purpose).
// Only ExpensePage.jsx's department cards read/write these fields today; every other
// finance_expense query in this file is untouched and still filters by `date` alone.
export function listenFinanceExpenseBySheet({ year, month }, callback, onError) {
  const q = query(
    collection(db, 'finance_expense'),
    where('sheetYear', '==', year),
    where('sheetMonth', '==', month),
  )
  return onSnapshot(
    q,
    snap => callback(snap.docs.map(d => ({ id: d.id, ...d.data(), date: toDate(d.data().date) }))),
    onError,
  )
}

export async function updateFinanceExpenseSheet(id, { sheetYear, sheetMonth }) {
  await updateDoc(doc(db, 'finance_expense', id), { sheetYear, sheetMonth })
}

// ── Savings ────────────────────────────────────────────────────────────────
// Deposits/withdrawals against fixed savings funds (Emergency Reserve, Building
// Fund, …), tracked in their own collection so they never affect Expense totals.
// Unlike Expense, a fund's balance is a running total that never resets — so
// this listens to the whole collection with no month filter, and SavingsPage
// computes each fund's balance client-side from every one of its transactions.
// A month filter on that page only changes which rows are *displayed*, never
// which ones count toward the balance.

export function listenFinanceSavings(callback, onError) {
  const q = query(collection(db, 'finance_savings'), orderBy('date', 'asc'))
  return onSnapshot(
    q,
    snap => callback(snap.docs.map(d => ({ id: d.id, ...d.data(), date: toDate(d.data().date) }))),
    onError,
  )
}

// One-shot fetch of every savings transaction, no date filter — used by the
// Accounts Hub's "Total Savings" summary card, which (like SavingsPage's own
// banner) is always an all-time balance, never scoped to the Hub's year/month
// picker.
export async function getFinanceSavings() {
  if (!db) return []
  const snap = await getDocs(query(collection(db, 'finance_savings'), orderBy('date', 'asc')))
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, date: toDate(data.date) }
  })
}

export async function createFinanceSavings(data) {
  const [y, m, d] = String(data.date).split('-').map(Number)
  const ref = await addDoc(collection(db, 'finance_savings'), {
    ...data,
    date: Timestamp.fromDate(new Date(y, m - 1, d)),
    amount: Number(data.amount) || 0,
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateFinanceSavings(id, data) {
  const [y, m, d] = String(data.date).split('-').map(Number)
  await updateDoc(doc(db, 'finance_savings', id), {
    date: Timestamp.fromDate(new Date(y, m - 1, d)),
    fund: data.fund,
    type: data.type,
    item: data.item || '',
    reference: data.reference || '',
    amount: Number(data.amount) || 0,
    updatedAt: Timestamp.now(),
  })
}

export async function deleteFinanceSavings(id) {
  await deleteDoc(doc(db, 'finance_savings', id))
}

// Department pages and the Finance Assistant / Accounts category list name some
// departments differently (Cell vs Cell Ministry, …) — match every variant.
export async function getFinanceExpenseByDept(department) {
  if (!db || !department) return []
  const q = query(collection(db, 'finance_expense'), where('department', 'in', departmentNameVariants(department)))
  const snap = await getDocs(q)
  return snap.docs
    .map((d) => {
      const data = d.data()
      return { id: d.id, ...data, date: toDate(data.date) }
    })
    .sort((a, b) => (b.date || 0) - (a.date || 0))
}

export function subscribeFinanceExpenseByDept(department, onChange) {
  if (!db || !department) return () => {}
  const q = query(collection(db, 'finance_expense'), where('department', 'in', departmentNameVariants(department)))
  return onSnapshot(q, (snap) => {
    const entries = snap.docs
      .map((d) => {
        const data = d.data()
        return { id: d.id, ...data, date: toDate(data.date) }
      })
      .sort((a, b) => (b.date || 0) - (a.date || 0))
    onChange(entries)
  }, () => {})
}

export async function approveFinanceWeeklyEntry(id) {
  await updateDoc(doc(db, 'finance_expense', id), {
    status: 'approved',
    approvedAt: Timestamp.now(),
  })
}

export async function approveAllFinanceWeeklyEntries(ids) {
  const batch = writeBatch(db)
  ids.forEach(id => {
    batch.update(doc(db, 'finance_expense', id), {
      status: 'approved',
      approvedAt: Timestamp.now(),
    })
  })
  await batch.commit()
}

// Bills the Finance Assistant enters on a department's behalf carry
// deptConfirmation: 'pending' until that department's Director/Coordinator
// confirms or rejects them. Department-entered bills have no deptConfirmation.
export async function confirmFinanceExpenseByDept(id, confirmedBy) {
  await updateDoc(doc(db, 'finance_expense', id), {
    deptConfirmation: 'confirmed',
    deptConfirmedBy: confirmedBy || '',
    deptConfirmedAt: Timestamp.now(),
    deptRejectReason: '',
  })
}

export async function rejectFinanceExpenseByDept(id, rejectedBy, reason) {
  await updateDoc(doc(db, 'finance_expense', id), {
    deptConfirmation: 'rejected',
    deptConfirmedBy: rejectedBy || '',
    deptConfirmedAt: Timestamp.now(),
    deptRejectReason: reason || '',
  })
}

// Finance Assistant's one-click "receipt received" mark on a single bill —
// every department must hand in the receipt for each transaction.
export async function setFinanceExpenseReceipt(id, received, by) {
  await updateDoc(doc(db, 'finance_expense', id), {
    receiptConfirmed: !!received,
    receiptConfirmedBy: received ? (by || '') : '',
    receiptConfirmedAt: received ? Timestamp.now() : null,
  })
}

/**
 * Weekly entries' bill toggle in one write: received flag (+ who), the Bill No typed
 * when receiving, and — when the physical bill completes the entry — its status
 * ('approved' = added to accounts). Undo calls it with the earlier values.
 * `billNo` / `status` are only written when given.
 */
export async function setFinanceExpenseBillReceived(id, { received, by = '', billNo, status } = {}) {
  await updateDoc(doc(db, 'finance_expense', id), {
    receiptConfirmed: !!received,
    receiptConfirmedBy: received ? by : '',
    receiptConfirmedAt: received ? Timestamp.now() : null,
    ...(billNo !== undefined ? { billNo: String(billNo || '').trim() } : {}),
    ...(status === 'approved' ? { status: 'approved', approvedAt: Timestamp.now() } : status ? { status, approvedAt: null } : {}),
  })
}

// Finance Assistant's sign-off on a whole department's expenses for one period
// (a week or a month). `periodKey` is 'week:yyyy-MM-dd' (week start) or
// 'month:yyyy-MM'; doc id is `${periodKey}_${department}` so re-confirming after
// new bills arrive overwrites the earlier sign-off. Also adds (approves) every
// still-pending bill of that department in the period, in the same batch.
const FINANCE_DEPT_CONFIRMATIONS = 'finance_dept_confirmations'

export async function getFinanceDeptConfirmations(periodKey) {
  if (!db || !periodKey) return []
  const snap = await getDocs(query(collection(db, FINANCE_DEPT_CONFIRMATIONS), where('periodKey', '==', periodKey)))
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, confirmedAt: toDate(data.confirmedAt) }
  })
}

export async function confirmFinanceDeptPeriod({ periodKey, department, expenseIds, pendingIds, total, confirmedBy }) {
  const batch = writeBatch(db)
  pendingIds.forEach((id) => {
    batch.update(doc(db, 'finance_expense', id), { status: 'approved', approvedAt: Timestamp.now() })
  })
  batch.set(doc(db, FINANCE_DEPT_CONFIRMATIONS, `${periodKey}_${department}`.replace(/\//g, '-')), {
    periodKey,
    department,
    expenseIds,
    count: expenseIds.length,
    total: Number(total) || 0,
    confirmedBy: confirmedBy || '',
    confirmedAt: Timestamp.now(),
  })
  await batch.commit()
}

export function subscribePendingDeptExpenseConfirmations(onChange, onError) {
  if (!db) return () => {}
  const q = query(collection(db, 'finance_expense'), where('deptConfirmation', '==', 'pending'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => {
      const data = d.data()
      return { id: d.id, ...data, date: toDate(data.date), createdAt: toDate(data.createdAt) }
    }))
  }, onError || (() => {}))
}

// Finance Voucher Requests
const FINANCE_VOUCHER_REQUESTS_COLLECTION = 'finance_voucher_requests'

export async function getFinanceVoucherRequests(status = 'pending') {
  if (!db) return []
  const q = query(
    collection(db, FINANCE_VOUCHER_REQUESTS_COLLECTION),
    where('status', '==', status),
    orderBy('createdAt', 'desc')
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      date: toDate(data.date),
      category: data.category || '',
      amount: Number(data.amount) || 0,
      description: data.description || '',
      departmentTag: data.departmentTag || '',
      submittedBy: data.submittedBy || '',
      submittedByUid: data.submittedByUid || '',
      status: data.status || 'pending',
      reviewedBy: data.reviewedBy || null,
      reviewedAt: toDate(data.reviewedAt),
      rejectionReason: data.rejectionReason || null,
      createdAt: toDate(data.createdAt),
    }
  })
}

export async function createFinanceVoucherRequest(data) {
  if (!db) return null
  const ref = await addDoc(collection(db, FINANCE_VOUCHER_REQUESTS_COLLECTION), {
    date: Timestamp.fromDate(new Date(data.date)),
    category: data.category || '',
    amount: Number(data.amount) || 0,
    description: data.description || '',
    departmentTag: data.departmentTag || '',
    submittedBy: data.submittedBy || '',
    submittedByUid: data.submittedByUid || '',
    status: 'pending',
    reviewedBy: null,
    reviewedAt: null,
    rejectionReason: null,
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function approveFinanceVoucherRequest(requestId, approvedBy) {
  if (!db || !requestId) return null
  const voucherRef = doc(db, FINANCE_VOUCHER_REQUESTS_COLLECTION, requestId)
  const voucherSnap = await getDoc(voucherRef)
  if (!voucherSnap.exists()) throw new Error('Voucher not found')
  const voucherData = voucherSnap.data()
  const now = Timestamp.now()
  const batch = writeBatch(db)
  batch.update(voucherRef, {
    status: 'approved',
    reviewedBy: approvedBy,
    reviewedAt: now,
  })
  const expenseRef = doc(collection(db, 'finance_expense'))
  batch.set(expenseRef, {
    date: voucherData.date,
    category: voucherData.category,
    amount: voucherData.amount,
    description: voucherData.description,
    departmentTag: voucherData.departmentTag,
    submittedBy: voucherData.submittedBy,
    approvedBy,
    voucherRequestId: requestId,
    createdAt: now,
  })
  await batch.commit()
  return expenseRef.id
}

export async function rejectFinanceVoucherRequest(requestId, rejectedBy, rejectionReason = '') {
  if (!db || !requestId) return
  await updateDoc(doc(db, FINANCE_VOUCHER_REQUESTS_COLLECTION, requestId), {
    status: 'rejected',
    reviewedBy: rejectedBy,
    reviewedAt: Timestamp.now(),
    rejectionReason: rejectionReason || '',
  })
}

// Finance Budget (Budget tab: category, subCategory, description, quantity, unitCost, priority, type, justification, expectedDate)
const FINANCE_BUDGET_COLLECTION = 'finance_budget'

export async function getFinanceBudgetItems() {
  if (!db) return []
  const snap = await getDocs(collection(db, FINANCE_BUDGET_COLLECTION))
  const list = snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      ...data,
      quantity: Number(data.quantity) || 0,
      unitCost: Number(data.unitCost) || 0,
      totalCost: Number(data.totalCost) ?? (Number(data.quantity) || 0) * (Number(data.unitCost) || 0),
      expectedDate: data.expectedDate || '',
    }
  })
  list.sort((a, b) => {
    const c = (a.category || '').localeCompare(b.category || '')
    if (c !== 0) return c
    const s = (a.subCategory || '').localeCompare(b.subCategory || '')
    if (s !== 0) return s
    return (a.description || '').localeCompare(b.description || '')
  })
  return list
}

function financeBudgetPayload(data) {
  const quantity = Number(data.quantity) || 0
  const unitCost = Number(data.unitCost) || 0
  const payload = {
    category: data.category || '',
    subCategory: data.subCategory || '',
    description: data.description || '',
    quantity,
    unitCost,
    totalCost: quantity * unitCost,
    priority: data.priority || 'Medium',
    type: data.type || 'Recurring',
    justification: data.justification || '',
    expectedDate: data.expectedDate || '',
  }
  if (data.department != null && data.department !== '') payload.department = String(data.department)
  return payload
}

export async function getFinanceBudgetItemsByDepartment(department) {
  if (!db || !department) return []
  const q = query(
    collection(db, FINANCE_BUDGET_COLLECTION),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      ...data,
      quantity: Number(data.quantity) || 0,
      unitCost: Number(data.unitCost) || 0,
      totalCost: Number(data.totalCost) ?? (Number(data.quantity) || 0) * (Number(data.unitCost) || 0),
      expectedDate: data.expectedDate || '',
    }
  })
  list.sort((a, b) => {
    const c = (a.category || '').localeCompare(b.category || '')
    if (c !== 0) return c
    const s = (a.subCategory || '').localeCompare(b.subCategory || '')
    if (s !== 0) return s
    return (a.description || '').localeCompare(b.description || '')
  })
  return list
}

export async function addFinanceBudgetItem(data, addedBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, FINANCE_BUDGET_COLLECTION), {
    ...financeBudgetPayload(data),
    status: 'pending',
    addedBy: addedBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateFinanceBudgetItem(id, data) {
  if (!db) return
  await updateDoc(doc(db, FINANCE_BUDGET_COLLECTION, id), financeBudgetPayload(data))
}

export async function updateFinanceBudgetItemStatus(id, status, approvedBy) {
  if (!db) return
  await updateDoc(doc(db, FINANCE_BUDGET_COLLECTION, id), {
    status,
    approvedBy: approvedBy || '',
    approvedAt: Timestamp.now(),
  })
}

export async function deleteFinanceBudgetItem(id) {
  if (!db) return
  await deleteDoc(doc(db, FINANCE_BUDGET_COLLECTION, id))
}

// Founder's yearly budget per department (Accounts → Budget): finance_budget_plans/{year}
// = { year, total, departments: [{ name, amount, percent }],
// expectedIncome: [{ source, amount }], shared, updatedAt, updatedBy }.
// Founder only. Each department's own amount is copied to finance_department_budgets/
// {year}_{department}, once per stored spelling of its name ('Cell', 'Cell Ministry').
const FINANCE_BUDGET_PLANS = 'finance_budget_plans'
const FINANCE_DEPARTMENT_BUDGETS = 'finance_department_budgets'
const departmentBudgetRef = (year, name) => doc(db, FINANCE_DEPARTMENT_BUDGETS, `${year}_${String(name).replace(/\//g, '-')}`)

export async function getDepartmentBudgetPlan(year) {
  if (!db) return null
  const snap = await getDoc(doc(db, FINANCE_BUDGET_PLANS, String(year)))
  return snap.exists() ? snap.data() : null
}

/**
 * Save the year's plan and every department's own copy together. `cleared` = departments left
 * without a budget. If only the copies are refused (their rule is not deployed), the plan is
 * still saved, marked not shared. Returns whether departments can see their amounts.
 */
export async function saveDepartmentBudgetPlan(year, { total, departments, expectedIncome = [], cleared = [] }, by = '') {
  if (!db) throw new Error('Not connected')
  const planRef = doc(db, FINANCE_BUDGET_PLANS, String(year))
  const plan = { year, total, departments, expectedIncome, updatedAt: serverTimestamp(), updatedBy: by }
  const batch = writeBatch(db)
  batch.set(planRef, { ...plan, shared: true })
  cleared.forEach((name) => departmentNameVariants(name).forEach((v) => batch.delete(departmentBudgetRef(year, v))))
  departments.forEach(({ name, amount }) => departmentNameVariants(name).forEach((v) =>
    batch.set(departmentBudgetRef(year, v), { year, department: v, amount, updatedAt: serverTimestamp() })))
  try {
    await batch.commit()
    return true
  } catch (e) {
    if (e?.code !== 'permission-denied') throw e
    await setDoc(planRef, { ...plan, shared: false })
    return false
  }
}

/** One department's assigned budget: [{ year, amount }], amount 0 when none is assigned. */
export async function getAssignedBudgets(department, years) {
  if (!db || !department) return []
  const snaps = await Promise.all(years.map((y) => getDoc(departmentBudgetRef(y, department))))
  return years.map((year, i) => ({ year, amount: Number(snaps[i].data()?.amount) || 0 }))
}

// Event spending (Event Management → Spending section)
const EVENT_SPENDING_COLLECTION = 'event_spending'

export async function getEventSpendingItemsByDepartment(department) {
  if (!db || !department) return []
  const q = query(collection(db, EVENT_SPENDING_COLLECTION), where('department', '==', department))
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      department: data.department || '',
      eventId: data.eventId || '',
      eventName: data.eventName || '',
      amount: Number(data.amount) || 0,
      description: data.description || '',
      itemsPurchased: data.itemsPurchased != null ? String(data.itemsPurchased) : '',
      createdAt: toDate(data.createdAt),
    }
  })
  list.sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0))
  return list
}

export async function addEventSpendingItem(data, addedBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, EVENT_SPENDING_COLLECTION), {
    department: String(data.department || ''),
    eventId: String(data.eventId || ''),
    eventName: String(data.eventName || ''),
    amount: Number(data.amount) || 0,
    description: String(data.description || ''),
    itemsPurchased: String(data.itemsPurchased || ''),
    addedBy: addedBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateEventSpendingItem(id, data) {
  if (!db || !id) return
  const payload = {
    eventId: data.eventId !== undefined ? String(data.eventId || '') : undefined,
    eventName: data.eventName !== undefined ? String(data.eventName || '') : undefined,
    amount: data.amount !== undefined ? Number(data.amount) || 0 : undefined,
    description: data.description !== undefined ? String(data.description || '') : undefined,
    itemsPurchased: data.itemsPurchased !== undefined ? String(data.itemsPurchased || '') : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, EVENT_SPENDING_COLLECTION, id), clean)
}

export async function deleteEventSpendingItem(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, EVENT_SPENDING_COLLECTION, id))
}

// Pastor department updates (Pastor page → Updates subpage: date, notes, pastorRating 1–10, changesSuggested)
const PASTOR_UPDATES_COLLECTION = 'pastor_department_updates'

export async function getDepartmentPastorUpdates(departmentSlug) {
  if (!db || !departmentSlug) return []
  const q = query(
    collection(db, PASTOR_UPDATES_COLLECTION),
    where('department', '==', departmentSlug)
  )
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, ...data, date: data.date || '', createdAt: toDate(data.createdAt) }
  })
  list.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  return list.slice(0, 100)
}

export async function addDepartmentPastorUpdate(data, addedBy, addedByRole) {
  if (!db) return null
  const ref = await addDoc(collection(db, PASTOR_UPDATES_COLLECTION), {
    department: data.department || '',
    date: data.date ? String(data.date).slice(0, 10) : new Date().toISOString().slice(0, 10),
    notes: data.notes || '',
    pastorRating: Math.min(10, Math.max(1, Number(data.pastorRating) || 5)),
    changesSuggested: data.changesSuggested || '',
    addedBy: addedBy || 'unknown',
    addedByRole: addedByRole || '',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateDepartmentPastorUpdate(id, data) {
  if (!db) return
  const payload = {
    date: data.date != null ? String(data.date).slice(0, 10) : undefined,
    notes: data.notes != null ? String(data.notes) : undefined,
    pastorRating: data.pastorRating != null ? Math.min(10, Math.max(1, Number(data.pastorRating))) : undefined,
    changesSuggested: data.changesSuggested != null ? String(data.changesSuggested) : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, PASTOR_UPDATES_COLLECTION, id), clean)
}

export async function deleteDepartmentPastorUpdate(id) {
  if (!db) return
  await deleteDoc(doc(db, PASTOR_UPDATES_COLLECTION, id))
}

// Generic department updates (Department Planning tab → Updates section)
const DEPARTMENT_UPDATES_COLLECTION = 'department_updates'

export async function getDepartmentUpdates(department) {
  if (!db || !department) return []
  const q = query(
    collection(db, DEPARTMENT_UPDATES_COLLECTION),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      department: data.department || '',
      date: data.date || '',
      update: data.update || '',
      actionPlan: data.actionPlan || '',
      createdAt: toDate(data.createdAt),
    }
  })
  list.sort((a, b) => {
    const da = a.date || ''
    const db = b.date || ''
    if (da !== db) return db.localeCompare(da)
    const ca = a.createdAt?.getTime?.() || 0
    const cb = b.createdAt?.getTime?.() || 0
    return cb - ca
  })
  return list
}

export async function addDepartmentUpdate(data, addedBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, DEPARTMENT_UPDATES_COLLECTION), {
    department: String(data.department || ''),
    date: data.date ? String(data.date).slice(0, 10) : new Date().toISOString().slice(0, 10),
    update: data.update || '',
    actionPlan: data.actionPlan || '',
    addedBy: addedBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateDepartmentUpdate(id, data) {
  if (!db) return
  const payload = {
    date: data.date !== undefined ? String(data.date).slice(0, 10) : undefined,
    update: data.update !== undefined ? String(data.update) : undefined,
    actionPlan: data.actionPlan !== undefined ? String(data.actionPlan) : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, DEPARTMENT_UPDATES_COLLECTION, id), clean)
}

export async function deleteDepartmentUpdate(id) {
  if (!db) return
  await deleteDoc(doc(db, DEPARTMENT_UPDATES_COLLECTION, id))
}

// Users by department (to show Director/Coordinator on pastor page)
// Includes users whose primary department or departments array contains this department
export async function getUsersByDepartment(departmentName) {
  if (!db || !departmentName) return []
  const [snapPrimary, snapArray] = await Promise.all([
    getDocs(query(collection(db, 'users'), where('department', '==', departmentName))),
    getDocs(query(collection(db, 'users'), where('departments', 'array-contains', departmentName))),
  ])
  const byId = new Map()
  ;[...snapPrimary.docs, ...snapArray.docs].forEach((d) => byId.set(d.id, { id: d.id, ...d.data() }))
  return Array.from(byId.values())
}

// Department planning board notes (movable notepads on canvas)
const PLANNING_NOTES_COLLECTION = 'department_planning_notes'

export async function getDepartmentPlanningNotes(department) {
  if (!db || !department) return []
  const q = query(
    collection(db, PLANNING_NOTES_COLLECTION),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    const pos = data.position || {}
    const sz = data.size || {}
    return {
      id: d.id,
      noteId: d.id,
      department: data.department,
      content: data.content || '',
      position: { x: Number(pos.x) || 20, y: Number(pos.y) || 20 },
      size: { width: Number(sz.width) || 200, height: Number(sz.height) || 180 },
      rotation: Number(data.rotation) || 0,
      color: data.color || 'yellow',
      createdAt: toDate(data.createdAt),
      updatedAt: toDate(data.updatedAt),
    }
  })
}

export async function addDepartmentPlanningNote(department, data) {
  if (!db) return null
  const now = Timestamp.now()
  const ref = await addDoc(collection(db, PLANNING_NOTES_COLLECTION), {
    department: String(department),
    content: data.content || '',
    position: { x: Number(data.position?.x) || 20, y: Number(data.position?.y) || 20 },
    size: { width: Number(data.size?.width) || 200, height: Number(data.size?.height) || 180 },
    rotation: Number(data.rotation) || 0,
    color: data.color || 'yellow',
    createdAt: now,
    updatedAt: now,
  })
  return ref.id
}

export async function updateDepartmentPlanningNote(id, data) {
  if (!db) return
  const payload = {
    updatedAt: Timestamp.now(),
  }
  if (data.content !== undefined) payload.content = String(data.content)
  if (data.position !== undefined) payload.position = { x: Number(data.position.x) || 0, y: Number(data.position.y) || 0 }
  if (data.size !== undefined) payload.size = { width: Number(data.size.width) || 200, height: Number(data.size.height) || 180 }
  if (data.rotation !== undefined) payload.rotation = Number(data.rotation) || 0
  if (data.color !== undefined) payload.color = String(data.color)
  await updateDoc(doc(db, PLANNING_NOTES_COLLECTION, id), payload)
}

export async function deleteDepartmentPlanningNote(id) {
  if (!db) return
  await deleteDoc(doc(db, PLANNING_NOTES_COLLECTION, id))
}

// Cell department – cell groups and members (cell_groups + cell_groups/{cellId}/members)
const CELL_GROUPS_COLLECTION = 'cell_groups'

export async function getCellGroup(cellId) {
  if (!db || !cellId) return null
  const ref = doc(db, CELL_GROUPS_COLLECTION, cellId)
  const snap = await getDoc(ref)
  if (!snap.exists()) return null
  const data = snap.data()
  return {
    id: snap.id,
    cellId: data.cellId != null && data.cellId !== '' ? String(data.cellId) : snap.id,
    cellName: data.cellName || '',
    leader: data.leader || '',
    leaderPersonId: data.leaderPersonId || '',
    meetingDay: data.meetingDay || '',
    launchDate: data.launchDate || '',
    memberCount: Number(data.memberCount) || 0,
    department: data.department || '',
    status: data.status === 'inactive' ? 'inactive' : 'active',
  }
}

export async function getCellGroups(department) {
  if (!db || !department) return []
  const col = collection(db, CELL_GROUPS_COLLECTION)
  const variants = department === 'Cell' ? ['Cell', 'cell', 'CELL'] : [department]
  const merged = new Map()
  for (const dep of variants) {
    const q = query(col, where('department', '==', dep))
    const snap = await getDocs(q)
    for (const d of snap.docs) merged.set(d.id, d)
  }
  return Array.from(merged.values()).map((d) => {
    const data = d.data()
    return {
      id: d.id,
      cellId: data.cellId != null && data.cellId !== '' ? String(data.cellId) : d.id,
      cellName: data.cellName || '',
      leader: data.leader || '',
      leaderPersonId: data.leaderPersonId || '',
      meetingDay: data.meetingDay || '',
      launchDate: data.launchDate || '',
      memberCount: Number(data.memberCount) || 0,
      department: data.department || '',
      status: data.status === 'inactive' ? 'inactive' : 'active',
    }
  })
}

export async function addCellGroup(data) {
  if (!db) return null
  const ref = doc(collection(db, CELL_GROUPS_COLLECTION))
  const cellIdField = data.cellId != null && String(data.cellId).trim() !== '' ? String(data.cellId).trim() : ref.id
  await setDoc(ref, {
    cellName: data.cellName || '',
    leader: data.leader || '',
    leaderPersonId: data.leaderPersonId || '',
    meetingDay: data.meetingDay || '',
    launchDate: data.launchDate ? String(data.launchDate).slice(0, 10) : '',
    memberCount: 0,
    department: data.department || 'Cell',
    status: data.status === 'inactive' ? 'inactive' : 'active',
    cellId: cellIdField,
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateCellGroup(id, data) {
  if (!db) return
  const payload = {}
  if (data.cellName !== undefined) payload.cellName = String(data.cellName)
  if (data.leader !== undefined) payload.leader = String(data.leader)
  if (data.leaderPersonId !== undefined) payload.leaderPersonId = String(data.leaderPersonId || '')
  if (data.meetingDay !== undefined) payload.meetingDay = String(data.meetingDay)
  if (data.launchDate !== undefined) payload.launchDate = data.launchDate ? String(data.launchDate).slice(0, 10) : ''
  if (data.memberCount !== undefined) payload.memberCount = Number(data.memberCount) || 0
  if (data.status !== undefined) payload.status = data.status === 'inactive' ? 'inactive' : 'active'
  if (data.cellId !== undefined) payload.cellId = String(data.cellId || '').trim() || id
  if (Object.keys(payload).length) await updateDoc(doc(db, CELL_GROUPS_COLLECTION, id), payload)
}

// Put a cell's meetings on an indefinite break, or resume them (utils/cellBreak.js).
// Cell Director / Founder only — enforced in firestore.rules. Reports, roster and
// history are untouched; resuming clears the break fields.
export async function setCellGroupBreak(id, onBreak, { uid = '', name = '' } = {}) {
  if (!db || !id) return null
  const payload = onBreak
    ? { onBreak: true, breakSince: Timestamp.now(), breakSetBy: uid, breakSetByName: name }
    : { onBreak: false, breakSince: null, breakSetBy: uid, breakSetByName: name }
  await updateDoc(doc(db, CELL_GROUPS_COLLECTION, id), payload)
  return payload
}

function cellGroupMembersRef(cellId) {
  return collection(db, CELL_GROUPS_COLLECTION, cellId, 'members')
}

export async function getCellGroupMembers(cellId) {
  if (!db || !cellId) return []
  const snap = await getDocs(cellGroupMembersRef(cellId))
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      name: data.name || '',
      displayName: data.displayName || '',
      birthday: data.birthday || '',
      anniversary: data.anniversary || '',
      phone: data.phone || '',
      email: data.email || '',
      role: data.role || '',
      locality: data.locality || '',
      since: data.since || '',
      leftDate: data.leftDate || '',
      status: data.status === 'inactive' ? 'inactive' : 'active',
      memberCategory: data.memberCategory || '',
      attendanceCountAtExit: Number.isFinite(data.attendanceCountAtExit) ? data.attendanceCountAtExit : null,
      visitorId: data.visitorId || '',
      mergedInto: data.mergedInto || '',
      createdAt: toDate(data.createdAt),
    }
  })
}

export async function getAllCellGroupMembers() {
  if (!db) return []
  const snap = await getDocs(collectionGroup(db, 'members'))
  return snap.docs.map((d) => ({
    id: d.id,
    cellId: d.ref.parent.parent.id,
    name: d.data().name || '',
    displayName: d.data().displayName || '',
    phone: d.data().phone || '',
    visitorId: d.data().visitorId || '',
    createdAt: toDate(d.data().createdAt),
    createdSource: d.data().createdSource || '',
    since: d.data().since || '',
    leftDate: d.data().leftDate || '',
    status: d.data().status === 'inactive' ? 'inactive' : 'active',
    memberCategory: d.data().memberCategory || '',
    attendanceCountAtExit: Number.isFinite(d.data().attendanceCountAtExit) ? d.data().attendanceCountAtExit : null,
    mergedInto: d.data().mergedInto || '',
  }))
}

// Normalise phone to 10 digits — same rule used across the app's other member-matching
// helpers (ShepherdView.jsx, CellDirectorCockpit.jsx) for identifying the same person.
function memberPhoneKey(raw) {
  if (!raw) return ''
  const digits = String(raw).replace(/\D/g, '')
  if (digits.startsWith('91') && digits.length === 12) return digits.slice(2)
  if (digits.startsWith('0') && digits.length === 11) return digits.slice(1)
  return digits.length >= 10 ? digits : ''
}

/**
 * The active roster row (in a cell other than `cellId` and `excludeCellIds`) that is
 * this person — matched by visitorId or normalised name — with its cell's name, or null.
 * Members of closed (inactive) cell groups don't count.
 */
export async function findMemberInOtherCell(cellId, { visitorId, name } = {}, excludeCellIds = []) {
  const nameKey = normalizeMemberName(name)
  if (!db || (!visitorId && !nameKey)) return null
  const hits = (await getAllCellGroupMembers()).filter((m) =>
    m.status !== 'inactive' && !m.mergedInto &&
    m.cellId !== cellId && !excludeCellIds.includes(m.cellId) &&
    ((visitorId && m.visitorId === visitorId) || (nameKey && normalizeMemberName(m.name) === nameKey)))
  for (const hit of hits) {
    let group = null
    try { group = (await getDoc(doc(db, CELL_GROUPS_COLLECTION, hit.cellId))).data() || null } catch { /* unreadable — still counts */ }
    if (group?.status === 'inactive') continue
    return { ...hit, cellName: group?.cellName || group?.name || 'another cell group' }
  }
  return null
}

// The cell's leader as a person: cell_groups.leaderPersonId is a People id, or a
// visitor id when the leader has no People record.
async function getCellLeaderPerson(group) {
  const person = await getPerson(group.leaderPersonId).catch(() => null)
  return { person, visitorId: person ? person.visitorId || '' : group.leaderPersonId || '' }
}

const isCellLeaderRow = (group, leaderVisitorId, row) =>
  [row.name, row.displayName].some((n) => normalizeMemberName(n) === normalizeMemberName(group.leader)) ||
  (!!leaderVisitorId && row.visitorId === leaderVisitorId)

/**
 * Throws if taking `row` off this cell's roster would leave its leader with no active
 * row. A duplicate of the leader can still go, and a closed cell has no leader to protect.
 */
export async function assertNotLastCellLeaderRow(cellId, row) {
  if (!db || !cellId || !row || row.status === 'inactive') return
  const group = (await getDoc(doc(db, CELL_GROUPS_COLLECTION, cellId))).data()
  if (!normalizeMemberName(group?.leader) || group.status === 'inactive') return
  const { visitorId } = await getCellLeaderPerson(group)
  if (!isCellLeaderRow(group, visitorId, row)) return
  const others = (await getCellGroupMembers(cellId)).filter((m) =>
    m.id !== row.id && m.status !== 'inactive' && !m.mergedInto && isCellLeaderRow(group, visitorId, m))
  if (!others.length) throw new CellLeaderMemberError(row.name, group.cellName)
}

/**
 * Puts a cell's leader on its roster if they aren't there: reactivates their old row
 * (keeping its history) or adds a new one. Past attendance matches by name, so a new
 * row still picks it up. Returns { name, status: 'already' | 'reactivated' | 'added' },
 * or {} when the cell has no leader or is closed.
 */
export async function ensureCellLeaderOnRoster(cellId) {
  if (!db || !cellId) return {}
  const group = (await getDoc(doc(db, CELL_GROUPS_COLLECTION, cellId))).data()
  const name = String(group?.leader || '').trim()
  if (!name || group.status === 'inactive') return {}
  const { person, visitorId } = await getCellLeaderPerson(group)
  const rows = (await getAllCellGroupMembers()).filter((m) =>
    m.cellId === cellId && !m.mergedInto && isCellLeaderRow(group, visitorId, m))
  if (rows.some((m) => m.status !== 'inactive')) return { name, status: 'already' }
  if (rows.length) {
    await updateCellGroupMember(cellId, rows[0].id, { status: 'active' })
    return { name, status: 'reactivated' }
  }
  // The phone goes on afterwards: addCellGroupMember treats a shared phone in this cell
  // as "already added", which would skip a leader who shares a number with their spouse.
  const { id } = await addCellGroupMember(cellId, {
    name, visitorId, existingPerson: true, createdSource: 'cell_leader_roster',
    email: person?.email || '', birthday: person?.dob || '',
  })
  if (person?.phone) await updateCellGroupMember(cellId, id, { phone: person.phone })
  return { name, status: 'added' }
}

export async function addCellGroupMember(cellId, data) {
  if (!db || !cellId) return { id: null, created: false }
  // Moving an existing roster row between cells (`transferOfExisting`) isn't a new
  // person, so legacy rows without a visitorId may still be transferred. Same for a
  // leader joining their own roster (`existingPerson`): the name is already on the cell.
  if (!data.transferOfExisting && !data.existingPerson) requireLinkedPerson(data.visitorId)

  // Duplicate guard — every UI path that adds a member (Assign from a referral,
  // approving an "add" pending change, the Director's own Add Member form, the
  // To-Do List's quick-add) funnels through this one function, so the check lives
  // here instead of being re-implemented (inconsistently) at each call site. Scoped
  // to *this* cell only — matches an existing active member by visitorId, then
  // phone, then exact name — and is idempotent (returns the existing member's id
  // rather than erroring), so a double-click or two independent flows racing to add
  // the same person can't create a second roster entry for them.
  const visitorId = data.visitorId || ''
  const phoneKey = memberPhoneKey(data.phone)
  const nameKey = String(data.name || '').trim().toLowerCase()
  let existingMembers = null
  if ((data.status !== 'inactive') && (visitorId || phoneKey || nameKey)) {
    existingMembers = await getCellGroupMembers(cellId)
    const dupe = existingMembers.find((m) => {
      if (m.status === 'inactive') return false
      if (visitorId && m.visitorId === visitorId) return true
      // A shared phone (spouses, family) isn't the same person when both rows are
      // linked to different people — only a fallback for unlinked rows.
      const linkedToSomeoneElse = !!visitorId && !!m.visitorId && m.visitorId !== visitorId
      if (phoneKey && !linkedToSomeoneElse && memberPhoneKey(m.phone) === phoneKey) return true
      if (nameKey && String(m.name || '').trim().toLowerCase() === nameKey) return true
      return false
    })
    if (dupe) return { id: dupe.id, created: false, existingName: dupe.name || '' }
  }

  // ...and across cells it's a hard stop: never a second roster entry anywhere.
  // A transfer is checked too, minus the cell the person is leaving.
  if (data.status !== 'inactive') {
    const elsewhere = await findMemberInOtherCell(cellId, data, data.transferFromCellId ? [data.transferFromCellId] : [])
    if (elsewhere) throw new CellMemberConflictError(elsewhere.cellName, elsewhere.cellId)
  }

  const ref = await addDoc(cellGroupMembersRef(cellId), {
    name:        data.name        || '',
    phone:       data.phone       || '',
    email:       data.email       || '',
    birthday:    data.birthday    ? String(data.birthday).slice(0, 10)    : '',
    anniversary: data.anniversary ? String(data.anniversary).slice(0, 10) : '',
    since:       data.since       ? String(data.since).slice(0, 10)       : '',
    locality:    data.locality    || '',
    address:     data.address     || '',
    occupation:  data.occupation  || '',
    role:        data.role        || '',
    notes:       data.notes       || '',
    visitorId:   data.visitorId   || '',
    status: data.status === 'inactive' ? 'inactive' : 'active',
    createdSource: data.createdSource || 'cell_leader',
    createdAt: Timestamp.now(),
  })
  const memberCount = existingMembers ? existingMembers.length + 1 : (await getCellGroupMembers(cellId)).length
  await updateDoc(doc(db, CELL_GROUPS_COLLECTION, cellId), { memberCount })
  return { id: ref.id, created: true }
}

export async function updateCellGroupMember(cellId, memberId, data) {
  if (!db || !cellId || !memberId) return
  const payload = {
    name:        data.name        !== undefined ? String(data.name)                                    : undefined,
    phone:       data.phone       !== undefined ? String(data.phone)                                   : undefined,
    email:       data.email       !== undefined ? String(data.email)                                   : undefined,
    birthday:    data.birthday    !== undefined ? String(data.birthday).slice(0, 10)                   : undefined,
    anniversary: data.anniversary !== undefined ? String(data.anniversary).slice(0, 10)                : undefined,
    since:       data.since       !== undefined ? String(data.since).slice(0, 10)                      : undefined,
    locality:    data.locality    !== undefined ? String(data.locality)                                : undefined,
    address:     data.address     !== undefined ? String(data.address)                                 : undefined,
    occupation:  data.occupation  !== undefined ? String(data.occupation)                              : undefined,
    role:        data.role        !== undefined ? String(data.role)                                    : undefined,
    notes:       data.notes       !== undefined ? String(data.notes)                                   : undefined,
    status:      data.status      !== undefined ? (data.status === 'inactive' ? 'inactive' : 'active') : undefined,
    visitorId:   data.visitorId   !== undefined ? String(data.visitorId) : undefined,
    leftDate:    data.leftDate    !== undefined ? String(data.leftDate).slice(0, 10)
                 : data.status === 'inactive'   ? new Date().toISOString().slice(0, 10)
                 : undefined,
    // Reactivating (status -> 'active') without an explicit category clears the
    // stale Former/Inactive categorization from the previous departure.
    memberCategory:        data.memberCategory        !== undefined ? String(data.memberCategory)
                            : data.status === 'active' ? ''
                            : undefined,
    attendanceCountAtExit: data.attendanceCountAtExit  !== undefined ? Number(data.attendanceCountAtExit) : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (!Object.keys(clean).length) return

  // One-cell rule: reactivating a former member, or renaming/relinking an active one,
  // must not turn them into someone already on another roster. Plain edits to a row
  // that's already active with the same identity aren't re-checked, nor is first-time
  // linking of a visitor record to an unlinked row (that's the same row, not a new entry).
  const memberRef = doc(db, CELL_GROUPS_COLLECTION, cellId, 'members', memberId)
  const current = (await getDoc(memberRef)).data() || {}
  if (clean.status === 'inactive') await assertNotLastCellLeaderRow(cellId, { id: memberId, ...current })
  const willBeActive = (clean.status ?? current.status) !== 'inactive'
  const identityChanged =
    (clean.name !== undefined && normalizeMemberName(clean.name) !== normalizeMemberName(current.name)) ||
    (!!clean.visitorId && !!current.visitorId && clean.visitorId !== current.visitorId)
  if (willBeActive && (current.status === 'inactive' || identityChanged)) {
    const elsewhere = await findMemberInOtherCell(cellId, {
      name: clean.name ?? current.name, visitorId: clean.visitorId ?? current.visitorId,
    })
    if (elsewhere) throw new CellMemberConflictError(elsewhere.cellName, elsewhere.cellId)
  }
  await updateDoc(memberRef, clean)
}

export async function deleteCellGroupMember(cellId, memberId) {
  if (!db || !cellId || !memberId) return
  const memberRef = doc(db, CELL_GROUPS_COLLECTION, cellId, 'members', memberId)
  await assertNotLastCellLeaderRow(cellId, { id: memberId, ...(await getDoc(memberRef)).data() })
  await deleteDoc(memberRef)
  const members = await getCellGroupMembers(cellId)
  await updateDoc(doc(db, CELL_GROUPS_COLLECTION, cellId), { memberCount: members.length })
}

/**
 * Total historical cell-meeting attendance for one member, scanned across
 * that cell's reports (matched by memberId, falling back to trimmed/lowercased
 * name for older attendee docs that predate memberId linking).
 * Capped to the same last-100-reports window as getCellReportsByCell.
 */
export async function getCellMemberAttendanceCount(cellId, memberId, memberName) {
  if (!db || !cellId) return 0
  const reports = await getCellReportsByCell(cellId)
  if (!reports.length) return 0
  const targetName = String(memberName || '').trim().toLowerCase()
  const attendeeLists = await Promise.all(reports.map((r) => getCellReportAttendees(r.id)))
  let count = 0
  for (const attendees of attendeeLists) {
    const attended = attendees.some((a) =>
      (memberId && a.memberId === memberId) ||
      (targetName && String(a.name || '').trim().toLowerCase() === targetName)
    )
    if (attended) count++
  }
  return count
}

/**
 * Marks a cell member inactive, first tallying their attendance history to
 * categorize them as a Former Member (>= FORMER_MEMBER_ATTENDANCE_THRESHOLD
 * meetings) vs an Inactive/Not Attending Member.
 */
export async function deactivateCellGroupMember(cellId, memberId, memberName) {
  if (!db || !cellId || !memberId) return null
  const attendanceCount = await getCellMemberAttendanceCount(cellId, memberId, memberName)
  const memberCategory = categorizeMemberByAttendance(attendanceCount)
  await updateCellGroupMember(cellId, memberId, { status: 'inactive', memberCategory, attendanceCountAtExit: attendanceCount })
  return { memberCategory, attendanceCount }
}

// Default program list per cell (cell_groups/{cellId}/program_items)
function cellProgramItemsRef(cellId) {
  return collection(db, CELL_GROUPS_COLLECTION, cellId, 'program_items')
}

export async function getCellProgramItems(cellId) {
  if (!db || !cellId) return []
  const q = query(cellProgramItemsRef(cellId), orderBy('order', 'asc'))
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return { id: d.id, programName: data.programName || '', order: Number(data.order) || 0 }
  })
}

export async function addCellProgramItem(cellId, data) {
  if (!db || !cellId) return null
  const ref = await addDoc(cellProgramItemsRef(cellId), {
    programName: String(data.programName || '').trim(),
    order: Number(data.order) ?? 0,
  })
  return ref.id
}

export async function updateCellProgramItem(cellId, itemId, data) {
  if (!db || !cellId || !itemId) return
  const payload = {}
  if (data.programName !== undefined) payload.programName = String(data.programName).trim()
  if (data.order !== undefined) payload.order = Number(data.order) ?? 0
  if (Object.keys(payload).length) await updateDoc(doc(db, CELL_GROUPS_COLLECTION, cellId, 'program_items', itemId), payload)
}

export async function deleteCellProgramItem(cellId, itemId) {
  if (!db || !cellId || !itemId) return
  await deleteDoc(doc(db, CELL_GROUPS_COLLECTION, cellId, 'program_items', itemId))
}

// Program start logging (cell_program_log)
const CELL_PROGRAM_LOG_COLLECTION = 'cell_program_log'

export async function addProgramLog(data) {
  if (!db) return null
  const ref = await addDoc(collection(db, CELL_PROGRAM_LOG_COLLECTION), {
    cellName: data.cellName || '',
    programName: data.programName || '',
    startTime: data.startTime ? Timestamp.fromDate(data.startTime instanceof Date ? data.startTime : new Date(data.startTime)) : Timestamp.now(),
    reportDate: String(data.reportDate || '').slice(0, 10),
  })
  return ref.id
}

export async function getProgramLogsByCellAndDate(cellName, reportDate) {
  if (!db || !cellName || !reportDate) return []
  const dateStr = String(reportDate).slice(0, 10)
  const q = query(
    collection(db, CELL_PROGRAM_LOG_COLLECTION),
    where('cellName', '==', cellName),
    where('reportDate', '==', dateStr),
    orderBy('startTime', 'asc')
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      cellName: data.cellName || '',
      programName: data.programName || '',
      startTime: toDate(data.startTime),
      reportDate: data.reportDate || '',
    }
  })
}

export async function getLatestProgramLogs(limitCount = 50) {
  if (!db) return []
  const q = query(
    collection(db, CELL_PROGRAM_LOG_COLLECTION),
    orderBy('startTime', 'desc'),
    limit(limitCount)
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      cellName: data.cellName || '',
      programName: data.programName || '',
      startTime: toDate(data.startTime),
      reportDate: data.reportDate || '',
    }
  })
}

export async function updateProgramLog(id, data) {
  if (!db || !id) return
  const ref = doc(db, CELL_PROGRAM_LOG_COLLECTION, id)
  const payload = {}
  if (data.startTime != null) {
    payload.startTime = Timestamp.fromDate(data.startTime instanceof Date ? data.startTime : new Date(data.startTime))
  }
  if (data.programName != null) payload.programName = data.programName
  await updateDoc(ref, payload)
}

export async function deleteProgramLog(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, CELL_PROGRAM_LOG_COLLECTION, id))
}

// Cell member pending changes (approval workflow for Cell Leader actions)
const CELL_MEMBER_PENDING_CHANGES_COLLECTION = 'cell_member_pending_changes'

export async function addCellMemberPendingChange(data) {
  if (!db) return null
  const payload = {
    changeType: data.changeType || '',
    cellId: data.cellId || '',
    cellName: data.cellName || '',
    memberId: data.memberId || '',
    memberData: data.memberData || null,
    requestedBy: data.requestedBy || '',
    requestedAt: Timestamp.now(),
    status: 'pending',
  }
  if (data.changeSummary != null) payload.changeSummary = data.changeSummary
  if (data.reason != null) payload.reason = String(data.reason)
  if (data.toCellId != null) payload.toCellId = data.toCellId
  if (data.toCellName != null) payload.toCellName = data.toCellName
  const ref = await addDoc(collection(db, CELL_MEMBER_PENDING_CHANGES_COLLECTION), payload)
  return ref.id
}

export async function getCellMemberPendingChanges() {
  if (!db) return []
  const q = query(
    collection(db, CELL_MEMBER_PENDING_CHANGES_COLLECTION),
    where('status', '==', 'pending'),
    orderBy('requestedAt', 'desc')
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      changeType: data.changeType || '',
      changeSummary: data.changeSummary || '',
      reason: data.reason || '',
      cellId: data.cellId || '',
      cellName: data.cellName || '',
      toCellId: data.toCellId || '',
      toCellName: data.toCellName || '',
      memberId: data.memberId || '',
      memberData: data.memberData || null,
      requestedBy: data.requestedBy || '',
      requestedAt: toDate(data.requestedAt),
      status: data.status || 'pending',
    }
  })
}

export async function deleteCellMemberPendingChange(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, CELL_MEMBER_PENDING_CHANGES_COLLECTION, id))
}

// Real-time listener for the Cell Director's Pending Member Changes widget — so a
// request submitted by a leader (or resolved by another director) shows up/clears
// live instead of only on next mount of the Cell Summary tab.
export function subscribeCellMemberPendingChanges(onChange) {
  if (!db) return () => {}
  const q = query(
    collection(db, CELL_MEMBER_PENDING_CHANGES_COLLECTION),
    where('status', '==', 'pending'),
    orderBy('requestedAt', 'desc')
  )
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => {
      const data = d.data()
      return {
        id: d.id,
        changeType: data.changeType || '',
        changeSummary: data.changeSummary || '',
        reason: data.reason || '',
        cellId: data.cellId || '',
        cellName: data.cellName || '',
        toCellId: data.toCellId || '',
        toCellName: data.toCellName || '',
        memberId: data.memberId || '',
        memberData: data.memberData || null,
        requestedBy: data.requestedBy || '',
        requestedAt: toDate(data.requestedAt),
        status: data.status || 'pending',
      }
    }))
  }, () => {})
}

// Back to the Bible (Cell Department planning – weekly teaching)
const CELL_BACK_TO_BIBLE_COLLECTION = 'cell_back_to_bible'

export async function addBackToBible(data) {
  if (!db) return null
  const ref = await addDoc(collection(db, CELL_BACK_TO_BIBLE_COLLECTION), {
    fromDate: String(data.fromDate || '').slice(0, 10),
    toDate: String(data.toDate || '').slice(0, 10),
    title: data.title || '',
    content: data.content || '',
    createdBy: data.createdBy || '',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function getBackToBibleList() {
  if (!db) return []
  const q = query(
    collection(db, CELL_BACK_TO_BIBLE_COLLECTION),
    orderBy('fromDate', 'desc'),
    limit(50)
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      fromDate: data.fromDate || '',
      toDate: data.toDate || '',
      title: data.title || '',
      content: data.content || '',
      createdBy: data.createdBy || '',
      createdAt: toDate(data.createdAt),
    }
  })
}

export async function getActiveBackToBibleForDate(dateStr) {
  if (!db || !dateStr) return null
  const d = String(dateStr).slice(0, 10)
  const list = await getBackToBibleList()
  return list.find((item) => item.fromDate <= d && item.toDate >= d) || null
}

// Cell reports (one per cell per date; attendees in subcollection)
const CELL_REPORTS_COLLECTION = 'cell_reports'
// Weekly archive documents (grouped by weekStartISO)
const CELL_REPORT_HISTORY_COLLECTION = 'cell_report_history'

function cellReportAttendeesRef(reportId) {
  return collection(db, CELL_REPORTS_COLLECTION, reportId, 'attendees')
}

export async function getCellReportByCellAndDate(cellId, reportDate, altCellId) {
  if (!db || !cellId || !reportDate) return null
  const dateStr = String(reportDate).slice(0, 10)
  function buildShape(d) {
    const data = d.data()
    return {
      id: d.id,
      cellId: data.cellId || '',
      cellName: data.cellName || '',
      meetingDay: data.meetingDay || '',
      membersAttended: Number(data.membersAttended) || 0,
      visitors: Number(data.visitors) || 0,
      children: Number(data.children) || 0,
      visitorsList: Array.isArray(data.visitorsList) ? data.visitorsList : [],
      childrenList: Array.isArray(data.childrenList) ? data.childrenList : [],
      reportDate: data.reportDate || '',
      startTime: data.startTime || '',
      endTime: data.endTime || '',
      attendanceFinalizedAt: data.attendanceFinalizedAt ? toDate(data.attendanceFinalizedAt) : null,
      meetingFinalizedAt: data.meetingFinalizedAt ? toDate(data.meetingFinalizedAt) : null,
      submittedAt: data.submittedAt ? toDate(data.submittedAt) : null,
      createdBy: data.createdBy || '',
      createdAt: toDate(data.createdAt),
    }
  }
  const snap = await getDocs(query(
    collection(db, CELL_REPORTS_COLLECTION),
    where('cellId', '==', cellId),
    where('reportDate', '==', dateStr)
  ))
  if (!snap.empty) return buildShape(snap.docs[0])
  // Fallback: legacy reports may store a logical cellId (e.g. "bethany") instead of the Firestore doc ID.
  if (altCellId && altCellId !== cellId) {
    const snap2 = await getDocs(query(
      collection(db, CELL_REPORTS_COLLECTION),
      where('cellId', '==', altCellId),
      where('reportDate', '==', dateStr)
    ))
    if (!snap2.empty) return buildShape(snap2.docs[0])
  }
  return null
}

export async function getCellReportsByCell(cellId) {
  if (!db || !cellId) return []
  const q = query(
    collection(db, CELL_REPORTS_COLLECTION),
    where('cellId', '==', cellId),
    orderBy('reportDate', 'desc'),
    limit(100)
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      cellId: data.cellId || '',
      cellName: data.cellName || '',
      meetingDay: data.meetingDay || '',
      membersAttended: Number(data.membersAttended) || 0,
      visitors: Number(data.visitors) || 0,
      children: Number(data.children) || 0,
      visitorsList: Array.isArray(data.visitorsList) ? data.visitorsList : [],
      childrenList: Array.isArray(data.childrenList) ? data.childrenList : [],
      reportDate: data.reportDate || '',
      startTime: data.startTime || '',
      endTime: data.endTime || '',
      attendanceFinalizedAt: data.attendanceFinalizedAt ? toDate(data.attendanceFinalizedAt) : null,
      meetingFinalizedAt: data.meetingFinalizedAt ? toDate(data.meetingFinalizedAt) : null,
      submittedAt: data.submittedAt ? toDate(data.submittedAt) : null,
      createdBy: data.createdBy || '',
      createdAt: toDate(data.createdAt),
    }
  })
}

export async function getLatestCellReports(limitCount = 30) {
  if (!db) return []
  const q = query(
    collection(db, CELL_REPORTS_COLLECTION),
    orderBy('reportDate', 'desc'),
    limit(limitCount)
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      cellId: data.cellId || '',
      cellName: data.cellName || '',
      meetingDay: data.meetingDay || '',
      membersAttended: Number(data.membersAttended) || 0,
      visitors: Number(data.visitors) || 0,
      children: Number(data.children) || 0,
      visitorsList: Array.isArray(data.visitorsList) ? data.visitorsList : [],
      childrenList: Array.isArray(data.childrenList) ? data.childrenList : [],
      reportDate: data.reportDate || '',
      startTime: data.startTime || '',
      endTime: data.endTime || '',
      attendanceFinalizedAt: data.attendanceFinalizedAt ? toDate(data.attendanceFinalizedAt) : null,
      meetingFinalizedAt: data.meetingFinalizedAt ? toDate(data.meetingFinalizedAt) : null,
      submittedAt: data.submittedAt ? toDate(data.submittedAt) : null,
      createdBy: data.createdBy || '',
      createdAt: toDate(data.createdAt),
    }
  })
}

/** Live twin of getLatestCellReports — fires again whenever any of those reports changes. */
export function subscribeLatestCellReports(limitCount, onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, CELL_REPORTS_COLLECTION), orderBy('reportDate', 'desc'), limit(limitCount))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => {
      const data = d.data()
      return {
        id: d.id,
        cellId: data.cellId || '',
        cellName: data.cellName || '',
        meetingDay: data.meetingDay || '',
        membersAttended: Number(data.membersAttended) || 0,
        visitors: Number(data.visitors) || 0,
        visitorsList: Array.isArray(data.visitorsList) ? data.visitorsList : [],
        children: Number(data.children) || 0,
        reportDate: data.reportDate || '',
        startTime: data.startTime || '',
        endTime: data.endTime || '',
        meetingFinalizedAt: data.meetingFinalizedAt ? toDate(data.meetingFinalizedAt) : null,
        submittedAt: data.submittedAt ? toDate(data.submittedAt) : null,
      }
    }))
  }, (err) => {
    console.error('subscribeLatestCellReports', err)
    onError?.(err)
  })
}

/**
 * Read-only weekly archive history.
 * Each doc is grouped by weekStartISO and contains program summary + totals.
 */
export async function getCellReportHistory({ cellId = null, limitCount = 200 } = {}) {
  if (!db) return []

  const constraints = []
  if (cellId) constraints.push(where('cellId', '==', String(cellId)))
  constraints.push(orderBy('weekStartISO', 'desc'))
  constraints.push(limit(limitCount))

  const q = query(collection(db, CELL_REPORT_HISTORY_COLLECTION), ...constraints)
  const snap = await getDocs(q)
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

export async function createCellReport(data, createdBy) {
  if (!db) return null
  const dateStr = String(data.reportDate || '').slice(0, 10)
  const ref = await addDoc(collection(db, CELL_REPORTS_COLLECTION), {
    cellId: data.cellId || '',
    cellName: data.cellName || '',
    meetingDay: data.meetingDay || '',
    membersAttended: Number(data.membersAttended) || 0,
    visitors: Number(data.visitors) || 0,
    children: Number(data.children) || 0,
    visitorsList: Array.isArray(data.visitorsList) ? data.visitorsList : [],
    childrenList: Array.isArray(data.childrenList) ? data.childrenList : [],
    reportDate: dateStr,
    createdBy: createdBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

/**
 * Patches counts on the weekly `cell_report_history` archive doc, if one already
 * exists for that cell/week — keeps Cell Reports history from going stale when a
 * report is edited (e.g. via the Live Entry page) after the Sunday-night archive job.
 */
async function syncCellReportHistoryCounts(cellId, meetingDateISO, { membersAttended, visitors, children, startTime, endTime }) {
  if (!db || !cellId || !meetingDateISO) return
  try {
    for (const historyId of cellHistoryIdsFor(cellId, meetingDateISO)) {
      const historyRef = doc(db, CELL_REPORT_HISTORY_COLLECTION, historyId)
      const historySnap = await getDoc(historyRef)
      if (historySnap.exists()) {
        const patch = {
          membersAttended,
          visitors,
          children,
          totalAttendance: membersAttended + visitors + children,
        }
        if (startTime !== undefined) patch.startTime = startTime
        if (endTime !== undefined) patch.endTime = endTime
        await updateDoc(historyRef, patch)
      }
    }
  } catch (err) {
    console.warn('syncCellReportHistoryCounts: could not patch cell_report_history', err)
  }
}

export async function updateCellReport(reportId, data) {
  if (!db || !reportId) return
  const payload = {
    membersAttended: data.membersAttended !== undefined ? Number(data.membersAttended) : undefined,
    visitors: data.visitors !== undefined ? Number(data.visitors) : undefined,
    children: data.children !== undefined ? Number(data.children) : undefined,
    visitorsList: data.visitorsList !== undefined ? (Array.isArray(data.visitorsList) ? data.visitorsList : []) : undefined,
    childrenList: data.childrenList !== undefined ? (Array.isArray(data.childrenList) ? data.childrenList : []) : undefined,
    startTime: data.startTime !== undefined ? String(data.startTime || '') : undefined,
    endTime: data.endTime !== undefined ? String(data.endTime || '') : undefined,
    attendanceFinalizedAt: data.attendanceFinalized === true ? serverTimestamp() : undefined,
    meetingFinalizedAt: data.meetingFinalized === true ? serverTimestamp() : undefined,
    // The leader's formal Save / End Meeting — what makes the week "Submitted"
    // (see isRealCellReportSubmission). Attendance taps alone only draft.
    submittedAt: data.submitted === true ? serverTimestamp() : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, CELL_REPORTS_COLLECTION, reportId), clean)

  const countsChanged = clean.membersAttended !== undefined || clean.visitors !== undefined || clean.children !== undefined
  const timingChanged = clean.startTime !== undefined || clean.endTime !== undefined
  if (countsChanged || timingChanged) {
    const reportSnap = await getDoc(doc(db, CELL_REPORTS_COLLECTION, reportId))
    const reportData = reportSnap.exists() ? reportSnap.data() : null
    if (reportData?.cellId && reportData?.reportDate) {
      await syncCellReportHistoryCounts(reportData.cellId, reportData.reportDate, {
        membersAttended: clean.membersAttended ?? (Number(reportData.membersAttended) || 0),
        visitors: clean.visitors ?? (Number(reportData.visitors) || 0),
        children: clean.children ?? (Number(reportData.children) || 0),
        ...(clean.startTime !== undefined ? { startTime: clean.startTime } : {}),
        ...(clean.endTime !== undefined ? { endTime: clean.endTime } : {}),
      })
    }
  }
}

export async function getCellReportAttendees(reportId) {
  if (!db || !reportId) return []
  const snap = await getDocs(cellReportAttendeesRef(reportId))
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      memberId: data.memberId || null,
      name: data.name || '',
      birthday: data.birthday || '',
      anniversary: data.anniversary || '',
      phone: data.phone || '',
      locality: data.locality || '',
      isVisitor: !!data.isVisitor,
    }
  })
}

export async function addCellReportAttendee(reportId, data, createdBy) {
  if (!db || !reportId) return null
  const ref = await addDoc(cellReportAttendeesRef(reportId), {
    memberId: data.memberId || null,
    name: String(data.name || '').trim(),
    birthday: data.birthday ? String(data.birthday).slice(0, 10) : '',
    anniversary: data.anniversary ? String(data.anniversary).slice(0, 10) : '',
    phone: data.phone || '',
    locality: data.locality || '',
  })
  // Sync membersAttended in the same write — mirrors deleteCellReportAttendee below.
  // Previously this relied on a separate useEffect in CellReport to catch up
  // afterward, which could miss (permission/render timing, navigating away
  // before it resolved), leaving the attendees subcollection correct but
  // membersAttended/totalAttendance stuck at a stale count.
  const attendees = await getCellReportAttendees(reportId)
  await updateDoc(doc(db, CELL_REPORTS_COLLECTION, reportId), { membersAttended: attendees.length })
  return ref.id
}

export async function updateCellReportAttendee(reportId, attendeeId, data) {
  if (!db || !reportId || !attendeeId) return
  const payload = {
    name: data.name !== undefined ? String(data.name).trim() : undefined,
    birthday: data.birthday !== undefined ? String(data.birthday).slice(0, 10) : undefined,
    anniversary: data.anniversary !== undefined ? String(data.anniversary).slice(0, 10) : undefined,
    phone: data.phone !== undefined ? String(data.phone) : undefined,
    locality: data.locality !== undefined ? String(data.locality) : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, CELL_REPORTS_COLLECTION, reportId, 'attendees', attendeeId), clean)
}

export async function deleteCellReportAttendee(reportId, attendeeId) {
  if (!db || !reportId || !attendeeId) return
  await deleteDoc(doc(db, CELL_REPORTS_COLLECTION, reportId, 'attendees', attendeeId))
  const attendees = await getCellReportAttendees(reportId)
  await updateDoc(doc(db, CELL_REPORTS_COLLECTION, reportId), { membersAttended: attendees.length })
}

// Cell group attendance (latest total attendance across cell groups)
const CELL_ATTENDANCE_COLLECTION = 'cell_attendance'

export async function getLatestCellAttendance(department) {
  if (!db || !department) return null
  const q = query(
    collection(db, CELL_ATTENDANCE_COLLECTION),
    where('department', '==', department)
  )
  const snap = await getDocs(q)
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data(), totalAttendance: Number(d.data().totalAttendance) || 0 }))
  list.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  return list[0] || null
}

export async function addCellAttendance(department, date, totalAttendance) {
  if (!db) return null
  const ref = await addDoc(collection(db, CELL_ATTENDANCE_COLLECTION), {
    department: String(department),
    date: String(date).slice(0, 10),
    totalAttendance: Number(totalAttendance) || 0,
    createdAt: Timestamp.now(),
  })
  return ref.id
}

// Caring department – church members (caring_members)
const CARING_MEMBERS_COLLECTION = 'caring_members'

export async function getCaringMembers() {
  if (!db) return []
  const snap = await getDocs(collection(db, CARING_MEMBERS_COLLECTION))
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      membershipNumber: data.membershipNumber || '',
      name: data.name || '',
      dob: data.dob || '',
      phone: data.phone || '',
      email: data.email || '',
      nativity: data.nativity || '',
      currentPlace: data.currentPlace || '',
      firstSunday: data.firstSunday || '',
      cellName: data.cellName || '',
      createdAt: toDate(data.createdAt),
    }
  })
}

export async function addCaringMember(data) {
  if (!db) return null
  const ref = await addDoc(collection(db, CARING_MEMBERS_COLLECTION), {
    membershipNumber: data.membershipNumber || '',
    name: data.name || '',
    dob: data.dob ? String(data.dob).slice(0, 10) : '',
    phone: data.phone || '',
    email: data.email || '',
    nativity: data.nativity || '',
    currentPlace: data.currentPlace || '',
    firstSunday: data.firstSunday ? String(data.firstSunday).slice(0, 10) : '',
    cellName: data.cellName || '',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateCaringMember(id, data) {
  if (!db) return
  const payload = {
    membershipNumber: data.membershipNumber !== undefined ? String(data.membershipNumber) : undefined,
    name: data.name !== undefined ? String(data.name) : undefined,
    dob: data.dob !== undefined ? String(data.dob).slice(0, 10) : undefined,
    phone: data.phone !== undefined ? String(data.phone) : undefined,
    email: data.email !== undefined ? String(data.email) : undefined,
    nativity: data.nativity !== undefined ? String(data.nativity) : undefined,
    currentPlace: data.currentPlace !== undefined ? String(data.currentPlace) : undefined,
    firstSunday: data.firstSunday !== undefined ? String(data.firstSunday).slice(0, 10) : undefined,
    cellName: data.cellName !== undefined ? String(data.cellName) : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, CARING_MEMBERS_COLLECTION, id), clean)
}

export async function deleteCaringMember(id) {
  if (!db) return
  await deleteDoc(doc(db, CARING_MEMBERS_COLLECTION, id))
}

// Delight department – visitors (delight_visitors)
const DELIGHT_VISITORS_COLLECTION = 'delight_visitors'

export async function migrateSundayServiceToEnglish() {
  if (!db) return 0
  const q = query(collection(db, DELIGHT_VISITORS_COLLECTION), where('serviceAttended', '==', 'Sunday Service'))
  const snap = await getDocs(q)
  if (snap.empty) return 0
  await Promise.all(snap.docs.map(d => updateDoc(doc(db, DELIGHT_VISITORS_COLLECTION, d.id), { serviceAttended: 'English Service' })))
  return snap.size
}

export async function getDelightVisitorById(id) {
  if (!db || !id) return null
  const snap = await getDoc(doc(db, DELIGHT_VISITORS_COLLECTION, id))
  if (!snap.exists()) return null
  const d = snap.data()
  return {
    id: snap.id, name: d.name || '', dob: d.dob || '', phone: d.phone || '',
    email: d.email || '', nativity: d.nativity || '', currentPlace: d.currentPlace || '',
    serviceAttended: d.serviceAttended || '', attendedDate: d.attendedDate || '',
    howKnown: d.howKnown || '', source: d.source || '', year: d.year ? Number(d.year) : null,
    onlyVisit: !!d.onlyVisit, isArchived: !!d.isArchived, flaggedForReview: !!d.flaggedForReview,
  }
}

export async function getDelightVisitors() {
  if (!db) return []
  const q = query(
    collection(db, DELIGHT_VISITORS_COLLECTION),
    orderBy('createdAt', 'desc')
  )
  // Bypass the persistent local cache — a permission-denied result on this query
  // can otherwise get stuck in IndexedDB and keep rejecting on retry even after
  // the underlying Firestore rule has been fixed and the page reloaded.
  const snap = await getDocsFromServer(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      name: data.name || '',
      dob: data.dob || '',
      phone: data.phone || '',
      email: data.email || '',
      nativity: data.nativity || '',
      currentPlace: data.currentPlace || '',
      serviceAttended: data.serviceAttended || '',
      attendedDate: data.attendedDate || '',
      howKnown: data.howKnown || '',
      source: data.source || '',
      year: data.year ? Number(data.year) : null,
      onlyVisit: !!data.onlyVisit,
      isArchived: !!data.isArchived,
      flaggedForReview: !!data.flaggedForReview,
      mergedInto: data.mergedInto || '',
      createdAt: toDate(data.createdAt),
      createdBy: data.createdBy || '',
    }
  })
}

export function subscribeDelightVisitors(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, DELIGHT_VISITORS_COLLECTION), orderBy('createdAt', 'desc'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => {
      const data = d.data()
      return {
        id: d.id,
        name: data.name || '',
        dob: data.dob || '',
        phone: data.phone || '',
        email: data.email || '',
        nativity: data.nativity || '',
        currentPlace: data.currentPlace || '',
        serviceAttended: data.serviceAttended || '',
        attendedDate: data.attendedDate || '',
        howKnown: data.howKnown || '',
        source: data.source || '',
        year: data.year ? Number(data.year) : null,
        onlyVisit: !!data.onlyVisit,
        isArchived: !!data.isArchived,
        flaggedForReview: !!data.flaggedForReview,
        mergedInto: data.mergedInto || '',
        createdAt: toDate(data.createdAt),
        createdBy: data.createdBy || '',
      }
    }))
  }, () => {})
}

// Same person, for D-Light duplicate prevention: names equal ignoring case and
// spacing, and then the same phone (last 10 digits) or email, or, when neither
// record has any contact info, the same visitor year. Two "Divya V"s with different
// phones are treated as different people.
const visitorNameKey = (n) => String(n || '').trim().replace(/\s+/g, ' ').toLowerCase()
const visitorPhoneKey = (p) => String(p || '').replace(/\D/g, '').slice(-10)
export function isSameDelightVisitor(a, b) {
  if (!a || !b || !visitorNameKey(a.name) || visitorNameKey(a.name) !== visitorNameKey(b.name)) return false
  const pa = visitorPhoneKey(a.phone), pb = visitorPhoneKey(b.phone)
  const ea = String(a.email || '').trim().toLowerCase(), eb = String(b.email || '').trim().toLowerCase()
  if (pa && pb) return pa === pb
  if (ea && eb) return ea === eb
  if (!pa && !pb && !ea && !eb) {
    const ya = Number(a.year) || new Date().getFullYear(), yb = Number(b.year) || new Date().getFullYear()
    return ya === yb
  }
  return false
}

/** An existing (not merged-away) D-Light visitor that is the same person as `data`, or null. */
export function findDuplicateDelightVisitor(list, data) {
  return (list || []).find((v) => !v.mergedInto && isSameDelightVisitor(v, data)) || null
}

async function findDuplicateDelightVisitorInDb(data) {
  const name = String(data.name || '').trim().replace(/\s+/g, ' ')
  if (!name) return null
  const snap = await getDocs(query(collection(db, DELIGHT_VISITORS_COLLECTION), where('name', '==', name)))
  return findDuplicateDelightVisitor(snap.docs.map((d) => ({ id: d.id, ...d.data() })), data)
}

/**
 * Adds a D-Light visitor and returns its id. If the same person is already
 * registered (see isSameDelightVisitor), nothing is written and the existing id is
 * returned, so a double tap, a re-accepted cell proposal or a re-imported row can't
 * create a twin.
 */
export async function addDelightVisitor(data) {
  if (!db) return null
  const existing = await findDuplicateDelightVisitorInDb(data).catch(() => null)
  if (existing) return existing.id
  const ref = await addDoc(collection(db, DELIGHT_VISITORS_COLLECTION), {
    createdSource: data.createdSource || 'visitor_form',
    name: String(data.name || '').trim().replace(/\s+/g, ' '),
    dob: data.dob ? String(data.dob).slice(0, 10) : '',
    phone: data.phone || '',
    email: data.email || '',
    nativity: data.nativity || '',
    currentPlace: data.currentPlace || '',
    serviceAttended: data.serviceAttended || '',
    attendedDate: data.attendedDate ? String(data.attendedDate).slice(0, 10) : '',
    howKnown: data.howKnown || '',
    source: data.source || '',
    year: data.year || new Date().getFullYear(),
    onlyVisit: !!data.onlyVisit,
    createdAt: Timestamp.now(),
    createdBy: data.createdBy || 'unknown',
  })
  return ref.id
}

export async function updateDelightVisitor(id, data) {
  if (!db || !id) return
  const payload = {
    name: data.name !== undefined ? String(data.name) : undefined,
    dob: data.dob !== undefined ? String(data.dob).slice(0, 10) : undefined,
    phone: data.phone !== undefined ? String(data.phone) : undefined,
    email: data.email !== undefined ? String(data.email) : undefined,
    nativity: data.nativity !== undefined ? String(data.nativity) : undefined,
    currentPlace: data.currentPlace !== undefined ? String(data.currentPlace) : undefined,
    serviceAttended: data.serviceAttended !== undefined ? String(data.serviceAttended) : undefined,
    attendedDate: data.attendedDate !== undefined ? String(data.attendedDate).slice(0, 10) : undefined,
    howKnown: data.howKnown !== undefined ? String(data.howKnown) : undefined,
    source: data.source !== undefined ? String(data.source) : undefined,
    onlyVisit: data.onlyVisit !== undefined ? !!data.onlyVisit : undefined,
    isArchived: data.isArchived !== undefined ? !!data.isArchived : undefined,
    flaggedForReview: data.flaggedForReview !== undefined ? !!data.flaggedForReview : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, DELIGHT_VISITORS_COLLECTION, id), clean)
}

export async function deleteDelightVisitor(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, DELIGHT_VISITORS_COLLECTION, id))
}

// Caring – PCS (caring_pcs)
const CARING_PCS_COLLECTION = 'caring_pcs'
const PCS_LOOKUP_COLLECTION = 'pcs_lookup'

function mapPCSDoc(d) {
  const data = d.data()
  return {
    id: d.id,
    visitorId: data.visitorId || '',
    // The People record this PCS entry belongs to — the directory links them by it.
    personId: data.personId || '',
    name: data.name || '',
    phone: data.phone || '',
    email: data.email || '',
    dob: data.dob || '',
    nativity: data.nativity || '',
    currentPlace: data.currentPlace || '',
    serviceAttended: data.serviceAttended || '',
    howKnown: data.howKnown || '',
    attendedDate: data.attendedDate || '',
    year: data.year ? Number(data.year) : null,
    membershipNumber: data.membershipNumber || '',
    leadershipPosition: data.leadershipPosition || '',
    addedAt: toDate(data.addedAt),
    addedBy: data.addedBy || '',
    // Church membership start, 'YYYY' or 'YYYY-MM-DD', entered in PCS → Church Members (see memberSinceOf).
    memberSince: data.memberSince || '',
    status: data.status || 'active',
    removedAt: toDate(data.removedAt),
    removedBy: data.removedBy || '',
    inactiveCellAlertDismissed: !!data.inactiveCellAlertDismissed,
    engagementType: normalizeEngagementType(data.engagementType),
    // Verified legal name (as per government ID) — set from a submitted baptism /
    // membership application by the syncBaptismLegalName / syncMembershipLegalName functions.
    // Deacon Office — set only by the Founder / Senior Pastor (see firestore.rules).
    deaconOffice: data.deaconOffice || null,
    legalName: data.legalName || '',
    legalNameParts: data.legalNameParts || null,
    legalNameSource: data.legalNameSource || '',
    displayName: data.displayName || '',
    // Linked "Referred by" D Light record ("<source>:<docId>"); text stays in howKnown
    howKnownRefId: data.howKnownRefId || '',
    // Travel / vacation availability — see utils/awayStatus.js
    away: !!data.away,
    awayFrom: data.awayFrom || '',
    awayUntil: data.awayUntil || '',
    awayNote: data.awayNote || '',
    awayPeriods: Array.isArray(data.awayPeriods) ? data.awayPeriods : [],
    // Accepted Suggest Change requests (marriage application) → PCS Activity History.
    changeHistory: Array.isArray(data.changeHistory) ? data.changeHistory : [],
    // Membership onboarding pipeline — see utils/membershipPipeline.js
    membershipPipeline: data.membershipPipeline && typeof data.membershipPipeline === 'object' ? data.membershipPipeline : null,
    // Relocated / Moved Out — see utils/relocation.js
    relocated: !!data.relocated,
    relocatedLastDate: data.relocatedLastDate || '',
    relocatedDestination: data.relocatedDestination || '',
    relocatedStanding: data.relocatedStanding || '',
    relocatedOn: data.relocatedOn || '',
    relocationApplied: !!data.relocationApplied,
    relocationClosed: Array.isArray(data.relocationClosed) ? data.relocationClosed : [],
    // Official end of church membership for a Relocated person — see utils/relocation.js
    churchJourney: {
      partOfChurchTillDate: data.churchJourney?.partOfChurchTillDate || '',
    },
    // Pastoral follow-up log — [{ at: ISO timestamp, by, note }], oldest first
    followUps: Array.isArray(data.followUps) ? data.followUps : [],
    // Duplicate merge (utils/pcsDedupe.js, mergePCSEntries): a merged duplicate is
    // archived (status inactive) and points at the profile it was merged into.
    mergedInto: data.mergedInto || '',
    mergedVisitorIds: Array.isArray(data.mergedVisitorIds) ? data.mergedVisitorIds : [],
    updatedAt: toDate(data.updatedAt),
    // Promoted to Glory — set by a Caring Events burial record (kept in PCS, out of
    // every absence / removal warning).
    departed: !!data.departed,
    departedDate: data.departedDate || '',
    departedEventId: data.departedEventId || '',
    // status 'pending_discard' — a Discard Profile request awaits the Founder
    discardApprovalId: data.discardApprovalId || '',
    discardRequestedBy: data.discardRequestedBy || '',
    discardRequestedAt: toDate(data.discardRequestedAt),
    discardReason: data.discardReason || '',
  }
}

/** Live list of PCS entries currently marked Away — lets attendance sheets spot an
 *  Away person being marked present without a query per tap. */
export function subscribeAwayPCSEntries(onChange) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, CARING_PCS_COLLECTION), where('away', '==', true))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map(mapPCSDoc).filter((e) => e.status !== 'inactive'))
  }, (err) => { console.error('subscribeAwayPCSEntries:', err); onChange([]) })
}

/**
 * Auto-return: an Away person was marked present on an attendance sheet. Flips them
 * back to Active and archives the Away period with how they came back — that
 * archived period is what the PCS history shows as "Returned from Away status on
 * [date] via [Sunday Service / Cell Group] attendance". Field set is limited to the
 * keys firestore.rules lets Cell / Sunday Ministry users write on caring_pcs.
 */
export async function returnPCSEntryFromAway(entry, { via, dateStr, by }) {
  if (!db || !entry?.id) return
  const date = String(dateStr || '').slice(0, 10) || new Date().toISOString().slice(0, 10)
  const periods = Array.isArray(entry.awayPeriods) ? [...entry.awayPeriods] : []
  periods.push({ from: entry.awayFrom || date, to: date, note: entry.awayNote || '', returnedVia: via || '' })
  await updateDoc(doc(db, CARING_PCS_COLLECTION, entry.id), {
    away: false,
    awayFrom: '',
    awayUntil: '',
    awayNote: '',
    awayPeriods: periods,
    awayUpdatedBy: by || 'unknown',
    awayUpdatedAt: Timestamp.now(),
  })
}

// Relocated / Moved Out: done by the pcsRelocation Cloud Function (functions/relocation.js),
// which closes — and on return restores — the person's cell, leadership, team, board and
// app-role records together. firestore.rules refuse a direct write of `relocated`.
const callPcsRelocation = async (data) => {
  if (!functions) throw new Error('Not connected. Please try again.')
  return (await httpsCallable(functions, 'pcsRelocation', { timeout: 300000 })(data)).data
}
/** Mark Relocated, or edit its details: { lastDate, tillDate, destination, standing }. → { patch, closed, toCheck } */
export const relocatePCSEntry = (entryId, details) => callPcsRelocation({ action: 'relocate', entryId, ...details })
/** Back to active PCS with every saved record. → { patch, restored, skipped } */
export const restoreRelocatedPCSEntry = (entryId) => callPcsRelocation({ action: 'restore', entryId })
/** Close the open records of people marked Relocated before this existed. → { done, failed } */
export const applyPendingRelocations = () => callPcsRelocation({ action: 'applyPending' })

// ─── Membership Onboarding Pipeline (utils/membershipPipeline.js) ─────────────
const nowIso = () => new Date().toISOString()

/** Live list of PCS people in the membership pipeline (open + completed) — one
 *  shared onSnapshot feed, so a stage advanced anywhere (PCS profile, Caring staff,
 *  Founder's workspace) shows everywhere at once. */
export function subscribeMembershipPipelineEntries(onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, CARING_PCS_COLLECTION), where('membershipPipeline.status', 'in', ['in_progress', 'completed']))
  return onSnapshot(q,
    (snap) => onChange(snap.docs.map(mapPCSDoc).filter((e) => e.status !== 'inactive')),
    (err) => { console.error('subscribeMembershipPipelineEntries:', err); onError?.(err) })
}

/** "+ Initiate Membership Process": opens the pipeline and marks the person
 *  "Membership – In Progress" (membershipStatus 'applying' on their profile). */
export async function startMembershipPipeline(entry, by = '') {
  if (!db || !entry?.id) return null
  const pipeline = { status: 'in_progress', startedAt: nowIso(), startedBy: by || 'unknown', stages: {} }
  await updateDoc(doc(db, CARING_PCS_COLLECTION, entry.id), { membershipPipeline: pipeline })
  if (entry.visitorId) {
    const profile = await getMemberProfile(entry.visitorId).catch(() => null)
    if (profile?.membershipStatus !== 'member') {
      await upsertMemberProfile(entry.visitorId, { membershipStatus: 'applying' }, by).catch((err) => console.error('membershipStatus applying:', err))
    }
  }
  return pipeline
}

/** Complete (rec) or undo (rec = null) one manual stage. Returns the field patch. */
export async function setMembershipStage(entryId, stageKey, rec, by = '') {
  if (!db || !entryId || !stageKey) return
  const value = rec ? { status: 'completed', completedAt: nowIso(), by: by || 'unknown', ...rec } : deleteField()
  await updateDoc(doc(db, CARING_PCS_COLLECTION, entryId), {
    [`membershipPipeline.stages.${stageKey}`]: value,
    // Undoing the last stage reopens a completed pipeline.
    ...(rec ? {} : { 'membershipPipeline.status': 'in_progress', 'membershipPipeline.completedAt': deleteField() }),
  })
  // Verification (Stage 4) → the membership form's details into PCS.
  if (rec && stageKey === 'verification') {
    const apps = await getDocs(query(collection(db, MEMBERSHIP_APPLICATIONS), where('pcsEntryId', '==', entryId))).catch(() => null)
    const latest = (apps?.docs || []).map((d) => ({ id: d.id, ...d.data() })).filter((a) => a.status && a.status !== 'pending')
      .sort((a, b) => (toDate(b.createdAt)?.getTime?.() || 0) - (toDate(a.createdAt)?.getTime?.() || 0))[0]
    if (latest) await syncVerifiedApplicationToPcs('membership', latest.id, { stage: 'verified', by })
  }
  return value
}

/**
 * Stage 4: the government ID number + name check (utils/idVerification.js). Kept on the
 * application, or for a paper form in person_documents (staff only). Never on the PCS
 * entry, which every signed-in user can read.
 */
export async function saveMembershipIdCheck({ applicationId = '', pcsEntryId = '', check }) {
  if (!db || !(applicationId || pcsEntryId)) throw new Error('Missing application')
  if (applicationId) await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, applicationId), { idVerification: check })
  else await setDoc(doc(db, PERSON_DOCUMENTS, pcsEntryId), { pcsEntryId, idVerification: check, updatedAt: nowIso() }, { merge: true })
}

/** Stage 8: certificate & card issued → pipeline complete, person becomes a Member
 *  (membershipStatus 'member' + membership number on PCS and their profile). */
export async function completeMembershipPipeline(entry, { membershipNumber, by = '' }) {
  if (!db || !entry?.id) return
  const num = String(membershipNumber || '').trim()
  await updateDoc(doc(db, CARING_PCS_COLLECTION, entry.id), {
    'membershipPipeline.stages.certificateAndCardIssued': { status: 'completed', completedAt: nowIso(), issuedAt: nowIso(), by: by || 'unknown' },
    'membershipPipeline.status': 'completed',
    'membershipPipeline.completedAt': nowIso(),
    ...(num ? { membershipNumber: num } : {}),
  })
  if (entry.visitorId) {
    await upsertMemberProfile(entry.visitorId, { membershipStatus: 'member' }, by).catch((err) => console.error('membershipStatus member:', err))
  }
  if (entry.personId && num) {
    updateDoc(doc(db, 'people', entry.personId), { membershipNumber: num, membershipStatus: 'member', stage: 'member' }).catch(() => {})
  }
}

// ─── Withhold / Continue / Cancel a membership application ───────────────────
// Withhold pauses the pipeline (membershipPipeline.status 'withheld', every stage
// kept) — it drops out of the pipeline feed (query above), Applications Progress
// (application.withheld) and the workspace ribbons (their notifications go to
// status 'withheld'). Continue puts all of it back. Cancel deletes it for good.
const PIPELINE_NOTIF_TYPES = ['cell_leader_approval', 'membership_interview', 'baptism_self_declaration']

async function pipelineNotifications(entryId) {
  const snap = await getDocs(query(collection(db, 'workspace_notifications'), where('candidatePcsId', '==', entryId)))
  return snap.docs.filter((d) => PIPELINE_NOTIF_TYPES.includes(d.data().type))
}

async function membershipApplicationsOf(entryId) {
  const snap = await getDocs(query(collection(db, MEMBERSHIP_APPLICATIONS), where('pcsEntryId', '==', entryId)))
  return snap.docs
}

/** Withhold Application: pause the pipeline where it is. */
export async function withholdMembershipPipeline(entry, { by = '', reason = '', stageLabel = '' } = {}) {
  if (!db || !entry?.id) return null
  const at = nowIso()
  const hold = { at, by: by || 'unknown', reason: String(reason || '').trim(), stageLabel: stageLabel || '' }
  await updateDoc(doc(db, CARING_PCS_COLLECTION, entry.id), {
    'membershipPipeline.status': 'withheld',
    'membershipPipeline.hold': hold,
  })
  const notifs = await pipelineNotifications(entry.id)
  await Promise.all(notifs.filter((d) => ['pending', 'accepted'].includes(d.data().status)).map((d) =>
    updateDoc(d.ref, { status: 'withheld', withheldFrom: d.data().status, withheldAt: at })
      .catch((e) => console.error('withhold notification:', e))))
  const apps = await membershipApplicationsOf(entry.id)
  await Promise.all(apps.map((d) => updateDoc(d.ref, { withheld: true, withheldAt: at, withheldBy: hold.by })
    .catch((e) => console.error('withhold application:', e))))
  return hold
}

/** Continue Application: back to in progress, notifications re-opened. */
export async function resumeMembershipPipeline(entry, { by = '' } = {}) {
  if (!db || !entry?.id) return
  const at = nowIso()
  const hold = entry.membershipPipeline?.hold || {}
  await updateDoc(doc(db, CARING_PCS_COLLECTION, entry.id), {
    'membershipPipeline.status': 'in_progress',
    'membershipPipeline.hold': deleteField(),
    'membershipPipeline.lastHold': { ...hold, resumedAt: at, resumedBy: by || 'unknown' },
  })
  const notifs = await pipelineNotifications(entry.id)
  await Promise.all(notifs.filter((d) => d.data().status === 'withheld').map((d) =>
    updateDoc(d.ref, { status: d.data().withheldFrom || 'pending', withheldFrom: deleteField(), withheldAt: deleteField() })
      .catch((e) => console.error('resume notification:', e))))
  const apps = await membershipApplicationsOf(entry.id)
  await Promise.all(apps.filter((d) => d.data().withheld).map((d) =>
    updateDoc(d.ref, { withheld: false, withheldAt: '', withheldBy: '' })
      .catch((e) => console.error('resume application:', e))))
}

/** Cancel Application: delete the application(s), close the notifications and take
 *  the pipeline off the PCS profile (status back from "Membership – In Progress"). */
export async function cancelMembershipPipeline(entry, { by = '' } = {}) {
  if (!db || !entry?.id) return
  const at = nowIso()
  const notifs = await pipelineNotifications(entry.id)
  await Promise.all(notifs.filter((d) => ['pending', 'accepted', 'withheld'].includes(d.data().status)).map((d) =>
    updateDoc(d.ref, { status: 'cancelled', respondedAt: at })
      .catch((e) => console.error('cancel notification:', e))))
  const apps = await membershipApplicationsOf(entry.id)
  await Promise.all(apps.map((d) => deleteDoc(d.ref)))
  await updateDoc(doc(db, CARING_PCS_COLLECTION, entry.id), { membershipPipeline: deleteField() })
  if (entry.visitorId) {
    const profile = await getMemberProfile(entry.visitorId).catch(() => null)
    if (profile?.membershipStatus === 'applying') {
      await upsertMemberProfile(entry.visitorId, { membershipStatus: '' }, by || 'membership cancelled')
        .catch((e) => console.error('membershipStatus reset:', e))
    }
  }
}

/** Write a PCS entry's Away/Active availability (patch from buildAwayPatch / buildReturnPatch). */
export async function setPCSAwayStatus(id, patch, updatedBy = '') {
  if (!db || !id) return
  await updateDoc(doc(db, CARING_PCS_COLLECTION, id), {
    ...patch,
    awayUpdatedBy: updatedBy || 'unknown',
    awayUpdatedAt: Timestamp.now(),
  })
}

/** Founder / Senior Pastor: save a PCS entry's Deacon Office (only that field). */
export async function setPCSDeaconOffice(id, deaconOffice) {
  if (!db || !id) return
  await updateDoc(doc(db, CARING_PCS_COLLECTION, id), { deaconOffice })
}

/** Append a pastoral follow-up note to a PCS entry; returns the saved item. */
export async function addPCSFollowUp(id, note, by = '') {
  if (!db || !id) return null
  const item = { at: new Date().toISOString(), by: by || 'unknown', note: String(note || '').trim() }
  await updateDoc(doc(db, CARING_PCS_COLLECTION, id), { followUps: arrayUnion(item) })
  return item
}

export async function getPCSEntries() {
  if (!db) return []
  const q = query(collection(db, CARING_PCS_COLLECTION), orderBy('addedAt', 'desc'))
  const snap = await getDocs(q)
  return snap.docs.map(mapPCSDoc).filter(e => e.status !== 'inactive')
}

/** One PCS entry by id, or null (e.g. "Open PCS profile" from an application ribbon). */
export async function getPCSEntryById(id) {
  if (!db || !id) return null
  const snap = await getDoc(doc(db, CARING_PCS_COLLECTION, id))
  return snap.exists() ? mapPCSDoc(snap) : null
}

// Lightweight lookup readable by any signed-in user (no sensitive PCS data)
export async function getPCSLookup() {
  if (!db) return []
  const snap = await getDocs(collection(db, PCS_LOOKUP_COLLECTION))
  return snap.docs.map(d => {
    const data = d.data()
    return { id: d.id, visitorId: data.visitorId || '', name: data.name || '', phone: data.phone || '' }
  })
}

// Bulk-sync all active PCS entries into pcs_lookup (run by Caring Director on tab load)
export async function syncAllPCSToLookup(pcsEntries) {
  if (!db) return
  const existing = await getDocs(collection(db, PCS_LOOKUP_COLLECTION))
  const existingIds = new Set(existing.docs.map(d => d.id))
  const activeIds = new Set(pcsEntries.map(e => e.id))
  const batch = writeBatch(db)
  // Add/update entries that are missing from lookup
  pcsEntries.forEach(e => {
    if (!existingIds.has(e.id)) {
      batch.set(doc(db, PCS_LOOKUP_COLLECTION, e.id), {
        visitorId: e.visitorId || '', name: e.name || '', phone: e.phone || '',
      })
    }
  })
  // Remove stale entries no longer active
  existing.docs.forEach(d => {
    if (!activeIds.has(d.id)) batch.delete(d.ref)
  })
  await batch.commit()
}

export async function getInactivePCSEntries() {
  if (!db) return []
  const q = query(collection(db, CARING_PCS_COLLECTION), orderBy('addedAt', 'desc'))
  const snap = await getDocs(q)
  return snap.docs.map(mapPCSDoc).filter(e => e.status === 'inactive' && !e.mergedInto)
}

// Silence the "Removed from Cell — still in PCS" alert for one entry without removing
// them from PCS — used by the "Dismiss / Keep in PCS" action on that notification.
export async function dismissInactiveCellAlert(id) {
  if (!db || !id) return
  await updateDoc(doc(db, CARING_PCS_COLLECTION, id), { inactiveCellAlertDismissed: true })
}

export async function deactivatePCSEntry(id, removedBy = '') {
  if (!db || !id) return
  await updateDoc(doc(db, CARING_PCS_COLLECTION, id), {
    status: 'inactive',
    removedAt: Timestamp.now(),
    removedBy,
  })
  deleteDoc(doc(db, PCS_LOOKUP_COLLECTION, id)).catch(() => {})
}

/** Active PCS entry for the same person: same visitorId, or same name + phone. */
async function findActivePCSEntryFor(data) {
  const live = (snap) => snap.docs.map(mapPCSDoc).filter(e => e.status !== 'inactive')
  const byVisitor = live(await getDocs(query(collection(db, CARING_PCS_COLLECTION), where('visitorId', '==', data.visitorId))))
  if (byVisitor.length) return byVisitor[0]
  const normName = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
  const ph = String(data.phone || '').replace(/\D/g, '').slice(-10)
  const nm = normName(data.name)
  if (ph.length !== 10 || !nm) return null
  const byPhone = live(await getDocs(query(collection(db, CARING_PCS_COLLECTION), where('phone', '==', data.phone))))
  return byPhone.find(e => normName(e.name) === nm) || null
}

export async function addPCSEntry(data) {
  if (!db) return null
  // A PCS entry must be linked to a D-Light visitor record — no freeform/unlinked adds.
  if (!data.visitorId) throw new Error('A linked visitor record is required to add someone to PCS.')

  // Duplicate guard (two windows / double clicks adding the same person):
  // 1) an active entry already exists for this visitor, or for the same name + phone
  //    → reuse it (fill any blanks) instead of creating another;
  // 2) otherwise create with a deterministic id ("v_<visitorId>") inside a
  //    transaction, so two simultaneous adds resolve to the same document.
  const existing = await findActivePCSEntryFor(data)
  if (existing) {
    // Relocated (former): adding them again brings back their old records too.
    if (existing.relocated) await restoreRelocatedPCSEntry(existing.id)
    const fill = {}
    ;['phone', 'email', 'dob', 'nativity', 'currentPlace', 'serviceAttended', 'howKnown', 'attendedDate'].forEach(k => {
      if (!existing[k] && data[k]) fill[k] = String(data[k])
    })
    if (Object.keys(fill).length) await updateDoc(doc(db, CARING_PCS_COLLECTION, existing.id), { ...fill, updatedAt: Timestamp.now() })
    return existing.id
  }
  const ref = doc(db, CARING_PCS_COLLECTION, `v_${data.visitorId}`)
  const payload = {
    visitorId: data.visitorId || '',
    personId: data.personId || '',
    name: data.name || '',
    phone: data.phone || '',
    email: data.email || '',
    dob: data.dob || '',
    nativity: data.nativity || '',
    currentPlace: data.currentPlace || '',
    serviceAttended: data.serviceAttended || '',
    howKnown: data.howKnown || '',
    attendedDate: data.attendedDate || '',
    year: data.year ? Number(data.year) : null,
    membershipNumber: data.membershipNumber || '',
    leadershipPosition: data.leadershipPosition || '',
    addedAt: Timestamp.now(),
    addedBy: data.addedBy || 'unknown',
  }
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref)
    // An archived/removed doc at this id is reused (re-adding the person); a live one wins.
    if (snap.exists() && snap.data().status !== 'inactive') return
    tx.set(ref, payload)
  })
  setDoc(doc(db, PCS_LOOKUP_COLLECTION, ref.id), {
    visitorId: data.visitorId || '',
    name: data.name || '',
    phone: data.phone || '',
  }).catch(() => {})
  return ref.id
}

export async function updatePCSEntry(id, data) {
  if (!db || !id) return
  const payload = {}
  if (data.visitorId !== undefined) payload.visitorId = String(data.visitorId)
  if (data.name !== undefined) payload.name = String(data.name)
  if (data.phone !== undefined) payload.phone = String(data.phone)
  if (data.email !== undefined) payload.email = String(data.email)
  if (data.dob !== undefined) payload.dob = String(data.dob).slice(0, 10)
  if (data.nativity !== undefined) payload.nativity = String(data.nativity)
  if (data.currentPlace !== undefined) payload.currentPlace = String(data.currentPlace)
  if (data.serviceAttended !== undefined) payload.serviceAttended = String(data.serviceAttended)
  if (data.howKnown !== undefined) payload.howKnown = String(data.howKnown)
  // Was missing, so every "link this PCS entry to its People record" write was dropped.
  if (data.personId !== undefined) payload.personId = String(data.personId || '')
  if (data.attendedDate !== undefined) payload.attendedDate = String(data.attendedDate).slice(0, 10)
  if (data.year !== undefined) payload.year = data.year ? Number(data.year) : null
  if (data.membershipNumber !== undefined) payload.membershipNumber = String(data.membershipNumber)
  if (data.memberSince !== undefined) payload.memberSince = String(data.memberSince || '').slice(0, 10)
  if (data.leadershipPosition !== undefined) payload.leadershipPosition = String(data.leadershipPosition)
  if (data.engagementType !== undefined) payload.engagementType = normalizeEngagementType(data.engagementType)
  if (data.displayName !== undefined) payload.displayName = String(data.displayName).trim()
  if (data.howKnownRefId !== undefined) payload.howKnownRefId = String(data.howKnownRefId)
  if (Object.keys(payload).length) await updateDoc(doc(db, CARING_PCS_COLLECTION, id), { ...payload, updatedAt: Timestamp.now() })
  // pcs_lookup is a denormalized name/phone/visitorId index for fast search elsewhere —
  // without this it only catches up the next time someone runs the manual bulk sync.
  if (payload.name !== undefined || payload.phone !== undefined || payload.visitorId !== undefined) {
    const lookupUpdate = {}
    if (payload.name !== undefined) lookupUpdate.name = payload.name
    if (payload.phone !== undefined) lookupUpdate.phone = payload.phone
    if (payload.visitorId !== undefined) lookupUpdate.visitorId = payload.visitorId
    await setDoc(doc(db, PCS_LOOKUP_COLLECTION, id), lookupUpdate, { merge: true }).catch(() => {})
  }
}

export async function deletePCSEntry(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, CARING_PCS_COLLECTION, id))
}

// ── Founder approvals (My Workspace > Approvals) ─────────────────────────────
// Discarding a PCS profile is for records that are wrong (duplicate, entered by
// mistake) — unlike "Remove from PCS", which only marks someone as no longer
// attending. Caring files a request; the profile is locked as 'pending_discard'
// until the Founder approves (profile deleted) or rejects (back to active).
const APPROVALS_COLLECTION = 'approvals'

/** Caring → Founder: ask to discard a PCS profile. Returns the approval id. */
export async function requestPCSDiscard(entry, { reason = '', requestedBy = '', requestedByUid = '' } = {}) {
  if (!db || !entry?.id) return null
  const ref = doc(collection(db, APPROVALS_COLLECTION))
  const batch = writeBatch(db)
  batch.set(ref, {
    type: 'pcs_discard',
    status: 'pending',
    memberId: entry.id,
    memberName: entry.name || '',
    memberPhone: entry.phone || '',
    memberVisitorId: entry.visitorId || '',
    reason: String(reason || '').trim(),
    requestedBy: requestedBy || 'unknown',
    requestedByUid: requestedByUid || '',
    timestamp: Timestamp.now(),
  })
  batch.update(doc(db, CARING_PCS_COLLECTION, entry.id), {
    status: 'pending_discard',
    discardApprovalId: ref.id,
    discardRequestedBy: requestedBy || 'unknown',
    discardRequestedAt: Timestamp.now(),
    discardReason: String(reason || '').trim(),
  })
  await batch.commit()
  return ref.id
}

/** Founder: live list of pending approval requests, newest first. */
export function subscribePendingApprovals(onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, APPROVALS_COLLECTION), where('status', '==', 'pending'))
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => {
      const data = d.data()
      return { id: d.id, ...data, timestamp: toDate(data.timestamp) }
    })
    rows.sort((a, b) => (b.timestamp?.getTime?.() || 0) - (a.timestamp?.getTime?.() || 0))
    onChange(rows)
  }, (err) => { console.error('subscribePendingApprovals failed:', err); onError?.(err) })
}

/** Founder approves: the PCS profile and its lookup row are deleted; the approval
 *  doc stays as the record of what was discarded, by whom and why. */
export async function approvePCSDiscard(approval, decidedBy = '') {
  if (!db || !approval?.id) return
  const batch = writeBatch(db)
  batch.update(doc(db, APPROVALS_COLLECTION, approval.id), { status: 'approved', decidedBy: decidedBy || 'unknown', decidedAt: Timestamp.now() })
  if (approval.memberId) {
    batch.delete(doc(db, CARING_PCS_COLLECTION, approval.memberId))
    batch.delete(doc(db, PCS_LOOKUP_COLLECTION, approval.memberId))
  }
  await batch.commit()
}

/** Founder rejects: the PCS profile goes back to active, request details cleared. */
export async function rejectPCSDiscard(approval, decidedBy = '') {
  if (!db || !approval?.id) return
  const batch = writeBatch(db)
  batch.update(doc(db, APPROVALS_COLLECTION, approval.id), { status: 'rejected', decidedBy: decidedBy || 'unknown', decidedAt: Timestamp.now() })
  if (approval.memberId) {
    const pcsRef = doc(db, CARING_PCS_COLLECTION, approval.memberId)
    const pcsSnap = await getDoc(pcsRef)
    if (pcsSnap.exists()) {
      batch.update(pcsRef, { status: 'active', discardApprovalId: '', discardRequestedBy: '', discardRequestedAt: null, discardReason: '' })
    }
  }
  await batch.commit()
}

// D Light – sub departments (dlight_sub_departments)
const DLIGHT_SUB_DEPARTMENTS_COLLECTION = 'dlight_sub_departments'

const mapDlightSubDepartment = (d) => {
  const data = d.data()
  return {
    id: d.id,
    name: data.name || '',
    servingArea: data.servingArea || '',
    // Older docs have no flag: treated as active (only an explicit false hides one).
    active: data.active !== false,
    createdAt: toDate(data.createdAt),
  }
}

export async function getDlightSubDepartments() {
  if (!db) return []
  const q = query(collection(db, DLIGHT_SUB_DEPARTMENTS_COLLECTION), orderBy('createdAt', 'desc'))
  const snap = await getDocs(q)
  return snap.docs.map(mapDlightSubDepartment)
}

/** Live D Light sub-departments (newest first): the Assign tab's duty rows follow
 *  creates / renames / deletes made anywhere without a reload. Returns unsubscribe. */
export function subscribeDlightSubDepartments(callback, onError) {
  if (!db) { callback([]); return () => {} }
  const q = query(collection(db, DLIGHT_SUB_DEPARTMENTS_COLLECTION), orderBy('createdAt', 'desc'))
  return onSnapshot(q, (snap) => callback(snap.docs.map(mapDlightSubDepartment)), (err) => {
    console.error('subscribeDlightSubDepartments', err)
    onError?.(err)
  })
}

export async function addDlightSubDepartment({ name, servingArea }, createdBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, DLIGHT_SUB_DEPARTMENTS_COLLECTION), {
    name: String(name || '').trim(),
    servingArea: String(servingArea || '').trim(),
    active: true,
    createdAt: serverTimestamp(),
    createdBy: createdBy || 'unknown',
  })
  return ref.id
}

// D Light's sub-department docs carry no department field; its team members are
// stored under the department name 'D Light'.
const DLIGHT_DEPARTMENT_NAME = 'D Light'

export async function updateDlightSubDepartment(id, { name, servingArea }) {
  if (!db || !id) return
  const before = await getDoc(doc(db, DLIGHT_SUB_DEPARTMENTS_COLLECTION, id))
  const nextName = String(name || '').trim()
  await updateDoc(doc(db, DLIGHT_SUB_DEPARTMENTS_COLLECTION, id), {
    name: nextName,
    servingArea: String(servingArea || '').trim(),
    active: true,
  })
  if (before.exists()) await cascadeSubDepartmentToTeamMembers(DLIGHT_DEPARTMENT_NAME, before.data().name, nextName)
}

export async function deleteDlightSubDepartment(id) {
  if (!db || !id) return
  const before = await getDoc(doc(db, DLIGHT_SUB_DEPARTMENTS_COLLECTION, id))
  await deleteDoc(doc(db, DLIGHT_SUB_DEPARTMENTS_COLLECTION, id))
  if (before.exists()) await cascadeSubDepartmentToTeamMembers(DLIGHT_DEPARTMENT_NAME, before.data().name, null)
}

// Sunday Ministry – default program (sunday_program / default doc)
const SUNDAY_PROGRAM_COLLECTION = 'sunday_program'
const SUNDAY_PROGRAM_DEFAULT_DOC_ID = 'default'

export async function getSundayProgramDefault() {
  if (!db) return { items: [], serviceStartTime: '' }
  const ref = doc(db, SUNDAY_PROGRAM_COLLECTION, SUNDAY_PROGRAM_DEFAULT_DOC_ID)
  const snap = await getDoc(ref)
  if (!snap.exists()) return { items: [], serviceStartTime: '' }
  const data = snap.data()
  const items = Array.isArray(data.items)
    ? data.items.map((x, i) => ({
        programName: x.programName || x.name || '',
        order: typeof x.order === 'number' ? x.order : i,
        duration: typeof x.duration === 'number' && x.duration >= 0 ? x.duration : 0,
        startTime: typeof x.startTime === 'string' ? x.startTime : '',
      }))
    : []
  items.sort((a, b) => a.order - b.order)
  return {
    items,
    serviceStartTime: data.serviceStartTime || '',
    parallelPrograms: data.parallelPrograms && typeof data.parallelPrograms === 'object' ? data.parallelPrograms : {},
    // { [programName]: departmentId } — who manages each item (utils/programPeople.js).
    programOwners: data.programOwners && typeof data.programOwners === 'object' ? data.programOwners : {},
    updatedAt: toDate(data.updatedAt),
    updatedBy: data.updatedBy || '',
  }
}

/** Sets (or clears, with '') the department managing one programme item. Saved straight away. */
export async function setSundayProgramOwner(programName, departmentId, updatedBy) {
  if (!db || !programName) return
  await setDoc(doc(db, SUNDAY_PROGRAM_COLLECTION, SUNDAY_PROGRAM_DEFAULT_DOC_ID), {
    programOwners: { [programName]: departmentId ? String(departmentId) : deleteField() },
    updatedBy: updatedBy || 'unknown',
    updatedAt: serverTimestamp(),
  }, { merge: true })
}

export async function setSundayProgramDefault(items, updatedBy, serviceStartTime = '', parallelPrograms = {}) {
  if (!db) return
  const ref = doc(db, SUNDAY_PROGRAM_COLLECTION, SUNDAY_PROGRAM_DEFAULT_DOC_ID)
  const clean = (Array.isArray(items) ? items : [])
    .map((x, i) => ({
      programName: String(x.programName || x.name || '').trim(),
      order: typeof x.order === 'number' ? x.order : i,
      duration: typeof x.duration === 'number' && x.duration >= 0 ? x.duration : 0,
      startTime: typeof x.startTime === 'string' ? x.startTime : '',
    }))
    .filter((x) => x.programName)
  await setDoc(
    ref,
    {
      items: clean,
      serviceStartTime: String(serviceStartTime || ''),
      parallelPrograms: parallelPrograms && typeof parallelPrograms === 'object' ? parallelPrograms : {},
      updatedBy: updatedBy || 'unknown',
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  )
}

// Sunday Ministry – program design (sunday_program / design_plan doc)
const SUNDAY_PROGRAM_DESIGN_DOC_ID = 'design_plan'

export async function getSundayProgramDesign() {
  if (!db) return { designs: {}, customElements: [], customPrograms: [] }
  const ref = doc(db, SUNDAY_PROGRAM_COLLECTION, SUNDAY_PROGRAM_DESIGN_DOC_ID)
  const snap = await getDoc(ref)
  if (!snap.exists()) return { designs: {}, customElements: [], customPrograms: [] }
  const data = snap.data()
  return {
    designs: data.designs || {},
    customElements: Array.isArray(data.customElements) ? data.customElements : [],
    customPrograms: Array.isArray(data.customPrograms) ? data.customPrograms : [],
  }
}

export async function setSundayProgramDesign({ designs, customElements, customPrograms }, updatedBy) {
  if (!db) return
  const ref = doc(db, SUNDAY_PROGRAM_COLLECTION, SUNDAY_PROGRAM_DESIGN_DOC_ID)
  await setDoc(
    ref,
    {
      designs: designs || {},
      customElements: Array.isArray(customElements) ? customElements : [],
      customPrograms: Array.isArray(customPrograms) ? customPrograms : [],
      updatedBy: updatedBy || 'unknown',
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  )
}

// Sunday Ministry – programme notification (sent to departments)
const SUNDAY_NOTIFICATIONS_COLLECTION = 'sunday_notifications'

export async function sendProgramNotification(date, programs, sentBy) {
  if (!db) return
  const ref = doc(db, SUNDAY_NOTIFICATIONS_COLLECTION, date)
  await setDoc(ref, {
    programs: Array.isArray(programs) ? programs : [],
    sentAt: serverTimestamp(),
    sentBy: sentBy || 'unknown',
  })
}

export async function getProgramNotification(date) {
  if (!db) return null
  const ref = doc(db, SUNDAY_NOTIFICATIONS_COLLECTION, date)
  const snap = await getDoc(ref)
  if (!snap.exists()) return null
  const data = snap.data()
  return {
    programs: Array.isArray(data.programs) ? data.programs : [],
    sentAt: toDate(data.sentAt),
    sentBy: data.sentBy || '',
  }
}

// Live counterpart to getProgramNotification — every department's Upcoming Sunday
// page (UpcomingSunday.jsx, shared by Worship/Media/D-Light/Administration) uses this
// so a programme Sunday Ministry publishes/edits after the page has already loaded
// still shows up immediately, with no manual refresh needed.
export function subscribeProgramNotification(date, onChange) {
  if (!db || !date) return () => {}
  const ref = doc(db, SUNDAY_NOTIFICATIONS_COLLECTION, date)
  return onSnapshot(ref, (snap) => {
    if (!snap.exists()) { onChange(null); return }
    const data = snap.data()
    onChange({
      programs: Array.isArray(data.programs) ? data.programs : [],
      sentAt: toDate(data.sentAt),
      sentBy: data.sentBy || '',
    })
  }, () => {})
}

// Department programme inputs (elements + custom programmes per dept per date)
const SUNDAY_DEPT_INPUTS_COLLECTION = 'sunday_dept_inputs'

export async function getDeptProgramInput(date, deptSlug) {
  if (!db) return { programElements: {}, programDurations: {}, customPrograms: [], customElements: [] }
  const ref = doc(db, SUNDAY_DEPT_INPUTS_COLLECTION, `${date}_${deptSlug}`)
  const snap = await getDoc(ref)
  if (!snap.exists()) return { programElements: {}, programDurations: {}, customPrograms: [], customElements: [] }
  const data = snap.data()
  return {
    programElements: data.programElements || {},
    programDurations: data.programDurations || {},
    customPrograms: Array.isArray(data.customPrograms) ? data.customPrograms : [],
    customElements: Array.isArray(data.customElements) ? data.customElements : [],
  }
}

export async function setDeptProgramInput(date, deptSlug, { programElements, programDurations, customPrograms, customElements, programSongs, programAudio }, updatedBy) {
  if (!db) return
  const ref = doc(db, SUNDAY_DEPT_INPUTS_COLLECTION, `${date}_${deptSlug}`)
  await setDoc(ref, {
    programElements: programElements || {},
    programDurations: programDurations || {},
    customPrograms: Array.isArray(customPrograms) ? customPrograms : [],
    customElements: Array.isArray(customElements) ? customElements : [],
    // Media: worship songs attached to a programme element — { [programName]: [songKey] }.
    programSongs: programSongs && typeof programSongs === 'object' ? programSongs : {},
    // Media: audio attached to a programme element — { [programName]: [{ id, name, url, path, size, type }] }.
    programAudio: programAudio && typeof programAudio === 'object' ? programAudio : {},
    updatedAt: serverTimestamp(),
    updatedBy: updatedBy || 'unknown',
  })
}

// Sunday Ministry – pre-service monthly schedule (sunday_pre_service/{date} docs).
// Leader + Speaker options are drawn live from the Sunday Ministry team roster's
// Pre-Service sub-department (see PreServiceTab, SundayCrew.jsx) rather than a
// separately-managed name list.
const SUNDAY_PRE_SERVICE_COLLECTION = 'sunday_pre_service'

export async function getSundayPreServiceEntry(dateStr) {
  if (!db || !dateStr) return null
  const id = String(dateStr).slice(0, 10)
  const snap = await getDoc(doc(db, SUNDAY_PRE_SERVICE_COLLECTION, id))
  if (!snap.exists()) return null
  const data = snap.data()
  return {
    date: id,
    speakers: Array.isArray(data.speakers) ? data.speakers.map((n) => String(n).trim()).filter(Boolean) : [],
    topics: Array.isArray(data.topics) ? data.topics.map((t) => String(t).trim()).filter(Boolean) : [],
    // Sunday Ministry team roster (department_team_members) doc id for the
    // assigned Pre-Service Leader — see PreServiceTab, SundayCrew.jsx.
    leaderMemberId: data.leaderMemberId || '',
    leaderName: data.leaderName || '',
  }
}

/**
 * Live Pre-Service entry for one Sunday (same shape as getSundayPreServiceEntry, null
 * when none) — the Weekly Crew Assign tab, run sheet and Media Control Center follow
 * the monthly Pre-Service schedule through this, so edits there show up at once.
 */
export function subscribeSundayPreServiceEntry(dateStr, onData, onError) {
  if (!db || !dateStr) { onData(null); return () => {} }
  const id = String(dateStr).slice(0, 10)
  return onSnapshot(doc(db, SUNDAY_PRE_SERVICE_COLLECTION, id), (snap) => {
    if (!snap.exists()) { onData(null); return }
    const data = snap.data()
    onData({
      date: id,
      speakers: Array.isArray(data.speakers) ? data.speakers.map((n) => String(n).trim()).filter(Boolean) : [],
      topics: Array.isArray(data.topics) ? data.topics.map((t) => String(t).trim()).filter(Boolean) : [],
      leaderMemberId: data.leaderMemberId || '',
      leaderName: data.leaderName || '',
    })
  }, (e) => { console.warn('subscribeSundayPreServiceEntry', e); onError?.(e); onData(null) })
}

export async function setSundayPreServiceEntry(dateStr, { speakers, topics, leaderMemberId, leaderName }, updatedBy) {
  if (!db || !dateStr) return
  const id = String(dateStr).slice(0, 10)
  await setDoc(
    doc(db, SUNDAY_PRE_SERVICE_COLLECTION, id),
    {
      date: id,
      // Up to 5 speakers per Sunday (see PreServiceTab, SundayCrew.jsx).
      speakers: (Array.isArray(speakers) ? speakers : []).map((n) => String(n).trim()).filter(Boolean).slice(0, 5),
      topics: (Array.isArray(topics) ? topics : []).map((t) => String(t).trim()).filter(Boolean),
      leaderMemberId: leaderMemberId || '',
      leaderName: leaderName || '',
      updatedBy: String(updatedBy || ''),
      updatedAt: Timestamp.now(),
    },
    { merge: true }
  )
}

// Batch-writes every Sunday's Pre-Service entry for a month in one commit — backs
// the monthly "Save Month Schedule" table (mirrors setSecCoreSundayLeaderMonth).
// Only ever writes `speakers` — the table this backs has no Leader or Topics
// column (Pre-Service Leader is a standing position assigned via Admin User
// Management, not a per-Sunday pick here; see isPreServiceLeaderInPositions).
// Deliberately omits leaderMemberId/leaderName/topics from the payload rather
// than writing them blank, so merge:true leaves any pre-existing values on
// these docs untouched instead of silently wiping them on every save.
export async function setSundayPreServiceMonth(entries, updatedBy) {
  if (!db || !entries?.length) return
  const batch = writeBatch(db)
  entries.forEach(({ date, speakers }) => {
    const id = String(date).slice(0, 10)
    batch.set(doc(db, SUNDAY_PRE_SERVICE_COLLECTION, id), {
      date: id,
      speakers: (Array.isArray(speakers) ? speakers : []).map((n) => String(n).trim()).filter(Boolean).slice(0, 5),
      updatedBy: String(updatedBy || ''),
      updatedAt: Timestamp.now(),
    }, { merge: true })
  })
  await batch.commit()
}

// Pre-Service Leader is a standing position (see isPreServiceLeaderInPositions,
// sundayMinistryAccess.js) — single-slot: assigning someone new revokes the
// previous holder's position first, so app access always reflects whoever is
// currently assigned rather than accumulating past leaders. This pointer doc
// tracks who currently holds it, so a reassignment can find and revoke them
// without scanning every user. Writing to another user's `positions[]` requires
// Founder-level access under firestore.rules (users/{userId} is self-or-Founder
// only) — callers must only invoke this as a Founder; see PreServiceTab.
const PRE_SERVICE_LEADER_DOC_ID = 'pre_service_leader'

export async function getCurrentPreServiceLeader() {
  if (!db) return null
  const snap = await getDoc(doc(db, SUNDAY_PROGRAM_COLLECTION, PRE_SERVICE_LEADER_DOC_ID))
  return snap.exists() ? snap.data() : null
}

const PRE_SERVICE_LEADER_POSITION = { department: 'Sunday Ministry', position: 'Pre-Service Leader' }

function isPreServiceLeaderPosition(p) {
  return p?.department === PRE_SERVICE_LEADER_POSITION.department && p?.position === PRE_SERVICE_LEADER_POSITION.position
}

// newLeader: { uid, name, email } or null to clear the role entirely.
export async function setPreServiceLeader(newLeader, updatedBy) {
  if (!db) return
  const current = await getCurrentPreServiceLeader()

  if (current?.uid && current.uid !== newLeader?.uid) {
    const prevRef = doc(db, 'users', current.uid)
    const prevSnap = await getDoc(prevRef)
    if (prevSnap.exists()) {
      const positions = Array.isArray(prevSnap.data().positions) ? prevSnap.data().positions : []
      await updateDoc(prevRef, { positions: positions.filter((p) => !isPreServiceLeaderPosition(p)) })
    }
  }

  if (newLeader?.uid && newLeader.uid !== current?.uid) {
    const nextRef = doc(db, 'users', newLeader.uid)
    const nextSnap = await getDoc(nextRef)
    if (nextSnap.exists()) {
      const positions = Array.isArray(nextSnap.data().positions) ? nextSnap.data().positions : []
      if (!positions.some(isPreServiceLeaderPosition)) {
        await updateDoc(nextRef, { positions: [...positions, PRE_SERVICE_LEADER_POSITION] })
      }
    }
  }

  await setDoc(doc(db, SUNDAY_PROGRAM_COLLECTION, PRE_SERVICE_LEADER_DOC_ID), {
    uid: newLeader?.uid || null,
    name: newLeader?.name || '',
    email: newLeader?.email || '',
    updatedBy: String(updatedBy || ''),
    updatedAt: Timestamp.now(),
  })
}

// Sunday Ministry – crew roster + weekly entries
const SUNDAY_CREW_ROSTER_DOC_ID = 'crew_roster'
const SUNDAY_CREW_ENTRIES_COLLECTION = 'sunday_crew_entries'

export async function getSundayCrewRoster() {
  if (!db) return []
  const snap = await getDoc(doc(db, SUNDAY_PROGRAM_COLLECTION, SUNDAY_CREW_ROSTER_DOC_ID))
  if (!snap.exists()) return []
  const data = snap.data()
  return Array.isArray(data.members)
    ? data.members.map((m) => ({ name: String(m.name || '').trim(), role: String(m.role || '').trim() })).filter((m) => m.name)
    : []
}

export async function setSundayCrewRoster(members, updatedBy) {
  if (!db) return
  const clean = (Array.isArray(members) ? members : [])
    .map((m) => ({ name: String(m.name || '').trim(), role: String(m.role || '').trim() }))
    .filter((m) => m.name)
  await setDoc(
    doc(db, SUNDAY_PROGRAM_COLLECTION, SUNDAY_CREW_ROSTER_DOC_ID),
    { members: clean, updatedBy: String(updatedBy || ''), updatedAt: Timestamp.now() },
    { merge: true }
  )
}

export async function getSundayCrewEntry(dateStr) {
  if (!db || !dateStr) return null
  const id = String(dateStr).slice(0, 10)
  const snap = await getDoc(doc(db, SUNDAY_CREW_ENTRIES_COLLECTION, id))
  if (!snap.exists()) return null
  const data = snap.data()
  return {
    date: id,
    serving: Array.isArray(data.serving) ? data.serving.map((n) => String(n).trim()).filter(Boolean) : [],
    notes: String(data.notes || ''),
  }
}

export async function setSundayCrewEntry(dateStr, { serving, notes }, updatedBy) {
  if (!db || !dateStr) return
  const id = String(dateStr).slice(0, 10)
  await setDoc(
    doc(db, SUNDAY_CREW_ENTRIES_COLLECTION, id),
    {
      date: id,
      serving: (Array.isArray(serving) ? serving : []).map((n) => String(n).trim()).filter(Boolean),
      notes: String(notes || ''),
      updatedBy: String(updatedBy || ''),
      updatedAt: Timestamp.now(),
    },
    { merge: true }
  )
}

// Sunday program timing (sunday_program_log)
const SUNDAY_PROGRAM_LOG_COLLECTION = 'sunday_program_log'

export async function addSundayProgramLog(data) {
  if (!db) return null
  const start = data.startTime instanceof Date ? data.startTime : new Date(data.startTime || Date.now())
  const ref = await addDoc(collection(db, SUNDAY_PROGRAM_LOG_COLLECTION), {
    programName: data.programName || '',
    startTime: Timestamp.fromDate(start),
    reportDate: String(data.reportDate || '').slice(0, 10),
  })
  return ref.id
}

export async function getSundayProgramLogsByDate(reportDate) {
  if (!db || !reportDate) return []
  const dateStr = String(reportDate).slice(0, 10)
  const q = query(
    collection(db, SUNDAY_PROGRAM_LOG_COLLECTION),
    where('reportDate', '==', dateStr),
    orderBy('startTime', 'asc')
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      programName: data.programName || '',
      startTime: toDate(data.startTime),
      reportDate: data.reportDate || '',
    }
  })
}

export async function updateSundayProgramLog(id, startTime) {
  if (!db || !id) return
  const start = startTime instanceof Date ? startTime : new Date(startTime)
  await updateDoc(doc(db, SUNDAY_PROGRAM_LOG_COLLECTION, id), {
    startTime: Timestamp.fromDate(start),
  })
}

// Pastor department remarks (Senior Pastor hub – one doc per department)
const PASTOR_REMARKS_COLLECTION = 'pastor_department_remarks'

export async function getPastorRemarks(department) {
  if (!db || !department) return null
  const ref = doc(db, PASTOR_REMARKS_COLLECTION, String(department))
  const snap = await getDoc(ref)
  if (!snap.exists()) return null
  const data = snap.data()
  return { id: snap.id, ...data, updatedAt: toDate(data.updatedAt) }
}

export async function setPastorRemarks(department, payload, updatedBy) {
  if (!db || !department) return null
  const { notes = '' } = payload
  const ref = doc(db, PASTOR_REMARKS_COLLECTION, String(department))
  await setDoc(ref, {
    department: String(department),
    notes: String(notes),
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
  return ref.id
}

// Sunday Ministry – Sunday Report (one doc per date, keyed by date yyyy-MM-dd)
const SUNDAY_REPORTS_COLLECTION = 'sunday_reports'

const DEFAULT_SUNDAY_REPORT = {
  /** True once the report has been saved through the "Save" action — the page then shows
   *  a read-only summary ("filed") instead of the edit form, until "Edit" is tapped. */
  filed: false,
  sundayMinistryTeam: [],
  pastoralAttendees: [],
  /** Per–cell-group attendance: { [cellGroupDocId]: string[] (member names) } */
  sundayCellAttendance: {},
  olive: [],
  jordan: [],
  bethany: [],
  edenStream: [],
  bethel: [],
  newCell1: [],
  children: [],
  newComers: [],
  others: [],
  nonCell: [],
  secondWeekAttendeesNames: [],
  thirdWeekAttendeesNames: [],
  fourthWeekAttendeesNames: [],
  programList: [],
  preservice: { lead1: '', lead2: '' },
  summary: {
    cellAttendance: '',
    othersCount: '',
    nonCellCount: '',
    newcomers: '',
    secondWeekAttendees: '',
    sundaySchool: '',
    totalAdults: '',
    totalAttendance: '',
  },
}

function normalizeReport(data) {
  const sca = data.sundayCellAttendance
  const sundayCellAttendance =
    sca && typeof sca === 'object' && !Array.isArray(sca)
      ? Object.fromEntries(
          Object.entries(sca).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []])
        )
      : {}
  // Per-cell names marked "Away" (travel/vacation) for this Sunday — neither present
  // nor absent; see utils/awayStatus.js.
  const away = data.sundayCellAway
  const sundayCellAway =
    away && typeof away === 'object' && !Array.isArray(away)
      ? Object.fromEntries(
          Object.entries(away).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []])
        )
      : {}
  return {
    date: data.date || '',
    filed: !!data.filed,
    sundayMinistryTeam: Array.isArray(data.sundayMinistryTeam) ? data.sundayMinistryTeam : [],
    pastoralAttendees: Array.isArray(data.pastoralAttendees) ? data.pastoralAttendees : [],
    pastoralLinked: data.pastoralLinked && typeof data.pastoralLinked === 'object' ? data.pastoralLinked : {},
    sundayCellAttendance,
    sundayCellAway,
    olive: Array.isArray(data.olive) ? data.olive : [],
    jordan: Array.isArray(data.jordan) ? data.jordan : [],
    bethany: Array.isArray(data.bethany) ? data.bethany : [],
    edenStream: Array.isArray(data.edenStream) ? data.edenStream : [],
    bethel: Array.isArray(data.bethel) ? data.bethel : [],
    newCell1: Array.isArray(data.newCell1) ? data.newCell1 : [],
    children: Array.isArray(data.children) ? data.children : [],
    newComers: Array.isArray(data.newComers) ? data.newComers : [],
    others: Array.isArray(data.others) ? data.others : [],
    othersLinked: data.othersLinked && typeof data.othersLinked === 'object' ? data.othersLinked : {},
    nonCell: Array.isArray(data.nonCell) ? data.nonCell : [],
    secondWeekAttendeesNames: Array.isArray(data.secondWeekAttendeesNames) ? data.secondWeekAttendeesNames : [],
    thirdWeekAttendeesNames: Array.isArray(data.thirdWeekAttendeesNames) ? data.thirdWeekAttendeesNames : [],
    fourthWeekAttendeesNames: Array.isArray(data.fourthWeekAttendeesNames) ? data.fourthWeekAttendeesNames : [],
    riverKids: Array.isArray(data.riverKids) ? data.riverKids.filter(Boolean) : [],
    programList: Array.isArray(data.programList) ? data.programList : [],
    preservice: data.preservice && typeof data.preservice === 'object' ? { lead1: data.preservice.lead1 || '', lead2: data.preservice.lead2 || '' } : { lead1: '', lead2: '' },
    summary: data.summary && typeof data.summary === 'object'
      ? {
          cellAttendance: data.summary.cellAttendance ?? '',
          othersCount: data.summary.othersCount ?? '',
          nonCellCount: data.summary.nonCellCount ?? '',
          newcomers: data.summary.newcomers ?? '',
          secondWeekAttendees: data.summary.secondWeekAttendees ?? '',
          riverKids: data.summary.riverKids ?? '',
          sundaySchool: data.summary.sundaySchool ?? '',
          totalAdults: data.summary.totalAdults ?? '',
          totalAttendance: data.summary.totalAttendance ?? '',
        }
      : { ...DEFAULT_SUNDAY_REPORT.summary },
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  }
}

export async function deleteSundayReport(dateStr) {
  if (!db || !dateStr) return
  await deleteDoc(doc(db, SUNDAY_REPORTS_COLLECTION, String(dateStr).slice(0, 10)))
}

export async function pushProgramToSundayReport(dateStr, items) {
  if (!db || !dateStr) return
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  const payload = items
    .map((x) => ({ programName: String(x.programName || '').trim(), order: typeof x.order === 'number' ? x.order : 0 }))
    .filter((x) => x.programName)
  await setDoc(ref, { date: id, programList: payload }, { merge: true })
}

export async function getSundayReport(dateStr) {
  if (!db || !dateStr) return null
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  const snap = await getDoc(ref)
  if (!snap.exists()) return { id, date: id, ...DEFAULT_SUNDAY_REPORT, riverKids: [] }
  const data = snap.data()
  return {
    id: snap.id,
    ...normalizeReport({
      ...data,
      createdAt: toDate(data.createdAt),
      updatedAt: toDate(data.updatedAt),
    }),
  }
}

/** Real-time subscription to just the riverKids field of a sunday_reports doc. */
export function subscribeSundayReportRiverKids(dateStr, callback) {
  if (!db || !dateStr) return () => {}
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  return onSnapshot(ref, snap => {
    const data = snap.data() || {}
    callback(Array.isArray(data.riverKids) ? data.riverKids.filter(Boolean) : [])
  })
}

/** Real-time subscription to a single flat name-array field on a sunday_reports doc —
 *  used for fields another department can write to concurrently (e.g. D-Light marking
 *  second/third/fourth week comers while Sunday Ministry has the report open). */
export function subscribeSundayReportNameField(dateStr, fieldKey, callback) {
  if (!db || !dateStr || !fieldKey) return () => {}
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  return onSnapshot(ref, (snap) => {
    const data = snap.data() || {}
    callback(Array.isArray(data[fieldKey]) ? data[fieldKey].filter(Boolean) : [])
  })
}

/** Patch a single flat name-array field (e.g. 'others', 'nonCell') on a sunday_reports doc. */
export async function patchSundayReportNameField(dateStr, fieldKey, names, updatedBy) {
  if (!db || !dateStr || !fieldKey) return
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  await setDoc(ref, {
    date: id,
    [fieldKey]: Array.isArray(names) ? names.filter(Boolean) : [],
    updatedAt: Timestamp.now(),
    updatedBy: updatedBy || 'unknown',
  }, { merge: true })
}

/** Patch one cell's name list inside sundayCellAttendance on a sunday_reports doc. */
export async function patchSundayReportCellAttendance(dateStr, cellId, names, updatedBy) {
  if (!db || !dateStr || !cellId) return
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  await setDoc(ref, { date: id }, { merge: true })
  await updateDoc(ref, {
    [`sundayCellAttendance.${cellId}`]: Array.isArray(names) ? names.filter(Boolean) : [],
    updatedAt: Timestamp.now(),
    updatedBy: updatedBy || 'unknown',
  })
}

/** Write just the riverKids array — used by both Sunday Ministry and River Kids Sunday School. */
export async function patchSundayReportRiverKids(dateStr, names, updatedBy) {
  if (!db || !dateStr) return
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  await setDoc(ref, {
    date: id,
    riverKids: Array.isArray(names) ? names.filter(Boolean) : [],
    updatedAt: Timestamp.now(),
    updatedBy: updatedBy || 'unknown',
  }, { merge: true })
}

export async function getRecentNonCellAttendees(numWeeks = 6) {
  if (!db) return []
  const q = query(collection(db, SUNDAY_REPORTS_COLLECTION), orderBy('date', 'desc'), limit(numWeeks))
  const snap = await getDocs(q)
  const nameMap = new Map() // normalised → { name, lastSeen, count }
  snap.docs.forEach((d) => {
    const nonCell = d.data().nonCell
    if (!Array.isArray(nonCell)) return
    nonCell.filter(Boolean).forEach((n) => {
      const norm = String(n).trim().toLowerCase()
      if (!norm) return
      if (!nameMap.has(norm)) {
        nameMap.set(norm, { name: String(n).trim(), norm, lastSeen: d.id, count: 1 })
      } else {
        nameMap.get(norm).count++
      }
    })
  })
  return Array.from(nameMap.values()).sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Live version of the old one-time getRecentSundayAttendanceWeeks — subscribes to
 * both sunday_reports (name-based attendance: pastoral, cells, non-cell, others,
 * new comers, river kids, 2nd/3rd/4th week attendees) AND person_sunday_attendance
 * (ID-based check-ins, written whenever a Non Cell/Others attendee is linked to a
 * real People Directory or D-Light visitor record — see recordPersonSundayAttendance
 * in SundayReport.jsx), merging both into each week's presence data. This is what
 * lets consecutive-absence calculations match a PCS entry by its real visitorId
 * (reliable) as well as by name (fallback, for weeks that were never explicitly
 * linked), and lets the badge update live instead of only refreshing on tab-mount.
 *
 * Emits an array of { date, names: Set<lowercased name>, ids: Set<'p:'+personId |
 * 'v:'+visitorId> } sorted most-recent-first, on every relevant Firestore change.
 * Returns an unsubscribe function.
 */
export function subscribeToRecentSundayAttendanceWeeks(numWeeks, onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  let latestReportDocs = []
  let latestPersonAttendance = []

  const emit = () => {
    const idsByDate = new Map()
    latestPersonAttendance.forEach((rec) => {
      const date = String(rec.date || '').slice(0, 10)
      if (!date) return
      if (!idsByDate.has(date)) idsByDate.set(date, new Set())
      const set = idsByDate.get(date)
      if (rec.personId) set.add(`p:${rec.personId}`)
      if (rec.visitorId) set.add(`v:${rec.visitorId}`)
    })

    const weeks = latestReportDocs
      .map((d) => {
        const data = d.data()
        const names = new Set()
        // `profileNames` = names from every list EXCEPT River Kids and linked Others.
        // Unlinked Others names (unidentified headcount) are in neither set, so a
        // typed "Ramesh" in Others never credits whoever shares that name.
        const profileNames = new Set()
        const addAll = (arr, { profile = true } = {}) => {
          if (!Array.isArray(arr)) return
          arr.forEach((n) => {
            const norm = String(n).trim().toLowerCase()
            if (!norm) return
            names.add(norm)
            if (profile) profileNames.add(norm)
          })
        }
        addAll(data.nonCell)
        addAll(identifiedOthers(data), { profile: false })
        addAll(data.newComers)
        addAll(data.pastoralAttendees)
        addAll(data.riverKids, { profile: false })
        addAll(data.secondWeekAttendeesNames)
        addAll(data.thirdWeekAttendeesNames)
        addAll(data.fourthWeekAttendeesNames)
        const sca = data.sundayCellAttendance
        if (sca && typeof sca === 'object') Object.values(sca).forEach((arr) => addAll(arr))
        // Names marked Away this Sunday — absence counters skip the week for them.
        const awayNames = new Set()
        const away = data.sundayCellAway
        if (away && typeof away === 'object') {
          Object.values(away).forEach((arr) => (Array.isArray(arr) ? arr : []).forEach((n) => {
            const norm = String(n).trim().toLowerCase()
            if (norm) awayNames.add(norm)
          }))
        }
        // River Kids (Sunday School) names on their own — callers that only care about
        // adults (PCS "Recommended to Add") use this to leave children out.
        const kidNames = new Set()
        ;(Array.isArray(data.riverKids) ? data.riverKids : []).forEach((n) => {
          const norm = String(n).trim().toLowerCase()
          if (norm) kidNames.add(norm)
        })
        return { date: d.id, names, profileNames, awayNames, kidNames, ids: idsByDate.get(d.id) || new Set() }
      })
      .sort((a, b) => b.date.localeCompare(a.date))

    onChange(weeks)
  }

  const unsubReports = onSnapshot(
    query(collection(db, SUNDAY_REPORTS_COLLECTION), orderBy('date', 'desc'), limit(numWeeks)),
    (snap) => { latestReportDocs = snap.docs; emit() },
    (err) => { console.error('subscribeToRecentSundayAttendanceWeeks (reports):', err); onError?.() }
  )
  const unsubPersonAttendance = onSnapshot(
    collection(db, PERSON_SUNDAY_ATTENDANCE_COLLECTION),
    (snap) => { latestPersonAttendance = snap.docs.map((d) => d.data()); emit() },
    (err) => {
      // Non-fatal — this collection is a secondary ID-matching enrichment on top of
      // sunday_reports (e.g. permission-denied if its rules haven't deployed yet).
      // Fall back to name-only matching instead of calling onError and wiping out
      // otherwise-good report data via the caller's error handler.
      console.error('subscribeToRecentSundayAttendanceWeeks (person attendance):', err)
      latestPersonAttendance = []
      emit()
    }
  )

  return () => { unsubReports(); unsubPersonAttendance() }
}

// "Others" on a Sunday report = people Sunday Ministry couldn't identify (not a
// newcomer, D-Light visitor or known attendee) — a headcount, never matched to anyone
// by name. Only entries an older report explicitly linked to a profile (othersLinked)
// count as that person; new reports move an identified name out of Others instead.
function identifiedOthers(data) {
  const linked = data?.othersLinked || {}
  return (Array.isArray(data?.others) ? data.others : []).filter((n) => linked[String(n).trim().toLowerCase()])
}

/**
 * Count how many distinct Sunday reports (weeks) each name appears in, across
 * nonCell, others, newComers, secondWeekAttendeesNames, and every cell's
 * sundayCellAttendance list. Name-based matching (lowercased, trimmed), same
 * approach as the rest of the Sunday attendance code.
 * Returns a Map<normalizedName, count>.
 */
// Shared by addSundayReportAttendanceCounts and getSundayAttendanceNameSetsInRange so
// every caller unions the same set of fields per report doc.
function extractAttendanceNamesFromReport(data) {
  const namesThisWeek = new Set()
  const addAll = (arr) => {
    if (!Array.isArray(arr)) return
    arr.forEach((n) => {
      const norm = String(n).trim().toLowerCase()
      if (norm) namesThisWeek.add(norm)
    })
  }
  addAll(data.nonCell)
  addAll(identifiedOthers(data))
  addAll(data.newComers)
  addAll(data.secondWeekAttendeesNames)
  addAll(data.thirdWeekAttendeesNames)
  addAll(data.fourthWeekAttendeesNames)
  const sca = data.sundayCellAttendance
  if (sca && typeof sca === 'object') {
    Object.values(sca).forEach((arr) => addAll(arr))
  }
  return namesThisWeek
}

// Shared by getSundayAttendanceCountsByName and getSundayAttendanceCountsByNameInRange
// so both count the same set of fields per report doc.
function addSundayReportAttendanceCounts(counts, data) {
  extractAttendanceNamesFromReport(data).forEach((norm) => {
    counts.set(norm, (counts.get(norm) || 0) + 1)
  })
}

export async function getSundayAttendanceCountsByName() {
  const counts = new Map()
  if (!db) return counts
  const snap = await getDocs(collection(db, SUNDAY_REPORTS_COLLECTION))
  snap.docs.forEach((d) => addSundayReportAttendanceCounts(counts, d.data()))
  return counts
}

// Same as getSundayAttendanceCountsByName but scoped to reports whose `date` (every
// write path sets this to the doc's own Sunday-date ID) falls within [startDateStr,
// endDateStr] inclusive — used by the D-Light Week Comer candidate filters, which need
// attendance counts within a rolling window rather than all-time.
export async function getSundayAttendanceCountsByNameInRange(startDateStr, endDateStr) {
  const counts = new Map()
  if (!db || !startDateStr || !endDateStr) return counts
  const q = query(
    collection(db, SUNDAY_REPORTS_COLLECTION),
    where('date', '>=', startDateStr),
    where('date', '<=', endDateStr)
  )
  const snap = await getDocs(q)
  snap.docs.forEach((d) => addSundayReportAttendanceCounts(counts, d.data()))
  return counts
}

// Like getSundayAttendanceCountsByNameInRange, but returns per-week detail instead of
// an aggregate count — used by the D-Light 2nd Week Return Rate KPI, which needs to know
// *which* Sundays a name attended (to check they fall inside a specific visitor's own
// return window) rather than just a total count across the whole range.
export async function getSundayAttendanceNameSetsInRange(startDateStr, endDateStr) {
  if (!db || !startDateStr || !endDateStr) return []
  const q = query(
    collection(db, SUNDAY_REPORTS_COLLECTION),
    where('date', '>=', startDateStr),
    where('date', '<=', endDateStr)
  )
  const snap = await getDocs(q)
  return snap.docs.map((d) => ({
    date: d.id,
    names: extractAttendanceNamesFromReport(d.data()),
  }))
}

export async function getRecentSundayReports(numWeeks = 8) {
  if (!db) return []
  const today = new Date()
  const lastSunday = new Date(today)
  lastSunday.setDate(today.getDate() - today.getDay())
  const dateStrings = Array.from({ length: numWeeks }, (_, i) => {
    const d = new Date(lastSunday)
    d.setDate(lastSunday.getDate() - i * 7)
    return d.toISOString().slice(0, 10)
  })
  const snaps = await Promise.all(
    dateStrings.map((dateStr) => getDoc(doc(db, SUNDAY_REPORTS_COLLECTION, dateStr)))
  )
  return snaps
    .filter((snap) => snap.exists())
    .map((snap) => {
      const data = snap.data()
      return {
        id: snap.id,
        date: snap.id,
        secondWeekAttendeesNames: Array.isArray(data.secondWeekAttendeesNames)
          ? data.secondWeekAttendeesNames.map((n) => String(n).trim()).filter(Boolean)
          : [],
        nonCell: Array.isArray(data.nonCell)
          ? data.nonCell.map((n) => String(n).trim()).filter(Boolean)
          : [],
      }
    })
}

/**
 * One sunday_reports doc → the counts Sunday Reports shows (tiles, pop-up). Every
 * count comes from its names array when there is one, falling back to the stored
 * summary for older / bulk-imported reports. Exported so the Reports pop-up's inline
 * editor recalculates with exactly the same arithmetic as the saved view.
 */
export function summarizeSundayReportDoc(id, data = {}) {
  const s   = data.summary && typeof data.summary === 'object' ? data.summary : {}
  const sca = data.sundayCellAttendance && typeof data.sundayCellAttendance === 'object' ? data.sundayCellAttendance : {}

  const othersCount         = Array.isArray(data.others)                    ? data.others.filter(Boolean).length                    : Number(s.othersCount) || 0
  const nonCellCount        = Array.isArray(data.nonCell)                   ? data.nonCell.filter(Boolean).length                   : Number(s.nonCellCount) || 0
  const secondWeekAttendees = Array.isArray(data.secondWeekAttendeesNames)  ? data.secondWeekAttendeesNames.filter(Boolean).length  : Number(s.secondWeekAttendees) || 0
  const pastoralCount       = Array.isArray(data.pastoralAttendees)         ? data.pastoralAttendees.filter(Boolean).length         : 0
  const riverKidsCount      = Array.isArray(data.riverKids)                 ? data.riverKids.filter(Boolean).length                 : Number(s.riverKids) || 0
  // Live Control now confirms New Comers into a real names array (report.newComers),
  // same as every other attendance section. Older reports saved before that fix — and
  // bulk Excel imports, which only ever wrote the summary count — still only have
  // summary.newcomers, so keep preferring whichever source is actually non-zero.
  const newcomersFromArray  = Array.isArray(data.newComers) ? data.newComers.filter(Boolean).length : 0
  const newcomers           = newcomersFromArray > 0 ? newcomersFromArray : (Number(s.newcomers) || 0)
  const sundaySchool        = Number(s.sundaySchool) || 0
  const cellAttendance      = Object.values(sca).reduce((sum, arr) => sum + (Array.isArray(arr) ? arr.filter(Boolean).length : 0), 0)
  const totalAdults         = cellAttendance + othersCount + nonCellCount + newcomers + secondWeekAttendees + pastoralCount
  const totalAttendance     = totalAdults + sundaySchool + riverKidsCount

  return {
    date: id,
    sundayCellAttendance: sca,
    othersCount,
    nonCellCount,
    newcomers,
    secondWeekAttendees,
    sundaySchool,
    pastoralCount,
    riverKidsCount,
    totalAdults,
    totalAttendance,
    programTimings: Array.isArray(data.programTimings) ? data.programTimings : [],
    // The order of service pushed to Live Control (names + optional planned time).
    programList: Array.isArray(data.programList)
      ? data.programList
        .filter((p) => p && String(p.programName || '').trim())
        .map((p, i) => ({ programName: String(p.programName).trim(), plannedTime: p.plannedTime || '', order: typeof p.order === 'number' ? p.order : i }))
        .sort((x, y) => x.order - y.order)
      : [],
    serviceNotes: typeof data.serviceNotes === 'string' ? data.serviceNotes : '',
  }
}

// numWeeks caps how many of the most recent reports to fetch — omit it (as the Sunday
// Reports history page does) to load the full archive. Weekly reports for one church
// stay a small collection for many years, so an unbounded query here is still cheap;
// capping it by default previously made anything older than ~3 months (12 reports)
// silently vanish from that page even though it was never deleted.
export async function getSundayReportSummaries(numWeeks = null) {
  if (!db) return []
  const clauses = [collection(db, SUNDAY_REPORTS_COLLECTION), orderBy('date', 'desc')]
  if (numWeeks) clauses.push(limit(numWeeks))
  const q = query(...clauses)
  const snap = await getDocs(q)
  return snap.docs.map((docSnap) => summarizeSundayReportDoc(docSnap.id, docSnap.data()))
}

/** The stored sunday_reports doc as-is (no normalising) — for the Reports pop-up's inline editor. */
export async function getSundayReportRaw(dateStr) {
  if (!db || !dateStr) return null
  const snap = await getDoc(doc(db, SUNDAY_REPORTS_COLLECTION, String(dateStr).slice(0, 10)))
  return snap.exists() ? snap.data() : null
}

/** One Sunday's summary (same shape as getSundayReportSummaries rows), read fresh. */
export async function getSundayReportSummary(dateStr) {
  const data = await getSundayReportRaw(dateStr)
  return data ? summarizeSundayReportDoc(String(dateStr).slice(0, 10), data) : null
}

const SUNDAY_REPORT_EDITABLE_LISTS = ['others', 'nonCell', 'riverKids', 'secondWeekAttendeesNames', 'newComers']

/**
 * Sunday Reports pop-up → Edit → Save Changes. Writes ONLY the attendance name
 * lists, cell attendance (+ Away marks), and service notes — never the rest of the
 * report Live Control owns (programme, timings, pastoral, team…), so it can't wipe
 * anything — then refreshes the stored summary counts to match, the same way a
 * Live Control save does. `cellNames` (cellId → name) rebuilds cellBreakdown.
 */
export async function updateSundayReportAttendance(dateStr, edits, updatedBy, cellNames = {}) {
  if (!db || !dateStr) throw new Error('Missing date')
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  const snap = await getDoc(ref)
  if (!snap.exists()) throw new Error('This report no longer exists.')
  const current = snap.data()
  const clean = (arr) => (Array.isArray(arr) ? arr.map((n) => String(n || '').trim()).filter(Boolean) : [])

  const patch = {}
  SUNDAY_REPORT_EDITABLE_LISTS.forEach((k) => { if (k in edits) patch[k] = clean(edits[k]) })
  if (edits.sundayCellAttendance) {
    patch.sundayCellAttendance = Object.fromEntries(
      Object.entries(edits.sundayCellAttendance).map(([cellId, names]) => [cellId, clean(names)])
    )
  }
  if (edits.sundayCellAway) {
    patch.sundayCellAway = Object.fromEntries(
      Object.entries(edits.sundayCellAway).map(([cellId, names]) => [cellId, clean(names)])
    )
  }
  if (typeof edits.serviceNotes === 'string') patch.serviceNotes = edits.serviceNotes.trim()

  const merged = { ...current, ...patch }
  // A report that already had New Comers names isn't a legacy count-only one: emptying
  // its list must give 0, not fall back to the old summary.newcomers number.
  if ('newComers' in patch && clean(current.newComers).length > 0) {
    merged.summary = { ...(current.summary || {}), newcomers: patch.newComers.length }
  }
  const next = summarizeSundayReportDoc(id, merged)
  const thirdWeek = clean(current.thirdWeekAttendeesNames).length
  const fourthWeek = clean(current.fourthWeekAttendeesNames).length
  const cellCounts = Object.entries(next.sundayCellAttendance || {})
  const summary = {
    ...(current.summary && typeof current.summary === 'object' ? current.summary : {}),
    cellAttendance: cellCounts.reduce((t, [, names]) => t + (Array.isArray(names) ? names.filter(Boolean).length : 0), 0),
    othersCount: next.othersCount,
    nonCellCount: next.nonCellCount,
    newcomers: next.newcomers,
    secondWeekAttendees: next.secondWeekAttendees,
    riverKids: next.riverKidsCount,
    // Same totals a Live Control save writes (it also counts 3rd/4th-week comers).
    totalAdults: next.totalAdults + thirdWeek + fourthWeek,
    totalAttendance: next.totalAttendance + thirdWeek + fourthWeek,
  }
  const cellBreakdown = Object.fromEntries(
    cellCounts
      .filter(([cellId]) => cellNames[cellId])
      .map(([cellId, names]) => [cellNames[cellId], Array.isArray(names) ? names.filter(Boolean).length : 0])
  )

  await updateDoc(ref, {
    ...patch,
    summary,
    ...(Object.keys(cellBreakdown).length ? { cellBreakdown: { ...(current.cellBreakdown || {}), ...cellBreakdown } } : {}),
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  })
  return summarizeSundayReportDoc(id, { ...current, ...patch, summary })
}

export async function setSundayReport(dateStr, payload, updatedBy) {
  if (!db || !dateStr) return null
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  const now = Timestamp.now()
  const data = normalizeReport(payload)
  const snap = await getDoc(ref)
  await setDoc(ref, {
    date: id,
    ...(snap.exists() ? {} : { createdAt: now }),
    filed: data.filed,
    sundayMinistryTeam: data.sundayMinistryTeam,
    pastoralAttendees: data.pastoralAttendees,
    pastoralLinked: data.pastoralLinked || {},
    sundayCellAttendance: data.sundayCellAttendance || {},
    sundayCellAway: data.sundayCellAway || {},
    olive: data.olive,
    jordan: data.jordan,
    bethany: data.bethany,
    edenStream: data.edenStream,
    bethel: data.bethel,
    newCell1: data.newCell1,
    children: data.children,
    newComers: data.newComers,
    others: data.others,
    othersLinked: data.othersLinked || {},
    nonCell: data.nonCell,
    secondWeekAttendeesNames: data.secondWeekAttendeesNames,
    riverKids: data.riverKids,
    programList: data.programList,
    preservice: data.preservice,
    summary: data.summary,
    cellBreakdown: payload.cellBreakdown && typeof payload.cellBreakdown === 'object' ? payload.cellBreakdown : {},
    programTimings: Array.isArray(payload.programTimings) ? payload.programTimings : [],
    updatedBy: updatedBy || 'unknown',
    updatedAt: now,
  }, { merge: true })
  return ref.id
}

export async function bulkImportSundayReports(rows, importedBy) {
  if (!db || !Array.isArray(rows) || rows.length === 0) return { imported: 0, skipped: 0 }
  const now = Timestamp.now()
  let imported = 0
  let skipped = 0
  for (const row of rows) {
    const id = String(row.date || '').slice(0, 10)
    if (!id || id.length < 10) { skipped++; continue }
    const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
    const snap = await getDoc(ref)
    if (snap.exists()) { skipped++; continue }
    await setDoc(ref, {
      date: id,
      sundayCellAttendance:    row.sundayCellAttendance    || {},
      others:                  row.others                  || [],
      newComers:               row.newcomers               || [],
      secondWeekAttendeesNames: row.secondWeekAttendees    || [],
      summary: { sundaySchool: Number(row.sundaySchool) || 0 },
      programTimings: Array.isArray(row.programTimings) ? row.programTimings : [],
      importedBy: importedBy || 'import',
      importedAt: now,
      createdAt: now,
      updatedBy: importedBy || 'import',
      updatedAt: now,
    })
    imported++
  }
  return { imported, skipped }
}

// ─────────────────────────────────────────────────────────────────────────────
// SHEPHERD VIEW — Back to Bible (extend with 5 pastoral fields)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Update the 5 Shepherd content fields on an existing cell_back_to_bible doc.
 * Only Cell Directors should call this.
 */
export async function setCellBackToBibleShepherdFields(docId, fields) {
  if (!db || !docId) return
  const ref = doc(db, 'cell_back_to_bible', docId)
  await updateDoc(ref, {
    worship_song:   fields.worship_song   ?? '',
    ice_breaker:    fields.ice_breaker    ?? '',
    bible_content:  fields.bible_content  ?? '',
    bible_quiz:     fields.bible_quiz     ?? '',
    prayer_points:  fields.prayer_points  ?? '',
    updatedAt: Timestamp.now(),
  })
}

// ─────────────────────────────────────────────────────────────────────────────
// SHEPHERD VIEW — Transfer a member between cell groups
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Move a member doc from one cell group to another.
 * The caller (Cell Leader) must own fromCellId; enforced also in Firestore rules.
 */
export async function transferCellMember(fromCellId, memberId, toCellId) {
  if (!db || !fromCellId || !memberId || !toCellId) return
  const fromRef = doc(db, CELL_GROUPS_COLLECTION, fromCellId, 'members', memberId)
  const snap = await getDoc(fromRef)
  if (!snap.exists()) throw new Error('Member not found')
  const memberData = snap.data()
  await assertNotLastCellLeaderRow(fromCellId, { id: memberId, ...memberData })
  if (memberData.status !== 'inactive') {
    const elsewhere = await findMemberInOtherCell(toCellId, memberData, [fromCellId])
    if (elsewhere) throw new CellMemberConflictError(elsewhere.cellName, elsewhere.cellId)
  }

  const toRef = doc(db, CELL_GROUPS_COLLECTION, toCellId, 'members', memberId)
  const batch = writeBatch(db)
  batch.set(toRef, { ...memberData, transferredAt: Timestamp.now(), previousCellId: fromCellId })
  batch.delete(fromRef)
  await batch.commit()

  // Update member counts on both cells
  const [fromSnap, toSnap] = await Promise.all([
    getDocs(collection(db, CELL_GROUPS_COLLECTION, fromCellId, 'members')),
    getDocs(collection(db, CELL_GROUPS_COLLECTION, toCellId, 'members')),
  ])
  await Promise.all([
    updateDoc(doc(db, CELL_GROUPS_COLLECTION, fromCellId), { memberCount: fromSnap.size }),
    updateDoc(doc(db, CELL_GROUPS_COLLECTION, toCellId),   { memberCount: toSnap.size }),
  ])
}

// ─────────────────────────────────────────────────────────────────────────────
// SHEPHERD VIEW — Recent cell reports for attendance heatmap
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Get the last `count` cell reports for a given cellId, each with their attendee names.
 * Returns: [{ reportId, reportDate, attendeeNames: Set<string> }, ...]  (newest first)
 */
export async function getRecentCellReportsForHeatmap(cellId, count = 2, altCellId) {
  if (!db || !cellId) return []
  async function fetchDocs(cid) {
    const snap = await getDocs(query(
      collection(db, CELL_REPORTS_COLLECTION),
      where('cellId', '==', cid),
      orderBy('reportDate', 'desc'),
      limit(count)
    ))
    return snap.docs
  }
  let docs = await fetchDocs(cellId)
  if (docs.length < count && altCellId && altCellId !== cellId) {
    const fallbackDocs = await fetchDocs(altCellId)
    const seen = new Set(docs.map((d) => d.id))
    const merged = [...docs, ...fallbackDocs.filter((d) => !seen.has(d.id))]
    merged.sort((a, b) => (b.data().reportDate || '').localeCompare(a.data().reportDate || ''))
    docs = merged.slice(0, count)
  }
  if (docs.length === 0) return []
  return Promise.all(
    docs.map(async (d) => {
      const attendeeSnap = await getDocs(
        collection(db, CELL_REPORTS_COLLECTION, d.id, 'attendees')
      )
      const attendeeNames = new Set(
        attendeeSnap.docs.map((a) => String(a.data().name || '').trim().toLowerCase())
      )
      // Members marked Away for this meeting (travel/vacation) — see utils/awayStatus.js
      const awayNames = new Set(
        (Array.isArray(d.data().awayNames) ? d.data().awayNames : []).map((n) => String(n || '').trim().toLowerCase()).filter(Boolean)
      )
      return { reportId: d.id, reportDate: d.data().reportDate || '', attendeeNames, awayNames }
    })
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// SUNDAY PLAN — Publish / Unpublish workflow
// ─────────────────────────────────────────────────────────────────────────────

export async function publishSundayPlan(dateStr, publishedBy) {
  if (!db || !dateStr) return
  const id = String(dateStr).slice(0, 10)
  await setDoc(doc(db, 'sunday_plans', id), {
    status: 'published',
    publishedBy: publishedBy || 'unknown',
    publishedAt: Timestamp.now(),
  }, { merge: true })
}

export async function unpublishSundayPlan(dateStr, updatedBy) {
  if (!db || !dateStr) return
  const id = String(dateStr).slice(0, 10)
  await setDoc(doc(db, 'sunday_plans', id), {
    status: 'draft',
    unpublishedBy: updatedBy || 'unknown',
    unpublishedAt: Timestamp.now(),
  }, { merge: true })
}

// ─────────────────────────────────────────────────────────────────────────────
// SUNDAY SERVICE ATTENDANCE — per-cell bubble grid (new collection)
// ─────────────────────────────────────────────────────────────────────────────

const SUNDAY_SVC_ATTENDANCE = 'sunday_service_attendance'

/** Get the most recent Sunday service attendance for a specific cell (JS-sorted, no composite index needed). */
export async function getLatestSundayAttendanceForCell(cellId) {
  if (!db || !cellId) return { presentIds: [], date: null }
  const q = query(collection(db, SUNDAY_SVC_ATTENDANCE), where('cellId', '==', cellId))
  const snap = await getDocs(q)
  if (snap.empty) return { presentIds: [], date: null }
  const sorted = snap.docs
    .map((d) => d.data())
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
  return { presentIds: sorted[0].presentIds || [], date: sorted[0].date || null }
}

/** Get last N Sunday attendance records for a cell, newest first. */
export async function getRecentSundayAttendanceForCell(cellId, count = 5) {
  if (!db || !cellId) return []
  const q = query(collection(db, SUNDAY_SVC_ATTENDANCE), where('cellId', '==', cellId))
  const snap = await getDocs(q)
  if (snap.empty) return []
  return snap.docs
    .map(d => d.data())
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, count)
    .map(d => ({ date: d.date || null, presentIds: d.presentIds || [] }))
}

/**
 * Get last N Sundays where attendance was recorded for a cell, from sunday_reports.
 * Returns [{date, presentNames: string[]}] newest first.
 * Uses name-based matching (same source as Reports History).
 */
export async function getRecentSundayAttendanceNamesByCell(cellId, count = 5) {
  if (!db || !cellId) return []
  const q = query(collection(db, SUNDAY_REPORTS_COLLECTION), orderBy('date', 'desc'), limit(count * 4))
  const snap = await getDocs(q)
  if (snap.empty) return []
  const results = []
  for (const d of snap.docs) {
    const sca = d.data().sundayCellAttendance
    if (!sca || typeof sca !== 'object') continue
    const names = sca[cellId]
    if (!Array.isArray(names)) continue
    results.push({
      date: d.id,
      presentNames: names.map(n => String(n).trim().toLowerCase()).filter(Boolean),
    })
    if (results.length >= count) break
  }
  return results
}

/**
 * Distinct names recorded specifically in the Non Cell attendance section across
 * the last `count` Sunday reports strictly before `beforeDate` — deliberately
 * scoped to just `nonCell` (not Others, not any other section) so the Non Cell
 * "recently seen, not yet in a cell" suggestion pool only draws from people who
 * were themselves marked Non Cell before, not from every attendance category.
 */
export async function getRecentNonCellAttendeeNames(beforeDate, count = 4) {
  if (!db || !beforeDate) return []
  const q = query(collection(db, SUNDAY_REPORTS_COLLECTION), orderBy('date', 'desc'), limit(count * 6))
  const snap = await getDocs(q)
  if (snap.empty) return []
  const seen = new Set()
  let weeksCounted = 0
  for (const d of snap.docs) {
    const data = d.data()
    const date = data.date || d.id
    if (!date || date >= beforeDate) continue
    for (const n of (Array.isArray(data.nonCell) ? data.nonCell : [])) {
      const t = String(n || '').trim()
      if (t) seen.add(t)
    }
    weeksCounted += 1
    if (weeksCounted >= count) break
  }
  return [...seen]
}

export async function getSundayServiceAttendance(dateStr, cellId) {
  if (!db || !dateStr || !cellId) return { presentIds: [] }
  const id = `${String(dateStr).slice(0, 10)}_${cellId}`
  const snap = await getDoc(doc(db, SUNDAY_SVC_ATTENDANCE, id))
  if (!snap.exists()) return { presentIds: [] }
  return { presentIds: snap.data().presentIds || [] }
}

export async function setSundayServiceAttendance(dateStr, cellId, presentIds, updatedBy) {
  if (!db || !dateStr || !cellId) return
  const id = `${String(dateStr).slice(0, 10)}_${cellId}`
  await setDoc(doc(db, SUNDAY_SVC_ATTENDANCE, id), {
    date: String(dateStr).slice(0, 10),
    cellId,
    presentIds: Array.isArray(presentIds) ? presentIds : [],
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

// Per-person Sunday attendance — for people linked from Live Control attendance
// (e.g. "Others") to a People Directory record or a D-Light visitor record, so
// their own profile shows the Sundays they were marked present, independent of
// whether they belong to a cell.
const PERSON_SUNDAY_ATTENDANCE_COLLECTION = 'person_sunday_attendance'

export async function recordPersonSundayAttendance({ date, personId, visitorId, name, recordedBy }) {
  if (!db || !date || (!personId && !visitorId)) return
  const id = `${String(date).slice(0, 10)}_${personId || visitorId}`
  await setDoc(doc(db, PERSON_SUNDAY_ATTENDANCE_COLLECTION, id), {
    date: String(date).slice(0, 10),
    personId: personId || null,
    visitorId: visitorId || null,
    name: name || '',
    recordedBy: recordedBy || 'unknown',
    recordedAt: Timestamp.now(),
  }, { merge: true })
}

export async function getAllPersonSundayAttendance() {
  if (!db) return []
  const snap = await getDocs(collection(db, PERSON_SUNDAY_ATTENDANCE_COLLECTION))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

/** Sync cell-level name list into sunday_reports.sundayCellAttendance so Reports History reflects it. */
export async function syncCellAttendanceToReport(dateStr, cellId, presentNames) {
  if (!db || !dateStr || !cellId) return
  const id = String(dateStr).slice(0, 10)
  const ref = doc(db, SUNDAY_REPORTS_COLLECTION, id)
  const names = Array.isArray(presentNames) ? presentNames.filter(Boolean) : []
  try {
    await updateDoc(ref, {
      [`sundayCellAttendance.${cellId}`]: names,
      updatedAt: Timestamp.now(),
    })
  } catch {
    await setDoc(ref, {
      date: id,
      sundayCellAttendance: { [cellId]: names },
      updatedAt: Timestamp.now(),
    }, { merge: true })
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SUNDAY CHECKLISTS — defaults + weekly instances
// ─────────────────────────────────────────────────────────────────────────────

const SUNDAY_CHECKLIST_DEFAULTS = 'sunday_checklist_defaults'
const SUNDAY_CHECKLIST_WEEKLY   = 'sunday_checklist_weekly'

export async function getSundayChecklistDefaults() {
  if (!db) return {}
  const snap = await getDocs(collection(db, SUNDAY_CHECKLIST_DEFAULTS))
  const result = {}
  snap.docs.forEach((d) => { result[d.id] = d.data().items || [] })
  return result
}

export async function setSundayChecklistDefault(dept, items, updatedBy) {
  if (!db || !dept) return
  await setDoc(doc(db, SUNDAY_CHECKLIST_DEFAULTS, dept), {
    items: Array.isArray(items) ? items : [],
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  })
}

/** Get weekly checklist completions for a given Sunday date. */
export async function getSundayWeeklyChecklists(dateStr) {
  if (!db || !dateStr) return {}
  const d = String(dateStr).slice(0, 10)
  const q = query(collection(db, SUNDAY_CHECKLIST_WEEKLY), where('date', '==', d))
  const snap = await getDocs(q)
  const result = {}
  snap.docs.forEach((doc) => { result[doc.data().dept] = doc.data() })
  return result
}

/** Toggle a single checklist item for a dept on a given Sunday date. */
export async function setSundayWeeklyChecklistItem(dateStr, dept, items, updatedBy) {
  if (!db || !dateStr || !dept) return
  const d = String(dateStr).slice(0, 10)
  const id = `${d}_${dept}`
  await setDoc(doc(db, SUNDAY_CHECKLIST_WEEKLY, id), {
    date: d,
    dept,
    items: Array.isArray(items) ? items : [],
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

// ─── Mid-week Ministry ────────────────────────────────────────────────────────

/** Get saved prayer points for a cell meeting on a given date. */
export async function getMidweekPrayerPoints(cellId, dateStr) {
  if (!db || !cellId || !dateStr) return []
  const d = String(dateStr).slice(0, 10)
  const id = `${cellId}_${d}`
  const snap = await getDoc(doc(db, 'cell_midweek_prayer', id))
  return snap.exists() ? (snap.data().points || []) : []
}

/** Overwrite all prayer points for a cell meeting on a given date. */
export async function saveMidweekPrayerPoints(cellId, dateStr, points, updatedBy) {
  if (!db || !cellId || !dateStr) return
  const d = String(dateStr).slice(0, 10)
  const id = `${cellId}_${d}`
  await setDoc(doc(db, 'cell_midweek_prayer', id), {
    cellId,
    date: d,
    points: Array.isArray(points) ? points : [],
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

/** Real-time subscription to prayer points for a cell meeting on a given date —
 *  used so a Director's read-only mirror of the Live Control tab updates as the
 *  Leader (or another viewer with Live Control on) adds/removes points. */
export function subscribeMidweekPrayerPoints(cellId, dateStr, callback) {
  if (!db || !cellId || !dateStr) return () => {}
  const d = String(dateStr).slice(0, 10)
  const id = `${cellId}_${d}`
  return onSnapshot(doc(db, 'cell_midweek_prayer', id), (snap) => {
    callback(snap.exists() ? (snap.data().points || []) : [])
  })
}

/** Get saved midweek settings (segment order) for a cell group. */
export async function getMidweekSettings(cellId) {
  if (!db || !cellId) return null
  const snap = await getDoc(doc(db, 'cell_midweek_settings', cellId))
  return snap.exists() ? snap.data() : null
}

/** Save midweek settings (segment order + program schedule) for a cell group. */
export async function setMidweekSettings(cellId, segmentOrder, updatedBy, extra = {}) {
  if (!db || !cellId) return
  await setDoc(doc(db, 'cell_midweek_settings', cellId), {
    segmentOrder: Array.isArray(segmentOrder) ? segmentOrder : ['Worship', 'Ice Breaker', 'Back to Bible', 'Prayer'],
    programStartTime: extra.programStartTime || '',
    segmentDetails: Array.isArray(extra.segmentDetails) ? extra.segmentDetails : [],
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

/** Initialise weekly checklist docs from defaults if they don't exist yet. */
export async function initWeeklyChecklistsFromDefaults(dateStr, defaults, updatedBy) {
  if (!db || !dateStr || !defaults) return
  const d = String(dateStr).slice(0, 10)
  const batch = writeBatch(db)
  for (const [dept, defaultItems] of Object.entries(defaults)) {
    const id = `${d}_${dept}`
    const ref = doc(db, SUNDAY_CHECKLIST_WEEKLY, id)
    const snap = await getDoc(ref)
    if (!snap.exists()) {
      batch.set(ref, {
        date: d,
        dept,
        items: defaultItems.map((label) => ({ label, done: false })),
        updatedBy: updatedBy || 'system',
        updatedAt: Timestamp.now(),
      })
    }
  }
  await batch.commit()
}

// ── Midweek Session Data (timings, shepherd notes, summary) ──────────────────
const MIDWEEK_SESSIONS = 'cell_midweek_sessions'

/**
 * Get a saved midweek session doc for a given cell + date.
 * Returns { segmentTimings: [{name, durationMinutes}], shepherdNotes, updatedAt } or null.
 */
export async function getMidweekSessionData(cellId, dateStr) {
  if (!db || !cellId || !dateStr) return null
  const d = String(dateStr).slice(0, 10)
  const id = `${cellId}_${d}`
  const snap = await getDoc(doc(db, MIDWEEK_SESSIONS, id))
  return snap.exists() ? snap.data() : null
}

/**
 * Save shepherd notes for a midweek session.
 */
export async function saveMidweekShepherdNotes(cellId, dateStr, notes, updatedBy) {
  if (!db || !cellId || !dateStr) return
  const d = String(dateStr).slice(0, 10)
  const id = `${cellId}_${d}`
  await setDoc(doc(db, MIDWEEK_SESSIONS, id), {
    cellId,
    date: d,
    shepherdNotes: notes || '',
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

/**
 * Real-time subscription to a midweek session's in-progress `live` state — used by
 * the Live Control tab's Director View-Only mirror (and to hydrate a Director taking
 * over Live Control mid-meeting). Calls back with the `live` map or null if no live
 * session has been pushed yet for this cell + date.
 */
export function subscribeMidweekLiveSession(cellId, dateStr, callback) {
  if (!db || !cellId || !dateStr) return () => {}
  const d = String(dateStr).slice(0, 10)
  const id = `${cellId}_${d}`
  return onSnapshot(doc(db, MIDWEEK_SESSIONS, id), (snap) => {
    callback(snap.exists() ? (snap.data().live || null) : null)
  })
}

/**
 * Push the current in-progress live state (segment/attendance/visitors/etc.) for a
 * midweek session, overwriting the whole `live` map. Called by whoever currently has
 * write access — the Leader always, or a Director with Live Control enabled.
 */
export async function pushMidweekLiveState(cellId, dateStr, liveState, updatedBy) {
  if (!db || !cellId || !dateStr) return
  const d = String(dateStr).slice(0, 10)
  const id = `${cellId}_${d}`
  await setDoc(doc(db, MIDWEEK_SESSIONS, id), {
    cellId,
    date: d,
    live: {
      ...liveState,
      updatedBy: updatedBy || 'unknown',
      updatedAt: Timestamp.now(),
    },
  }, { merge: true })
}

/**
 * Save the full session summary (segment timings + attendee IDs) when meeting ends.
 */
export async function saveMidweekSessionSummary(cellId, dateStr, { segmentTimings, presentIds, attendanceDetails, updatedBy }) {
  if (!db || !cellId || !dateStr) return
  const d = String(dateStr).slice(0, 10)
  const id = `${cellId}_${d}`
  await setDoc(doc(db, MIDWEEK_SESSIONS, id), {
    cellId,
    date: d,
    segmentTimings: Array.isArray(segmentTimings) ? segmentTimings : [],
    presentIds: Array.isArray(presentIds) ? presentIds : [],
    attendanceDetails: attendanceDetails && typeof attendanceDetails === 'object' ? attendanceDetails : {},
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

/**
 * Sync Live Meeting attendance into cell_reports so it shows on the Cell summary
 * and reports history straight away. Runs while the meeting is in progress (each
 * change, debounced) and once more when it ends — so a meeting that's never
 * formally ended, or a phone that closes the app early, still lands in reports.
 * Creates a minimal cell_reports doc if none exists for the given cell + date.
 * Adds present members to the attendees subcollection (skipping any already recorded).
 * `visitors`/`children` are name-only lists ({name} or {id, name}); `children` here is
 * distinct from department_children — it's the session's roster of River Kids children
 * confirmed as attending alongside their parent, written to cell_reports.childrenList.
 * Attendees this sync wrote (source: 'live') who are no longer present are removed,
 * so un-ticking someone mid-meeting doesn't leave them counted; attendees added any
 * other way (Cell Report page, edits) are never touched.
 * final: false for the in-progress saves — attendance is stored but the report is
 * only stamped submitted (submittedAt) when the meeting is ended.
 */
export async function syncMidweekAttendanceToCellReport(cellId, cellName, dateStr, presentMembers, updatedBy, visitors = [], children = [], awayNames = [], { final = true } = {}) {
  if (!db || !cellId || !dateStr || !Array.isArray(presentMembers)) return
  const d = String(dateStr).slice(0, 10)
  const visitorNames = Array.isArray(visitors) ? visitors.map((v) => v.name).filter(Boolean) : []
  const childNames = Array.isArray(children) ? children.map((c) => c.name).filter(Boolean) : []

  // Find or create the cell_reports doc for this cell + date
  const q = query(
    collection(db, CELL_REPORTS_COLLECTION),
    where('cellId', '==', cellId),
    where('reportDate', '==', d),
    limit(1)
  )
  const snap = await getDocs(q)

  // Don't create a new doc if the meeting ended with no attendance recorded.
  // If an existing doc is already there, proceed normally (preserve its data).
  if (snap.empty && presentMembers.length === 0 && awayNames.length === 0) return

  let reportId
  if (!snap.empty) {
    reportId = snap.docs[0].id
  } else {
    const ref = await addDoc(collection(db, CELL_REPORTS_COLLECTION), {
      cellId,
      cellName: cellName || '',
      meetingDay: '',
      membersAttended: 0,
      visitors: 0,
      children: 0,
      visitorsList: [],
      childrenList: [],
      reportDate: d,
      createdBy: updatedBy || 'unknown',
      createdAt: Timestamp.now(),
    })
    reportId = ref.id
  }

  // Load existing attendees to avoid duplicates
  const attendeesRef = collection(db, CELL_REPORTS_COLLECTION, reportId, 'attendees')
  const existingSnap = await getDocs(attendeesRef)
  const existingMemberIds = new Set(existingSnap.docs.map((d) => d.data().memberId).filter(Boolean))
  const presentIdSet = new Set(presentMembers.map((m) => m.id).filter(Boolean))

  const isUnticked = (a) => a.data().source === 'live' && a.data().memberId && !presentIdSet.has(a.data().memberId)

  // Live-synced attendees who were un-ticked. Separate batch: if it's refused
  // (older rules let only directors delete) the additions below still go through,
  // and the count skips these rows either way.
  const stale = existingSnap.docs.filter(isUnticked)
  if (stale.length) {
    const del = writeBatch(db)
    stale.forEach((a) => del.delete(a.ref))
    await del.commit().catch((err) => console.warn('syncMidweekAttendanceToCellReport: could not remove un-ticked attendees', err?.code || err))
  }

  // Batch-write new attendees
  const batch = writeBatch(db)
  for (const member of presentMembers) {
    if (member.id && !existingMemberIds.has(member.id)) {
      batch.set(doc(attendeesRef), {
        memberId: member.id,
        name: member.name || '',
        birthday: member.birthday || '',
        anniversary: member.anniversary || '',
        phone: member.phone || '',
        locality: member.locality || '',
        source: 'live',
      })
    }
  }
  await batch.commit()

  // Update membersAttended count from the final subcollection (minus un-ticked rows)
  const finalSnap = await getDocs(attendeesRef)
  await updateDoc(doc(db, CELL_REPORTS_COLLECTION, reportId), {
    membersAttended: finalSnap.docs.filter((a) => !isUnticked(a)).length,
    visitors: visitorNames.length,
    visitorsList: visitorNames,
    children: childNames.length,
    childrenList: childNames,
    awayNames: Array.isArray(awayNames) ? awayNames.filter(Boolean) : [],
    // Ending the live meeting is a formal submission.
    ...(final ? { submittedAt: serverTimestamp() } : {}),
  })
}

/**
 * cell_report_history doc ids that could hold the archive for a cell's meeting on
 * dateStr: `${weekStart}_${cellId}`. The cell week is Sunday → Saturday, but
 * archives written before that change are keyed by the Monday of a Mon–Sun week,
 * so both candidates are returned (Sunday key first).
 */
function cellHistoryIdsFor(cellId, dateStr) {
  const [y, m, day] = String(dateStr).slice(0, 10).split('-').map(Number)
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const sun = new Date(y, m - 1, day)
  sun.setDate(sun.getDate() - sun.getDay())
  const mon = new Date(y, m - 1, day)
  mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7))
  return [...new Set([`${iso(sun)}_${cellId}`, `${iso(mon)}_${cellId}`])]
}

/**
 * Full update of a cell meeting report.
 * Reconciles cell_reports, its attendees subcollection, cell_midweek_sessions,
 * and patches cell_report_history if an archived doc exists.
 *
 * @param {object} row - history/live row with { cellId, cellName, meetingDateISO }
 * @param {object} payload
 * @param {Array<{id?:string, memberId?:string, name:string}>} payload.attendees - full desired list
 * @param {Array<{name:string, durationMinutes:number}>} payload.segmentTimings
 * @param {string} payload.shepherdNotes
 * @param {number} payload.visitors
 * @param {number} payload.children
 * @param {string} [payload.startTime] - "HH:mm" (24-hour), meeting start time
 * @param {string} [payload.endTime] - "HH:mm" (24-hour), start + total segment duration
 * @param {string} [payload.updatedBy]
 * @returns {Promise<{membersAttended:number, visitors:number, children:number, meetingDurationMinutes:number, programList:Array, startTime:string, endTime:string}>}
 */
export async function updateCellReportFull(row, { attendees, segmentTimings, shepherdNotes, visitors, children, startTime, endTime, updatedBy }) {
  if (!db || !row?.cellId || !row?.meetingDateISO) throw new Error('updateCellReportFull: missing row fields')
  const d = String(row.meetingDateISO).slice(0, 10)

  // 1. Find or create cell_reports doc
  let report = await getCellReportByCellAndDate(row.cellId, d)
  if (!report) {
    const ref = await addDoc(collection(db, CELL_REPORTS_COLLECTION), {
      cellId: row.cellId,
      cellName: row.cellName || '',
      meetingDay: row.meetingDay || '',
      membersAttended: 0,
      visitors: Number(visitors) || 0,
      children: Number(children) || 0,
      visitorsList: [],
      childrenList: [],
      reportDate: d,
      createdBy: updatedBy || 'unknown',
      createdAt: Timestamp.now(),
    })
    report = { id: ref.id, cellId: row.cellId, cellName: row.cellName || '' }
  }
  const reportId = report.id

  // 2. Update counts + meeting timing on cell_reports doc (saving the full report
  //    is a formal submission)
  await updateDoc(doc(db, CELL_REPORTS_COLLECTION, reportId), {
    membersAttended: attendees.length,
    visitors: Number(visitors) || 0,
    children: Number(children) || 0,
    startTime: startTime || '',
    endTime: endTime || '',
    submittedAt: serverTimestamp(),
  })

  // 3. Reconcile attendees subcollection
  const attendeesRef = collection(db, CELL_REPORTS_COLLECTION, reportId, 'attendees')
  const existingSnap = await getDocs(attendeesRef)
  const existingDocs = existingSnap.docs.map((sd) => ({ docId: sd.id, ...sd.data() }))

  // Build desired set by name (case-insensitive) for matching
  const desiredNames = new Set(attendees.map((a) => String(a.name || '').trim().toLowerCase()).filter(Boolean))

  // Delete removed docs
  const batch = writeBatch(db)
  for (const ex of existingDocs) {
    const exName = String(ex.name || '').trim().toLowerCase()
    if (!desiredNames.has(exName)) {
      batch.delete(doc(attendeesRef, ex.docId))
    }
  }
  await batch.commit()

  // Add new docs not already present by name
  const existingNames = new Set(existingDocs.map((e) => String(e.name || '').trim().toLowerCase()))
  const addBatch = writeBatch(db)
  for (const a of attendees) {
    const normName = String(a.name || '').trim().toLowerCase()
    if (!normName) continue   // skip blank-name entries
    if (existingNames.has(normName)) continue
    addBatch.set(doc(attendeesRef), {
      memberId: a.memberId || null,
      name: String(a.name || '').trim(),
      birthday: a.birthday || '',
      anniversary: a.anniversary || '',
      phone: a.phone || '',
      locality: a.locality || '',
      isVisitor: !!a.isVisitor,
    })
  }
  await addBatch.commit()

  // 4. Upsert cell_midweek_sessions
  const sessionId = `${row.cellId}_${d}`
  await setDoc(doc(db, MIDWEEK_SESSIONS, sessionId), {
    cellId: row.cellId,
    date: d,
    segmentTimings: Array.isArray(segmentTimings) ? segmentTimings : [],
    shepherdNotes: shepherdNotes || '',
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })

  // 5. Patch cell_report_history if an archived doc exists
  const meetingDurationMinutes = (segmentTimings || []).reduce((s, t) => s + (Number(t.durationMinutes) || 0), 0)
  try {
    for (const historyId of cellHistoryIdsFor(row.cellId, d)) {
      const historyRef = doc(db, CELL_REPORT_HISTORY_COLLECTION, historyId)
      const historySnap = await getDoc(historyRef)
      if (historySnap.exists()) {
        await updateDoc(historyRef, {
          membersAttended: attendees.length,
          totalAttendance: attendees.length + (Number(visitors) || 0) + (Number(children) || 0),
          visitors: Number(visitors) || 0,
          children: Number(children) || 0,
          meetingDurationMinutes,
          programList: (segmentTimings || []).map((t) => ({ programName: t.name, durationMinutes: t.durationMinutes })),
        })
      }
    }
  } catch (err) {
    console.warn('updateCellReportFull: could not patch cell_report_history', err)
  }

  return {
    membersAttended: attendees.length,
    visitors: Number(visitors) || 0,
    children: Number(children) || 0,
    meetingDurationMinutes,
    programList: (segmentTimings || []).map((t) => ({ programName: t.name, durationMinutes: t.durationMinutes })),
    startTime: startTime || '',
    endTime: endTime || '',
  }
}

/**
 * Delete all Firestore data for a cell meeting report:
 * cell_report_history (if archived), cell_reports attendees, cell_reports doc,
 * and cell_midweek_sessions doc.
 *
 * @param {object} row - { cellId, meetingDateISO }
 */
export async function deleteCellReportFull(row) {
  if (!db || !row?.cellId || !row?.meetingDateISO) throw new Error('deleteCellReportFull: missing row fields')
  const d = String(row.meetingDateISO).slice(0, 10)

  // 1. Delete cell_report_history if archived
  for (const historyId of cellHistoryIdsFor(row.cellId, d)) {
    try {
      await deleteDoc(doc(db, CELL_REPORT_HISTORY_COLLECTION, historyId))
    } catch {
      // may not exist — ignore
    }
  }

  // 2. Find and delete cell_reports + attendees subcollection
  const q = query(
    collection(db, CELL_REPORTS_COLLECTION),
    where('cellId', '==', row.cellId),
    where('reportDate', '==', d)
  )
  const snap = await getDocs(q)
  for (const reportDoc of snap.docs) {
    const attendeesRef = collection(db, CELL_REPORTS_COLLECTION, reportDoc.id, 'attendees')
    const attendeesSnap = await getDocs(attendeesRef)
    const batch = writeBatch(db)
    attendeesSnap.docs.forEach((ad) => batch.delete(ad.ref))
    batch.delete(reportDoc.ref)
    await batch.commit()
  }

  // 3. Delete cell_midweek_sessions doc
  try {
    await deleteDoc(doc(db, MIDWEEK_SESSIONS, `${row.cellId}_${d}`))
  } catch {
    // may not exist — ignore
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SP OFFICE — Daily Schedule (one doc per agenda item, filtered by `date`)
// ─────────────────────────────────────────────────────────────────────────────

const SP_OFFICE_SCHEDULE = 'sp_office_schedule'

export function subscribeToSpOfficeSchedule(dateStr, onChange, onError) {
  if (!db || !dateStr) { onError?.(); return () => {} }
  return onSnapshot(
    query(collection(db, SP_OFFICE_SCHEDULE), where('date', '==', dateStr)),
    (snap) => onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (err) => { console.error('subscribeToSpOfficeSchedule:', err); onError?.(err) }
  )
}

export async function addSpOfficeScheduleItem(data, createdBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, SP_OFFICE_SCHEDULE), {
    ...data,
    done: false,
    createdBy: createdBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export async function updateSpOfficeScheduleItem(id, data, updatedBy) {
  if (!db || !id) return
  await updateDoc(doc(db, SP_OFFICE_SCHEDULE, id), {
    ...data,
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  })
}

export async function deleteSpOfficeScheduleItem(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, SP_OFFICE_SCHEDULE, id))
}

// Regular programs offered in the Daily Schedule combobox. `list` is the full,
// user-managed list; until it's first saved the client falls back to its built-in
// defaults (plus any legacy `names` remembered before the list was manageable).
const SP_OFFICE_PROGRAMS_DOC = ['sp_office_settings', 'programs']

export function subscribeToSpOfficePrograms(onChange, onError) {
  if (!db) { onError?.(); return () => {} }
  return onSnapshot(
    doc(db, ...SP_OFFICE_PROGRAMS_DOC),
    (snap) => onChange(snap.exists() ? snap.data() : {}),
    (err) => { console.error('subscribeToSpOfficePrograms:', err); onError?.(err) }
  )
}

export async function setSpOfficeProgramList(list, updatedBy) {
  if (!db) throw new Error('Firestore is not initialised')
  // Plain trimmed strings only — Firestore rejects `undefined` inside arrays.
  const clean = (Array.isArray(list) ? list : [])
    .map((n) => (typeof n === 'string' ? n.trim() : ''))
    .filter(Boolean)
  await setDoc(doc(db, ...SP_OFFICE_PROGRAMS_DOC), {
    list: clean,
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

// ─────────────────────────────────────────────────────────────────────────────
// SEC-CORE — Director Board & Sunday Leader
// ─────────────────────────────────────────────────────────────────────────────

const SEC_CORE_COLLECTION = 'sec_core'
const SEC_CORE_SUNDAY_LEADER = 'sec_core_sunday_leader'

export async function getSecCoreDirectorBoard() {
  if (!db) return {}
  const snap = await getDoc(doc(db, SEC_CORE_COLLECTION, 'director_board'))
  return snap.exists() ? snap.data() : {}
}

export function subscribeToDirectorBoard(onChange, onError) {
  if (!db) { onError?.(); return () => {} }
  return onSnapshot(
    doc(db, SEC_CORE_COLLECTION, 'director_board'),
    (snap) => onChange(snap.exists() ? snap.data() : {}),
    (err) => { console.error('subscribeToDirectorBoard:', err); onError?.() }
  )
}

export async function setSecCoreDirectorBoard(data, updatedBy) {
  if (!db) return
  await setDoc(doc(db, SEC_CORE_COLLECTION, 'director_board'), {
    ...data,
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

export async function getSecCoreSundayLeaderEntries(count = 12) {
  if (!db) return []
  const q = query(collection(db, SEC_CORE_SUNDAY_LEADER), orderBy('date', 'desc'), limit(count))
  const snap = await getDocs(q)
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

export async function getSecCoreSundayLeaderEntry(dateStr) {
  if (!db || !dateStr) return null
  const snap = await getDoc(doc(db, SEC_CORE_SUNDAY_LEADER, dateStr))
  return snap.exists() ? snap.data() : null
}

export async function setSecCoreSundayLeaderEntry(dateStr, data, updatedBy) {
  if (!db || !dateStr) return
  await setDoc(doc(db, SEC_CORE_SUNDAY_LEADER, dateStr), {
    date: dateStr,
    ...data,
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

export async function deleteSecCoreSundayLeaderEntry(dateStr) {
  if (!db || !dateStr) return
  await deleteDoc(doc(db, SEC_CORE_SUNDAY_LEADER, dateStr))
}

export async function getSecCoreSundayLeaderPool() {
  if (!db) return {}
  const snap = await getDoc(doc(db, SEC_CORE_COLLECTION, 'sunday_leader_pool'))
  return snap.exists() ? snap.data() : {}
}

export function subscribeToSundayLeaderPool(onChange, onError) {
  if (!db) { onError?.(); return () => {} }
  return onSnapshot(
    doc(db, SEC_CORE_COLLECTION, 'sunday_leader_pool'),
    (snap) => onChange(snap.exists() ? snap.data() : {}),
    (err) => { console.error('subscribeToSundayLeaderPool:', err); onError?.() }
  )
}

export async function setSecCoreSundayLeaderPool(data, updatedBy) {
  if (!db) return
  await setDoc(doc(db, SEC_CORE_COLLECTION, 'sunday_leader_pool'), {
    ...data,
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

// Batch-writes every Sunday's leader/co-leader/notes for a month in one commit —
// backs the "Save Month Schedule" button (replaces per-row saves).
export async function setSecCoreSundayLeaderMonth(entries, updatedBy) {
  if (!db || !entries?.length) return
  const batch = writeBatch(db)
  entries.forEach(({ date, leader, coLeader, notes, psalm, announcements }) => {
    batch.set(doc(db, SEC_CORE_SUNDAY_LEADER, date), {
      date,
      leader: leader || '',
      coLeader: coLeader || '',
      notes: notes || '',
      psalm: psalm || '',
      announcements: announcements || '',
      updatedBy: updatedBy || 'unknown',
      updatedAt: Timestamp.now(),
    }, { merge: true })
  })
  await batch.commit()
}

// Unbounded — every sec_core_sunday_leader doc on record, chronological, for the
// Export Schedule JPEG (deliberately not capped like getSecCoreSundayLeaderEntries,
// since the export should include however many Sundays are actually assigned).
export async function getAllSecCoreSundayLeaderEntries() {
  if (!db) return []
  const q = query(collection(db, SEC_CORE_SUNDAY_LEADER), orderBy('date', 'asc'))
  const snap = await getDocs(q)
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

// Exact-name lookup — used to resolve a Sunday Leader Pool name or a Director Board
// roster name to an actual app account before sending a workspace notification (most
// names, drawn from the general People Directory / board roster, won't have one).
// Queries user_directory (open to any signed-in user), not `users` directly — the
// `users` collection's rule only allows reading your own doc, so a name-search query
// against it is denied outright for anyone who isn't Founder, silently dropping every
// notification for a non-Founder caller (the original bug behind this fix).
export async function getUserByName(name) {
  if (!db || !name) return null
  return firstDirectoryAccount('name', name)
}

// A person can have two directory rows: the account they use, and a retired profile
// (status 'inactive') that was linked to it and keeps the same name and email. The
// account in use wins, or anything sent to them would go to the retired one.
async function firstDirectoryAccount(field, value) {
  const snap = await getDocs(query(collection(db, USER_DIRECTORY), where(field, '==', value)))
  const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
  return list.find((u) => u.status !== 'inactive') || list[0] || null
}

// Every user_directory entry with a given app role (e.g. 'Founder', 'Senior Pastor') —
// used to notify church-wide leadership on events like a Board Meeting being scheduled,
// regardless of which department the person who scheduled it belongs to.
export async function getUsersByAppRole(role) {
  if (!db || !role) return []
  const q = query(collection(db, USER_DIRECTORY), where('role', '==', role))
  const snap = await getDocs(q)
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

const SEC_CORE_LEADER_NOTIF_COLLECTION = 'sec_core_leader_assignment_notifications'

export async function createSundayLeaderAssignmentNotification({ uid, date, role, name, createdBy }) {
  if (!db || !uid || !date) return
  await setDoc(doc(db, SEC_CORE_LEADER_NOTIF_COLLECTION, `${uid}_${date}_${role}`), {
    uid,
    date,
    role,
    name: name || '',
    createdBy: createdBy || 'unknown',
    createdAt: Timestamp.now(),
  }, { merge: true })
}

export function subscribeSundayLeaderAssignmentNotifications(uid, onChange) {
  if (!db || !uid) { onChange([]); return () => {} }
  const q = query(collection(db, SEC_CORE_LEADER_NOTIF_COLLECTION), where('uid', '==', uid))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
  }, () => onChange([]))
}

// ─────────────────────────────────────────────────────────────────────────────
// SEC-CORE BOARD MEETINGS — scheduled Director Board meeting instances (Date,
// Time, Venue/Link, Title), distinct from the bare meetingDate string that
// board_meeting_points has always used. Points can carry a meetingId to link
// them to a specific scheduled instance, in addition to their existing
// meetingDate (kept for BoardAgendaTab's date-chip grouping).
// ─────────────────────────────────────────────────────────────────────────────

const SEC_CORE_BOARD_MEETINGS_COLLECTION = 'sec_core_board_meetings'

export async function createBoardMeeting({ title, date, time, venue, createdBy }) {
  if (!db) return null
  const ref = await addDoc(collection(db, SEC_CORE_BOARD_MEETINGS_COLLECTION), {
    title: title || '',
    date: date || '',
    time: time || '',
    venue: venue || '',
    status: 'scheduled',
    createdBy: createdBy || 'unknown',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

export function subscribeToBoardMeetings(onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, SEC_CORE_BOARD_MEETINGS_COLLECTION), orderBy('date', 'asc'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
  }, (err) => { console.error('subscribeToBoardMeetings:', err); onError?.() })
}

export async function getBoardMeeting(id) {
  if (!db || !id) return null
  const snap = await getDoc(doc(db, SEC_CORE_BOARD_MEETINGS_COLLECTION, id))
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

// Board meeting invitations are surfaced via the workspace banner
// (BoardMeetingWorkspaceWidget reading sec_core_board_meetings directly), not via
// per-user notification docs — so there is no notification collection here.

// Dual-screen presentation sync — "which point is active" and its timer both live
// directly on that point's own board_meeting_points doc (isActive/presentStatus/
// presentStartedAt/presentPausedElapsedSeconds), not as a separate reference on the
// meeting doc. The controller and /board-present already both subscribe to
// subscribeToBoardPoints for everything else, so deriving "the active point" is a
// plain `.find(p => p.isActive)` over data they already have — no cross-document
// join, so it can't disagree with what's actually in the points collection the way
// a stale meeting-doc reference could. See docs/superpowers/specs/
// 2026-08-10-board-agenda-live-point-redesign.md.

const IDLE_PRESENT_STATE = { isActive: false, presentStatus: 'idle', presentStartedAt: null, presentPausedElapsedSeconds: 0 }

/** Accept Point, "Present" (a specific row), and "Next Point" all call this —
 * exactly one atomic batch that clears any previously-active point(s) and stages
 * the target, optionally folding in extra field changes (Accept Point's accepted-
 * point patch) so "accept" and "stage" can never partially succeed. Always
 * overwrites whichever point was previously active — there is no "only if nothing
 * is live" branch; every stage is an explicit, unconditional switch. */
export async function stagePoint(pointId, { extraPatch = {}, previousActiveIds = [] } = {}) {
  if (!db || !pointId) return
  const batch = writeBatch(db)
  previousActiveIds.forEach((id) => {
    if (!id || id === pointId) return
    batch.update(doc(db, BOARD_POINTS_COLLECTION, id), IDLE_PRESENT_STATE)
  })
  batch.update(doc(db, BOARD_POINTS_COLLECTION, pointId), {
    ...IDLE_PRESENT_STATE,
    isActive: true,
    ...extraPatch,
  })
  await batch.commit()
}

/** 'running': starts (or resumes) the clock from now. 'paused': folds the just-
 * elapsed running segment into presentPausedElapsedSeconds and stops the clock.
 * `currentPoint` is the caller's already-loaded point object (from its own
 * subscribeToBoardPoints subscription) — no extra read needed to compute elapsed
 * time, unlike the old meeting-doc version of this function. */
export async function setPresentStatus(pointId, status, currentPoint) {
  if (!db || !pointId) return
  const ref = doc(db, BOARD_POINTS_COLLECTION, pointId)
  if (status === 'running') {
    await updateDoc(ref, { presentStatus: 'running', presentStartedAt: serverTimestamp() })
    return
  }
  const startedAtMs = currentPoint?.presentStartedAt?.toMillis?.() ?? null
  const ranSeconds = currentPoint?.presentStatus === 'running' && startedAtMs ? (Date.now() - startedAtMs) / 1000 : 0
  await updateDoc(ref, {
    presentStatus: 'paused',
    presentStartedAt: null,
    presentPausedElapsedSeconds: (currentPoint?.presentPausedElapsedSeconds || 0) + ranSeconds,
  })
}

// Global "Pastoral Roster" — default Pastors/leadership shown as one-tap, pre-linked
// suggestions on every Sunday report's Pastoral Attendees section (see SundayReport.jsx).
// Single settings doc, same shape as sec_core's sunday_leader_pool: { members: [...] }.
export async function getPastoralRoster() {
  if (!db) return {}
  const snap = await getDoc(doc(db, 'settings', 'pastoral_roster'))
  return snap.exists() ? snap.data() : {}
}

export function subscribeToPastoralRoster(onChange, onError) {
  if (!db) { onError?.(); return () => {} }
  return onSnapshot(
    doc(db, 'settings', 'pastoral_roster'),
    (snap) => onChange(snap.exists() ? snap.data() : {}),
    (err) => { console.error('subscribeToPastoralRoster:', err); onError?.() }
  )
}

export async function savePastoralRoster(data, updatedBy) {
  if (!db) return
  await setDoc(doc(db, 'settings', 'pastoral_roster'), {
    ...data,
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

// Application Questions & Instructions (/settings/application-questions): one doc,
// { baptismCellLeader, membershipCellLeader, membershipDeacon } each
// { instructions, questions[] } (constants/applicationReviewTemplates.js). Read by
// every signed-in user (the reviewer forms load it); written by Founder, Senior
// Pastor, Caring (not the Caring Assistant), First Lady and SP Office — see the
// settings/application_review_templates rule.
const APPLICATION_REVIEW_TEMPLATES_DOC = ['settings', 'application_review_templates']

export function subscribeApplicationReviewTemplates(onChange, onError) {
  if (!db) { onChange({}); return () => {} }
  return onSnapshot(
    doc(db, ...APPLICATION_REVIEW_TEMPLATES_DOC),
    (snap) => onChange(snap.exists() ? snap.data() : {}),
    (err) => { console.error('subscribeApplicationReviewTemplates:', err); onError?.(err) }
  )
}

/** Saves one or more templates ({ [templateKey]: { instructions, questions } }). */
export async function saveApplicationReviewTemplates(templates, updatedBy) {
  if (!db) throw new Error('Database unavailable')
  const stamp = { updatedBy: updatedBy || 'unknown', updatedAt: Timestamp.now() }
  const data = Object.fromEntries(Object.entries(templates).map(([k, t]) => [k, { ...t, ...stamp }]))
  await setDoc(doc(db, ...APPLICATION_REVIEW_TEMPLATES_DOC), { ...data, ...stamp }, { merge: true })
}

// Application Questions → Application Forms: the extra questions Caring adds to the
// Baptism / Membership / Marriage forms ({ baptism: [q], membership: [q], marriage: [q] },
// constants/applicationFormQuestions.js). A new application link copies the form's
// active questions onto itself (customQuestions), so the signed-out apply page never
// reads this doc. Same writers as application_review_templates.
const APPLICATION_FORM_QUESTIONS_DOC = ['settings', 'application_form_questions']

export function subscribeApplicationFormQuestions(onChange, onError) {
  if (!db) { onChange({}); return () => {} }
  return onSnapshot(
    doc(db, ...APPLICATION_FORM_QUESTIONS_DOC),
    (snap) => onChange(snap.exists() ? snap.data() : {}),
    (err) => { console.error('subscribeApplicationFormQuestions:', err); onError?.(err) }
  )
}

// Public mirror for the signed-out apply pages: per form { questions: active added
// questions, layout: built-in field edits + order } — no staff names. Readable by
// anyone (firestore.rules); written with every save below.
const APPLICATION_FORM_PUBLIC_DOC = ['settings', 'application_form_public']

/**
 * Saves one or more forms' added questions ({ baptism?: [q], … }) and layouts
 * ({ baptism?: { order, fields }, … } → `<form>Layout`). Each given key replaces the
 * stored value whole (so a reset override or a deleted question really goes), then
 * the public mirror of those forms is rewritten.
 */
export async function saveApplicationFormQuestions(forms, updatedBy, layouts = {}) {
  if (!db) throw new Error('Database unavailable')
  const at = Timestamp.now()
  const data = { updatedBy: updatedBy || 'unknown', updatedAt: at }
  const keys = [...new Set([...Object.keys(forms || {}), ...Object.keys(layouts || {})])].filter((k) => FORM_KEYS.includes(k))
  for (const k of keys) {
    if (forms?.[k]) data[k] = forms[k]
    if (layouts?.[k]) data[`${k}Layout`] = normalizeLayout(layouts[k])
  }
  const ref = doc(db, ...APPLICATION_FORM_QUESTIONS_DOC)
  await setDoc(ref, data, { mergeFields: Object.keys(data) })
  const all = (await getDoc(ref)).data() || {}
  const pub = Object.fromEntries(keys.map((k) => [k, { questions: activeFormQuestions(k, all), layout: normalizeLayout(all[`${k}Layout`]) }]))
  await setDoc(doc(db, ...APPLICATION_FORM_PUBLIC_DOC), { ...pub, updatedAt: at }, { mergeFields: [...keys, 'updatedAt'] })
}

/**
 * Apply pages (signed-out): one form's live { questions, layout }, or null when it
 * can't be read (rules not deployed yet, offline, never saved) — the page then uses
 * the questions copied onto its link and the built-in fields as they are.
 */
export async function getApplicationFormPublic(form) {
  if (!db || !FORM_KEYS.includes(form)) return null
  try {
    const snap = await getDoc(doc(db, ...APPLICATION_FORM_PUBLIC_DOC))
    const v = snap.exists() ? snap.data()?.[form] : null
    if (!v) return null
    return {
      questions: (Array.isArray(v.questions) ? v.questions : []).map(normalizeCustomQuestion).filter((q) => q.text.trim()),
      layout: normalizeLayout(v.layout),
    }
  } catch (err) {
    console.warn('getApplicationFormPublic:', err?.code || err)
    return null
  }
}

/** The active extra questions of one form for a new link ([] if none or unreadable). */
async function formQuestionsForNewLink(form) {
  try {
    const snap = await getDoc(doc(db, ...APPLICATION_FORM_QUESTIONS_DOC))
    return activeFormQuestions(form, snap.exists() ? snap.data() : {})
  } catch (err) {
    console.warn('formQuestionsForNewLink:', err?.code || err)
    return []
  }
}

// Global "Senior Pastor" designation — replaces the hardcoded SENIOR_PASTOR_NAME
// fallback in utils/seniorPastor.js (see useSeniorPastor) once a Founder assigns one
// from a PCS entry (DepartmentHub.jsx's PCS "⋮ More options" menu). Single settings
// doc, same shape/pattern as pastoral_roster above.
export function subscribeToSeniorPastor(onChange, onError) {
  if (!db) { onError?.(); return () => {} }
  return onSnapshot(
    doc(db, 'settings', 'senior_pastor'),
    (snap) => onChange(snap.exists() ? snap.data() : null),
    (err) => { console.error('subscribeToSeniorPastor:', err); onError?.() }
  )
}

// Assigns `pcsEntry` as the new Senior Pastor, replacing whoever held it before, and
// keeps ROLES.SENIOR_PASTOR login permissions in sync with whichever `users` account
// (if any) matches by email — the outgoing holder's role reverts to whatever their real
// positions[] derive to, the incoming holder's role becomes Senior Pastor. A PCS entry
// with no email, or no matching `users` doc, still gets the name-badge everywhere; there
// is simply nothing to sync permissions to until they have a matching account.
export async function assignSeniorPastor(pcsEntry, actorName) {
  if (!db) return
  const email = String(pcsEntry?.email || '').trim()

  let incomingUid = null
  if (email) {
    const q = query(collection(db, 'users'), where('email', '==', email), limit(1))
    const snap = await getDocs(q)
    if (!snap.empty) incomingUid = snap.docs[0].id
  }

  const currentSnap = await getDoc(doc(db, 'settings', 'senior_pastor'))
  const outgoingUid = currentSnap.exists() ? (currentSnap.data().linkedUid || null) : null

  const batch = writeBatch(db)

  if (outgoingUid && outgoingUid !== incomingUid) {
    const outgoingUserSnap = await getDoc(doc(db, 'users', outgoingUid))
    if (outgoingUserSnap.exists()) {
      const positions = outgoingUserSnap.data().positions || []
      batch.update(doc(db, 'users', outgoingUid), { role: deriveRoleFromPositions(positions) })
    }
  }

  if (incomingUid) {
    batch.update(doc(db, 'users', incomingUid), { role: ROLES.SENIOR_PASTOR })
  }

  batch.set(doc(db, 'settings', 'senior_pastor'), {
    pcsEntryId: pcsEntry.id,
    visitorId: pcsEntry.visitorId || null,
    name: pcsEntry.name,
    email,
    linkedUid: incomingUid,
    updatedAt: Timestamp.now(),
    updatedBy: actorName || 'unknown',
  })

  await batch.commit()
}

// Expense department options (Accounts → Operations → Add Departments)
const EXPENSE_DEPARTMENTS_COLLECTION = 'expense_departments'

export async function getExpenseDepartments() {
  if (!db) return []
  const snap = await getDocs(query(collection(db, EXPENSE_DEPARTMENTS_COLLECTION), orderBy('name')))
  return snap.docs.map((d) => ({ id: d.id, name: String(d.data().name || '') }))
}

export async function addExpenseDepartment(name) {
  if (!db || !name) return null
  const ref = await addDoc(collection(db, EXPENSE_DEPARTMENTS_COLLECTION), {
    name: String(name).trim(),
    createdAt: serverTimestamp(),
  })
  return ref.id
}

export async function deleteExpenseDepartment(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, EXPENSE_DEPARTMENTS_COLLECTION, id))
}

// D Light – master member database (dlight_members)
const DLIGHT_MEMBERS_COLLECTION = 'dlight_members'

export async function getDlightMembers(year) {
  if (!db) return []
  // Filter by year server-side; sort client-side to avoid needing a composite index.
  const constraints = year ? [where('year', '==', Number(year))] : [orderBy('createdAt', 'asc')]
  const q = query(collection(db, DLIGHT_MEMBERS_COLLECTION), ...constraints)
  const snap = await getDocs(q)
  const rows = snap.docs.map((d) => {
    const data = d.data()
    return {
      id: d.id,
      name: data.name || '',
      dob: data.dob || '',
      phone: data.phone || '',
      email: data.email || '',
      nativity: data.nativity || '',
      currentPlace: data.currentPlace || '',
      serviceAttended: data.serviceAttended || '',
      attendedDate: data.attendedDate || '',
      howKnown: data.howKnown || '',
      year: data.year || null,
      createdAt: toDate(data.createdAt),
    }
  })
  if (year) rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  return rows
}

export async function addDlightMember(data, createdBy) {
  if (!db) return null
  const ref = await addDoc(collection(db, DLIGHT_MEMBERS_COLLECTION), {
    name: String(data.name || '').trim(),
    dob: data.dob ? String(data.dob).slice(0, 10) : '',
    phone: String(data.phone || '').trim(),
    email: String(data.email || '').trim(),
    nativity: String(data.nativity || '').trim(),
    currentPlace: String(data.currentPlace || '').trim(),
    serviceAttended: String(data.serviceAttended || '').trim(),
    attendedDate: data.attendedDate ? String(data.attendedDate).slice(0, 10) : '',
    howKnown: String(data.howKnown || '').trim(),
    year: data.year ? Number(data.year) : null,
    createdAt: serverTimestamp(),
    createdBy: createdBy || 'unknown',
  })
  return ref.id
}

export async function updateDlightMember(id, data) {
  if (!db || !id) return
  const payload = {
    name: data.name !== undefined ? String(data.name).trim() : undefined,
    dob: data.dob !== undefined ? String(data.dob).slice(0, 10) : undefined,
    phone: data.phone !== undefined ? String(data.phone).trim() : undefined,
    email: data.email !== undefined ? String(data.email).trim() : undefined,
    nativity: data.nativity !== undefined ? String(data.nativity).trim() : undefined,
    currentPlace: data.currentPlace !== undefined ? String(data.currentPlace).trim() : undefined,
    serviceAttended: data.serviceAttended !== undefined ? String(data.serviceAttended).trim() : undefined,
    attendedDate: data.attendedDate !== undefined ? String(data.attendedDate).slice(0, 10) : undefined,
    howKnown: data.howKnown !== undefined ? String(data.howKnown).trim() : undefined,
    year: data.year !== undefined ? (data.year ? Number(data.year) : null) : undefined,
  }
  const clean = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined))
  if (Object.keys(clean).length) await updateDoc(doc(db, DLIGHT_MEMBERS_COLLECTION, id), clean)
}

export async function deleteDlightMember(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, DLIGHT_MEMBERS_COLLECTION, id))
}

export async function deleteAllDlightMembersByYear(year) {
  if (!db || !year) return 0
  const q = query(collection(db, DLIGHT_MEMBERS_COLLECTION), where('year', '==', Number(year)))
  const snap = await getDocs(q)
  const batch = writeBatch(db)
  snap.docs.forEach((d) => batch.delete(d.ref))
  await batch.commit()
  return snap.docs.length
}

export async function bulkAddDlightMembers(rows, createdBy) {
  if (!db || !rows?.length) return { imported: 0, failed: 0 }
  let imported = 0
  let failed = 0
  for (const row of rows) {
    try {
      await addDoc(collection(db, DLIGHT_MEMBERS_COLLECTION), {
        name: String(row.name || '').trim(),
        dob: row.dob ? String(row.dob).slice(0, 10) : '',
        phone: String(row.phone || '').trim(),
        email: String(row.email || '').trim(),
        nativity: String(row.nativity || '').trim(),
        currentPlace: String(row.currentPlace || '').trim(),
        serviceAttended: String(row.serviceAttended || '').trim(),
        attendedDate: row.attendedDate ? String(row.attendedDate).slice(0, 10) : '',
        howKnown: String(row.howKnown || '').trim(),
        year: row.year ? Number(row.year) : null,
        createdAt: serverTimestamp(),
        createdBy: createdBy || 'unknown',
      })
      imported++
    } catch {
      failed++
    }
  }
  return { imported, failed }
}

// Director Board Meeting Points
const BOARD_POINTS_COLLECTION = 'board_meeting_points'

function mapBoardPoint(d) {
  const data = d.data()
  return {
    id: d.id,
    department: data.department || '',
    slNo: data.slNo || '',
    point: data.point || '',
    timeNeeded: data.timeNeeded || '',
    meetingDate: data.meetingDate || '',
    meetingId: data.meetingId || '',
    status: data.status || 'pending',
    allottedTime: data.allottedTime || '',
    approvedBy: data.approvedBy || '',
    durationMinutes: data.durationMinutes ?? null,
    createdAt: toDate(data.createdAt),
    createdBy: data.createdBy || '',
    isActive: data.isActive === true,
    presentStatus: data.presentStatus || 'idle',
    presentStartedAt: data.presentStartedAt || null,
    presentPausedElapsedSeconds: data.presentPausedElapsedSeconds || 0,
  }
}

export async function getBoardPoints(department) {
  if (!db || !department) return []
  const q = query(
    collection(db, BOARD_POINTS_COLLECTION),
    where('department', '==', department),
    orderBy('createdAt', 'asc')
  )
  const snap = await getDocs(q)
  return snap.docs.map(mapBoardPoint)
}

export async function getAllBoardPoints() {
  if (!db) return []
  const q = query(collection(db, BOARD_POINTS_COLLECTION), orderBy('createdAt', 'asc'))
  const snap = await getDocs(q)
  return snap.docs.map(mapBoardPoint)
}

// Real-time listener — returns an unsubscribe function
export function subscribeToBoardPoints(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, BOARD_POINTS_COLLECTION), orderBy('createdAt', 'asc'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map(mapBoardPoint))
  }, () => {})
}

export async function addBoardPoint(data) {
  if (!db) return null
  const ref = await addDoc(collection(db, BOARD_POINTS_COLLECTION), {
    department: data.department || '',
    slNo: data.slNo || '',
    point: data.point || '',
    timeNeeded: data.timeNeeded || '',
    meetingDate: data.meetingDate || '',
    meetingId: data.meetingId || '',
    status: 'pending',
    createdAt: Timestamp.now(),
    createdBy: data.createdBy || 'unknown',
    // Additive audit fields alongside the existing email-string createdBy —
    // authenticated uid + display name, so a submission can be traced back to a
    // specific account even if their email changes later.
    createdByUid: data.createdByUid || '',
    authorName: data.authorName || '',
  })
  return ref.id
}

export async function updateBoardPoint(id, data) {
  if (!db || !id) return
  const payload = {}
  if (data.slNo !== undefined) payload.slNo = String(data.slNo)
  if (data.point !== undefined) payload.point = String(data.point)
  if (data.timeNeeded !== undefined) payload.timeNeeded = String(data.timeNeeded)
  if (data.meetingDate !== undefined) payload.meetingDate = String(data.meetingDate)
  if (data.meetingId !== undefined) payload.meetingId = String(data.meetingId)
  if (data.status !== undefined) payload.status = String(data.status)
  if (data.allottedTime !== undefined) payload.allottedTime = String(data.allottedTime)
  if (data.approvedBy !== undefined) payload.approvedBy = String(data.approvedBy)
  if (data.durationMinutes !== undefined) payload.durationMinutes = data.durationMinutes === null ? null : Number(data.durationMinutes)
  if (data.isActive !== undefined) payload.isActive = !!data.isActive
  if (data.presentStatus !== undefined) payload.presentStatus = String(data.presentStatus)
  if (data.presentStartedAt !== undefined) payload.presentStartedAt = data.presentStartedAt
  if (data.presentPausedElapsedSeconds !== undefined) payload.presentPausedElapsedSeconds = Number(data.presentPausedElapsedSeconds)
  if (Object.keys(payload).length) await updateDoc(doc(db, BOARD_POINTS_COLLECTION, id), payload)
}

export async function deleteBoardPoint(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, BOARD_POINTS_COLLECTION, id))
}

// Board Agenda's per-Sunday meeting Start Time — one small doc per date in the shared
// `sec_core` collection (same single-doc-per-key pattern as sec_core/director_board),
// covered by the existing sec_core/{docId} security rule, no new rules needed. Fixed
// point time windows are then computed live from this + each point's durationMinutes,
// never persisted per-point, so changing the start time recalculates everything.
export async function getSecCoreBoardMeetingStartTime(dateStr) {
  if (!db || !dateStr) return ''
  const snap = await getDoc(doc(db, SEC_CORE_COLLECTION, `board_agenda_${dateStr}`))
  return snap.exists() ? (snap.data().startTime || '') : ''
}

export async function setSecCoreBoardMeetingStartTime(dateStr, startTime, updatedBy) {
  if (!db || !dateStr) return
  await setDoc(doc(db, SEC_CORE_COLLECTION, `board_agenda_${dateStr}`), {
    date: dateStr,
    startTime: startTime || '',
    updatedBy: updatedBy || 'unknown',
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

// ─── Cross-collection sync (visitorId as the key) ─────────────────────────────

/** Find all cell group members across ALL cell groups that share a visitorId. */
export async function getCellMembersByVisitorId(visitorId) {
  if (!db || !visitorId) return []
  const q = query(collectionGroup(db, 'members'), where('visitorId', '==', visitorId))
  const snap = await getDocs(q)
  return snap.docs.map(d => ({ ref: d.ref, id: d.id, ...d.data() }))
}

/** Update name/phone on all cell members that share this visitorId. */
export async function updateCellMembersByVisitorId(visitorId, data) {
  if (!db || !visitorId) return
  const docs = await getCellMembersByVisitorId(visitorId)
  const payload = {}
  if (data.name  !== undefined) payload.name  = String(data.name)
  if (data.phone !== undefined) payload.phone = String(data.phone)
  if (data.birthday !== undefined) payload.birthday = data.birthday ? String(data.birthday).slice(0, 10) : ''
  if (data.displayName !== undefined) payload.displayName = String(data.displayName).trim()
  if (!Object.keys(payload).length) return
  await Promise.all(docs.map(d => updateDoc(d.ref, payload)))
}

/** Update name/phone on all caring_pcs entries that share this visitorId (and keep pcs_lookup in step). */
export async function updatePCSEntriesByVisitorId(visitorId, data) {
  if (!db || !visitorId) return
  const q = query(collection(db, CARING_PCS_COLLECTION), where('visitorId', '==', visitorId))
  const snap = await getDocs(q)
  const payload = {}
  if (data.name  !== undefined) payload.name  = String(data.name)
  if (data.phone !== undefined) payload.phone = String(data.phone)
  if (!Object.keys(payload).length) return
  await Promise.all(snap.docs.flatMap(d => [
    updateDoc(doc(db, CARING_PCS_COLLECTION, d.id), payload),
    setDoc(doc(db, PCS_LOOKUP_COLLECTION, d.id), payload, { merge: true }).catch(() => {}),
  ]))
}

/** Update name/phone on all department_team_members entries that share this visitorId. */
export async function updateDeptTeamMembersByVisitorId(visitorId, data) {
  if (!db || !visitorId) return
  const q = query(collection(db, 'department_team_members'), where('visitorId', '==', visitorId))
  const snap = await getDocs(q)
  const payload = {}
  if (data.name  !== undefined) payload.name  = String(data.name)
  if (data.phone !== undefined) payload.phone = String(data.phone)
  if (data.displayName !== undefined) payload.displayName = String(data.displayName).trim()
  if (!Object.keys(payload).length) return
  await Promise.all(snap.docs.map(d => updateDoc(doc(db, 'department_team_members', d.id), payload)))
}

/** Update name/phone on all worship_team_members entries that share this visitorId. */
export async function updateWorshipTeamMembersByVisitorId(visitorId, data) {
  if (!db || !visitorId) return
  const q = query(collection(db, 'worship_team_members'), where('visitorId', '==', visitorId))
  const snap = await getDocs(q)
  const payload = {}
  if (data.name  !== undefined) payload.name  = String(data.name)
  if (data.phone !== undefined) payload.phone = String(data.phone)
  if (data.displayName !== undefined) payload.displayName = String(data.displayName).trim()
  if (!Object.keys(payload).length) return
  await Promise.all(snap.docs.map(d => updateDoc(doc(db, 'worship_team_members', d.id), payload)))
}

/**
 * Single call to push a name/phone/dob change from any source to ALL linked records.
 * Call this whenever the canonical data changes in visitor entry, PCS, cell member,
 * or a department/worship team roster entry — keeps every denormalized copy in step
 * regardless of which screen the edit was made from.
 */
export async function syncVisitorDataEverywhere(visitorId, { name, phone, dob } = {}) {
  if (!db || !visitorId) return
  // Attendance history is matched by name: capture the old name(s) before they are
  // overwritten, then carry the rename into past cell + Sunday reports.
  let oldNames = []
  if (name !== undefined && String(name).trim()) {
    const [v, rows] = await Promise.all([
      getDoc(doc(db, DELIGHT_VISITORS_COLLECTION, visitorId)).catch(() => null),
      getCellMembersByVisitorId(visitorId).catch(() => []),
    ])
    oldNames = [v?.data()?.name, ...rows.map((r) => r.name)].filter((n) => n && nameNorm(n) !== nameNorm(name))
  }
  await Promise.all([
    oldNames.length
      ? cascadeNameChangeToAttendance({ visitorId, oldNames, newName: name }).catch((err) => console.error('cascadeNameChangeToAttendance failed:', err))
      : Promise.resolve(),
    name || phone || dob ? updateDelightVisitor(visitorId, { ...(name !== undefined && { name }), ...(phone !== undefined && { phone }), ...(dob !== undefined && { dob }) }) : Promise.resolve(),
    updateCellMembersByVisitorId(visitorId, { ...(name !== undefined && { name }), ...(phone !== undefined && { phone }), ...(dob !== undefined && { birthday: dob }) }),
    updatePCSEntriesByVisitorId(visitorId, { ...(name !== undefined && { name }), ...(phone !== undefined && { phone }) }),
    updateDeptTeamMembersByVisitorId(visitorId, { ...(name !== undefined && { name }), ...(phone !== undefined && { phone }) }),
    updateWorshipTeamMembersByVisitorId(visitorId, { ...(name !== undefined && { name }), ...(phone !== undefined && { phone }) }),
    // People's Directory records aren't keyed by visitorId (they predate that model), so the
    // only way to find a matching one from here is by phone — the same lookup the People's
    // Directory page itself uses to merge a visitor into a person row.
    name !== undefined && phone ? updatePeopleByPhone(phone, { name }) : Promise.resolve(),
  ])
}

/** Update the name on any People's Directory record sharing this phone number. Used when a
 *  name is corrected from somewhere OTHER than People's Directory (e.g. editing a cell
 *  member directly) — people/ docs have no visitorId field to look them up by otherwise. */
export async function updatePeopleByPhone(phone, data) {
  if (!db) return
  const cleanPhone = String(phone || '').replace(/\s+/g, '')
  if (!cleanPhone) return
  const payload = {}
  if (data.name !== undefined) payload.name = String(data.name)
  if (!Object.keys(payload).length) return
  const q = query(collection(db, PEOPLE_COLLECTION), where('phone', '==', cleanPhone))
  const snap = await getDocs(q)
  await Promise.all(snap.docs.map((d) => updateDoc(doc(db, PEOPLE_COLLECTION, d.id), payload)))
}

// ─── Member Profiles ─────────────────────────────────────────────────────────
// Document ID = visitorId for instant lookup without extra query.
// Stores fields that don't live in any other collection: baptism, marriage, director.
// phone/email/dob/nativity/currentPlace are mirrored here too (in addition to
// caring_pcs/people) because this is the only collection a Cell Leader can write to
// via a profile-fill invitation grant (see pcs_profile_grants in firestore.rules) —
// caring_pcs and people are gated to the Caring department.

const MEMBER_PROFILES_COLLECTION = 'member_profiles'

export async function getMemberProfile(visitorId) {
  if (!db || !visitorId) return null
  const snap = await getDoc(doc(db, MEMBER_PROFILES_COLLECTION, visitorId))
  if (!snap.exists()) return null
  const d = snap.data()
  return {
    visitorId,
    phone:            d.phone            || '',
    email:            d.email            || '',
    dob:              d.dob              || '',
    nativity:         d.nativity         || '',
    currentPlace:     d.currentPlace     || '',
    gender:           d.gender           || '',
    // Parents — printed on the Certificate of Baptism ("Son of" / "Daughter of")
    fatherName:       d.fatherName       || '',
    motherName:       d.motherName       || '',
    baptised:         d.baptised         || '',
    baptismDate:      d.baptismDate      || '',
    baptismPlace:     d.baptismPlace     || '',
    baptismChurch:    d.baptismChurch    || '',
    // Written by a Caring Events baptism record (not edited on the PCS form).
    baptismBatch:     d.baptismBatch     || '',
    baptismSerialNo:  d.baptismSerialNo  || '',
    // Entered by Caring at Print / Download when no batch serial exists.
    baptismCertificateNo: d.baptismCertificateNo || '',
    // Office file holding the printed form, exam and ID card (older records; no longer entered).
    baptismFileNo: d.baptismFileNo || '',
    // When Caring marked the certificate issued (ISO) — markBaptismCertificateIssued.
    baptismCertificateIssuedAt: d.baptismCertificateIssuedAt || '',
    baptismOfficiant: d.baptismOfficiant || '',
    // Set when that Caring Events baptism was marked Completed (an in-house baptism).
    baptismEventId:   d.baptismEventId   || '',
    maritalStatus:    d.maritalStatus    || '',
    marriageDate:     d.marriageDate     || '',
    spouseName:       d.spouseName       || '',
    spouseVisitorId:  d.spouseVisitorId  || '',
    hasKids:          d.hasKids          || '',
    children:         Array.isArray(d.children) ? d.children : [],
    // Reverse side of an adult-child link: parents who listed this person as a
    // linked Adult Son/Daughter — [{ pcsEntryId, visitorId, name }].
    parents:          Array.isArray(d.parents) ? d.parents : [],
    // 'yes' | 'no' | '' — "Is this the first church they are attending?"; the two
    // previous-church fields only apply when 'no'.
    isFirstChurch:       d.isFirstChurch       || '',
    previousChurchName:  d.previousChurchName  || '',
    previousChurchPlace: d.previousChurchPlace || '',
    isDirector:       d.isDirector       || false,
    directorOf:       d.directorOf       || '',
    directorSince:    d.directorSince    || '',
    leaderSince:      d.leaderSince      || '',
    leaderUntil:      d.leaderUntil      || '',
    ministryNotes:    d.ministryNotes    || '',
    ministryHistory:  Array.isArray(d.ministryHistory) ? d.ministryHistory : [],
    membershipStatus: d.membershipStatus || '',
    membershipDocs:   Array.isArray(d.membershipDocs) ? d.membershipDocs : [],
    permanentAddress: d.permanentAddress || '',
    photoUrl:         d.photoUrl         || '',
    updatedAt:        toDate(d.updatedAt),
    updatedBy:        d.updatedBy        || '',
  }
}

// Lightweight bulk read for Family View grouping (First Lady hub) — just the
// relationship fields, not getMemberProfile()'s full per-person shape, since
// this reads every profile in the collection at once.
export async function getAllFamilyLinks() {
  if (!db) return new Map()
  const snap = await getDocs(collection(db, MEMBER_PROFILES_COLLECTION))
  const map = new Map()
  snap.docs.forEach((d) => {
    const data = d.data()
    map.set(d.id, {
      spouseVisitorId: data.spouseVisitorId || '',
      children: Array.isArray(data.children) ? data.children.filter((c) => c?.name) : [],
      gender: data.gender || '',
    })
  })
  return map
}

export async function upsertMemberProfile(visitorId, data, updatedBy = '') {
  if (!db || !visitorId) return
  const payload = {}
  const allowed = [
    'phone','email','dob','nativity','currentPlace','gender','fatherName','motherName',
    'baptised','baptismDate','baptismPlace','baptismChurch','maritalStatus','marriageDate','spouseName','spouseVisitorId',
    'isDirector','directorOf','directorSince','leaderSince','leaderUntil','ministryNotes',
    'ministryHistory','membershipStatus','membershipDocs','permanentAddress','photoUrl',
    'hasKids','children','parents','isFirstChurch','previousChurchName','previousChurchPlace',
    'baptismCertificateNo','baptismCertificateIssuedAt','baptismFileNo',
  ]
  for (const k of allowed) {
    if (data[k] !== undefined) payload[k] = data[k]
  }
  payload.updatedAt = Timestamp.now()
  payload.updatedBy = updatedBy
  await setDoc(doc(db, MEMBER_PROFILES_COLLECTION, visitorId), payload, { merge: true })
}

// Mirror (or undo) a parent → adult-child link onto the child's own member_profiles
// doc, so the child's profile shows "Parent: …". Read-modify-write on `parents`,
// keyed by the parent's PCS entry id so a later rename doesn't leave a stale twin.
export async function setParentLinkOnChild(childVisitorId, parent, linked, updatedBy = '') {
  if (!db || !childVisitorId || !parent?.pcsEntryId) return
  const ref = doc(db, MEMBER_PROFILES_COLLECTION, childVisitorId)
  const snap = await getDoc(ref)
  const current = snap.exists() && Array.isArray(snap.data().parents) ? snap.data().parents : []
  const others = current.filter((p) => p?.pcsEntryId !== parent.pcsEntryId)
  const next = linked
    ? [...others, { pcsEntryId: parent.pcsEntryId, visitorId: parent.visitorId || '', name: parent.name || '' }]
    : others
  if (!linked && next.length === current.length) return
  await setDoc(ref, { parents: next, updatedAt: Timestamp.now(), updatedBy }, { merge: true })
}

export async function uploadMemberPhoto(visitorId, file) {
  if (!storage || !visitorId || !file) return null
  const ext = file.type === 'image/png' ? 'png' : 'jpg'
  const storageRef = ref(storage, `member_photos/${visitorId}.${ext}`)
  const snap = await uploadBytes(storageRef, file, { contentType: file.type })
  return getDownloadURL(snap.ref)
}

export const MEDIA_AUDIO_MAX_BYTES = 50 * 1024 * 1024

/** Saves just the programme audio map (uploads/removals persist straight away, without the page's Save). */
export async function setDeptProgramAudio(date, deptSlug, programAudio, updatedBy) {
  if (!db) return
  await setDoc(doc(db, SUNDAY_DEPT_INPUTS_COLLECTION, `${date}_${deptSlug}`), {
    programAudio: programAudio || {},
    updatedAt: serverTimestamp(),
    updatedBy: updatedBy || 'unknown',
  }, { merge: true })
}

/**
 * Media → Upcoming Sunday: upload an audio file (backing track, sound effect…) for a
 * programme element. Returns { id, name, url, path, size, type } — the download URL
 * carries its own token, so the public Control Center can play it without a login.
 */
export async function uploadMediaAudio(sundayDate, file) {
  if (!storage || !file) throw new Error('Storage unavailable')
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const safe = String(file.name || 'audio').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
  const path = `media_audio/${sundayDate}/${id}_${safe}`
  const snap = await uploadBytes(ref(storage, path), file, { contentType: file.type || 'audio/mpeg' })
  const url = await getDownloadURL(snap.ref)
  return { id, name: String(file.name || 'Audio').replace(/\.[^.]+$/, ''), url, path, size: file.size || 0, type: file.type || 'audio/mpeg' }
}

export async function deleteMediaAudio(path) {
  if (!storage || !path) return
  try { await deleteObject(ref(storage, path)) } catch (e) { if (e?.code !== 'storage/object-not-found') throw e }
}

// ─── People Directory (central people collection) ────────────────────────────
// Single source of truth for all personal data. PCS is the gatekeeper.

const PEOPLE_COLLECTION = 'people'

const PERSON_FIELDS = [
  'name', 'phone', 'email', 'dob', 'nativity', 'currentPlace', 'photoUrl',
  'firstVisitDate', 'serviceAttended', 'howKnown',
  'baptised', 'baptismDate', 'baptismPlace', 'baptismChurch',
  'maritalStatus', 'marriageDate', 'spouseName', 'spousePersonId',
  'membershipStatus', 'membershipNumber', 'permanentAddress',
  'leadershipPosition', 'ministries', 'stage', 'visitorId',
]

export async function addPerson(data, addedBy = '') {
  if (!db) return null
  // Visitor-first rule: a People record is only ever created for someone who
  // already has a D-Light Visitor Entry record — never from a typed name.
  requireLinkedPerson(data.visitorId)
  const payload = {
    addedAt: serverTimestamp(),
    addedBy,
    createdSource: data.createdSource || 'pcs_direct',
    lastUpdatedAt: serverTimestamp(),
    lastUpdatedBy: addedBy,
  }
  PERSON_FIELDS.forEach(f => {
    if (data[f] !== undefined) payload[f] = data[f]
    else if (f === 'ministries') payload[f] = []
    else if (f === 'stage') payload[f] = 'visitor'
    else payload[f] = ''
  })
  const ref = await addDoc(collection(db, PEOPLE_COLLECTION), payload)
  return ref.id
}

export async function updatePerson(personId, data, updatedBy = '') {
  if (!db || !personId) return
  const payload = { lastUpdatedAt: serverTimestamp(), lastUpdatedBy: updatedBy }
  PERSON_FIELDS.forEach(f => { if (data[f] !== undefined) payload[f] = data[f] })
  await updateDoc(doc(db, PEOPLE_COLLECTION, personId), payload)
}

export async function getPerson(personId) {
  if (!db || !personId) return null
  const snap = await getDoc(doc(db, PEOPLE_COLLECTION, personId))
  if (!snap.exists()) return null
  return { id: snap.id, ...snap.data() }
}

export async function getPeople() {
  if (!db) return []
  const snap = await getDocs(query(collection(db, PEOPLE_COLLECTION), orderBy('name')))
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
}

export async function getAllDepartmentTeamMembers() {
  if (!db) return []
  const snap = await getDocs(collection(db, 'department_team_members'))
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
}

export async function getAllWorshipTeamMembers() {
  if (!db) return []
  const snap = await getDocs(collection(db, 'worship_team_members'))
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
}

// ── Merged People Directory ───────────────────────────────────────────────────
// "Everybody" in this app isn't just the `people` collection — most members only
// ever show up as a cell_members row, a department/worship team row, or a legacy
// PCS/D-Light-visitor record. This merges all of those (deduped by phone/personId/
// visitorId, same as PeopleDirectory.jsx's own list) into one searchable roster,
// so any "search the People Directory" picker sees the same "everybody" the
// People Directory page does instead of just the sparse `people` collection.
// Every source below is read with a fallback to [] so one unavailable collection can't
// blank the whole directory. But a *silent* fallback is how a permission-denied rule
// turned into "those people just don't exist in search" with nothing in the console to
// explain it — the D Light visitor-entry outage that made people unfindable for any
// department outside the old delight_visitors allow-list. Log loudly instead: the
// directory still degrades gracefully, but the reason is visible in the console.
function directorySource(label, promise) {
  return promise.catch((err) => {
    console.error(
      `[PeopleDirectory] Source "${label}" failed to load — these people will be MISSING ` +
      `from directory search. Usually a Firestore rules permission-denied for this user's ` +
      `department; see the read rule for this collection in firestore.rules.`,
      err
    )
    return []
  })
}

// Two names that could be the same person: identical ignoring spaces/punctuation,
// the same first name ("Blessy" / "Blessy Ng"), or one inside the other ("Priya" /
// "Priyakumari"). "Blessy Ng" vs "Sarah Nag" is not. A blank name matches anything.
const compatNameTokens = (n) => String(n || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)
export function namesCompatible(a, b) {
  const ta = compatNameTokens(a), tb = compatNameTokens(b)
  if (!ta.length || !tb.length) return true
  const ka = ta.join(''), kb = tb.join('')
  if (ka === kb || ta[0] === tb[0]) return true
  const [short, long] = ka.length <= kb.length ? [ka, kb] : [kb, ka]
  return short.length >= 4 && long.includes(short)
}

export async function getMergedPeopleDirectory() {
  const [people, cellMembers, pcsEntries, deptTeams, worshipTeams, cellGroups, visitors, sundayAttendance] = await Promise.all([
    directorySource('people', getPeople()),
    directorySource('cell members', getAllCellGroupMembers()),
    // Active + inactive (soft-deleted) PCS entries both — this is the "everybody in
    // the church's records" directory (see comment at its call sites), so someone
    // removed from active pastoral care tracking should still be findable here, not
    // silently dropped the way getPCSEntries() alone drops them for the PCS list view.
    Promise.all([
      directorySource('PCS entries (active)', getPCSEntries()),
      directorySource('PCS entries (inactive)', getInactivePCSEntries()),
    ]).then(([active, inactive]) => [...active, ...inactive]),
    directorySource('department team members', getAllDepartmentTeamMembers()),
    directorySource('worship team members', getAllWorshipTeamMembers()),
    directorySource('cell groups', getCellGroups('Cell')),
    directorySource('D Light visitor entries', getDelightVisitors()),
    directorySource('Sunday attendance', getAllPersonSundayAttendance()),
  ])

  const cellById = {}
  cellGroups.forEach(c => { cellById[c.id] = c })

  const nameKey = (n) => String(n || '').trim().toLowerCase()

  // Build from people collection (primary source — written by PCS)
  const byId = {}
  // Also index by phone for visitor merging. A phone is shared inside families
  // (Blessy Ng and Sarah Nag), so it only joins two records when their NAMES are
  // also compatible (namesCompatible). Joining on phone alone attached Sarah's
  // roster row to Blessy's profile, and the duplicate merge then renamed that row
  // to "Blessy Ng" — so ticking Blessy on Sunday ticked Sarah too.
  const byPhone = {} // phone → [entries]
  const addPhone = (phone, entry) => { if (phone) (byPhone[phone] ||= []).push(entry) }
  const phoneEntry = (phone, name) => (phone ? (byPhone[phone] || []).find((e) => namesCompatible(e.name, name)) || null : null)
  // Last-resort match for records with no personId/visitorId/phone at all (e.g. a
  // cell member added by typing just a name) — better than silently dropping them.
  const byName = {}
  // Records folded into another profile by the duplicate-merge tool. They get no card
  // of their own; anything still pointing at them attaches to the surviving profile.
  const mergedPeople = []
  const mergedVisitors = []
  people.forEach(p => {
    if (p.mergedInto || p.mergedIntoVisitorId) { mergedPeople.push(p); return }
    const entry = {
      _key: p.id,
      personId: p.id,
      name: p.name || '',
      phone: p.phone || '',
      email: p.email || '',
      dob: p.dob || '',
      attendedDate: p.firstVisitDate || '',
      serviceAttended: p.serviceAttended || '',
      howKnown: p.howKnown || '',
      nativity: p.nativity || '',
      currentPlace: p.currentPlace || '',
      baptised: p.baptised || '',
      maritalStatus: p.maritalStatus || '',
      membershipStatus: p.membershipStatus || '',
      membershipNumber: p.membershipNumber || '',
      leadershipPosition: p.leadershipPosition || '',
      ministries: p.ministries || [],
      aliases: p.aliases || [],
      stage: p.stage || 'visitor',
      cells: [],
      pcs: null,
      deptTeams: [],
      worshipTeams: [],
      source: 'people',
      _origin: p,
      _visitorIds: [],
      sundayAttendance: [],
    }
    byId[p.id] = entry
    addPhone((p.phone || '').replace(/\s+/g, ''), entry)
    const nk = nameKey(entry.name)
    if (nk && !byName[nk]) byName[nk] = entry
  })

  // Attach PCS entries (match by personId — following a merged-away People record to
  // the one it was merged into — else fall back to unlinked, matched by phone below).
  const mergedPersonTo = Object.fromEntries(mergedPeople.map(p => [p.id, p.mergedInto]))
  const unlinked = []
  pcsEntries.forEach(p => {
    const owner = p.personId && (byId[p.personId] || byId[mergedPersonTo[p.personId]])
    if (owner && !owner.pcs) owner.pcs = p
    else unlinked.push(p)
  })

  // Start merged from people collection entries
  const merged = Object.values(byId)

  // Unlinked PCS entries (no personId yet — legacy records)
  unlinked.forEach(p => {
    const phone = (p.phone || '').replace(/\s+/g, '')
    // Never replace a PCS entry already attached (by personId, or a spouse sharing the
    // phone) — this one then gets its own card instead of silently vanishing.
    const samePhone = phoneEntry(phone, p.name)
    if (samePhone && !samePhone.pcs) {
      samePhone.pcs = p
      return
    }
    const entry = {
      _key: 'pcs-' + p.id,
      personId: null,
      name: p.name || '',
      phone: p.phone || '',
      email: '',
      dob: '',
      attendedDate: p.attendedDate || '',
      serviceAttended: p.serviceAttended || '',
      howKnown: '',
      nativity: '',
      currentPlace: '',
      baptised: '',
      maritalStatus: '',
      membershipStatus: p.membershipStatus || '',
      membershipNumber: p.membershipNumber || '',
      leadershipPosition: p.leadershipPosition || '',
      ministries: p.ministries || [],
      stage: 'pcs',
      cells: [],
      pcs: p,
      deptTeams: [],
      worshipTeams: [],
      source: 'pcs-legacy',
      _origin: p,
      _visitorIds: [],
      sundayAttendance: [],
    }
    merged.push(entry)
    addPhone(phone, entry)
    const nk = nameKey(entry.name)
    if (nk && !byName[nk]) byName[nk] = entry
  })

  // D-Light visitors — process BEFORE cell/dept/worship attachment so we can build byVisitorId
  const byVisitorId = {}
  // A People record or PCS entry that names its visitor record explicitly owns it —
  // checked before the phone fallback, so a visitor with no (or a different) phone
  // doesn't become a second card for the same person (e.g. after a duplicate merge).
  merged.forEach(e => {
    ;[e._origin?.visitorId, e.pcs?.visitorId, ...(e.pcs?.mergedVisitorIds || [])]
      .filter(Boolean)
      .forEach(vid => { if (!byVisitorId[vid]) byVisitorId[vid] = e })
  })
  visitors.forEach(v => {
    if (v.mergedInto) { mergedVisitors.push(v); return }
    const phone = (v.phone || '').replace(/\s+/g, '')
    const existing = byVisitorId[v.id] || phoneEntry(phone, v.name)
    if (existing) {
      if (!existing.attendedDate && v.attendedDate) existing.attendedDate = v.attendedDate
      if (!existing.serviceAttended && v.serviceAttended) existing.serviceAttended = v.serviceAttended
      if (!existing.howKnown && v.howKnown) existing.howKnown = v.howKnown
      if (!existing._visitorIds.includes(v.id)) existing._visitorIds.push(v.id)
      byVisitorId[v.id] = existing
      return
    }
    const entry = {
      _key: 'vis-' + v.id,
      personId: null,
      name: v.name || '',
      phone: v.phone || '',
      email: v.email || '',
      dob: v.dob || '',
      attendedDate: v.attendedDate || '',
      serviceAttended: v.serviceAttended || '',
      howKnown: v.howKnown || '',
      nativity: v.nativity || '',
      currentPlace: v.currentPlace || '',
      baptised: '',
      maritalStatus: '',
      membershipStatus: '',
      membershipNumber: '',
      leadershipPosition: '',
      ministries: [],
      stage: 'visitor',
      cells: [],
      pcs: null,
      deptTeams: [],
      worshipTeams: [],
      source: 'visitor',
      _origin: v,
      _visitorIds: [v.id],
      sundayAttendance: [],
    }
    merged.push(entry)
    addPhone(phone, entry)
    byVisitorId[v.id] = entry
    const nk = nameKey(entry.name)
    if (nk && !byName[nk]) byName[nk] = entry
  })

  mergedVisitors.forEach(v => { const t = byVisitorId[v.mergedInto]; if (t) { byVisitorId[v.id] = t; t._visitorIds.push(v.id) } })
  mergedPeople.forEach(p => { const t = byVisitorId[p.mergedIntoVisitorId] || byId[p.mergedInto]; if (t) byId[p.id] = t })

  // Match a cell/dept/worship team record to an existing merged entry (personId →
  // visitorId → phone → name, in order of reliability) or, failing all of those,
  // create a standalone entry from the record's own name/phone. Team rosters are
  // very often filled in by typing a name directly (no personId/visitorId link at
  // all — cell_members rows in particular never carry a personId, and
  // worship_team_members never persists a visitorId), so without this fallback
  // those people were silently missing from the directory entirely instead of
  // just missing their team tag.
  function attachTeamRecord(record, { source }) {
    const phone = (record.phone || '').replace(/\s+/g, '')
    let entry = (record.personId && byId[record.personId]) || (record.visitorId && byVisitorId[record.visitorId])
    if (!entry) entry = phoneEntry(phone, record.name)
    if (!entry) {
      const nk = nameKey(record.name)
      if (nk) entry = byName[nk]
    }
    if (!entry && record.name) {
      entry = {
        _key: `${source}-${record.id}`,
        personId: null,
        name: record.name || '',
        phone: record.phone || '',
        email: '',
        dob: '',
        attendedDate: '',
        serviceAttended: '',
        howKnown: '',
        nativity: '',
        currentPlace: '',
        baptised: '',
        maritalStatus: '',
        membershipStatus: '',
        membershipNumber: '',
        leadershipPosition: '',
        ministries: [],
        stage: 'visitor',
        cells: [],
        pcs: null,
        deptTeams: [],
        worshipTeams: [],
        source,
        _origin: record,
        _visitorIds: [],
        sundayAttendance: [],
      }
      merged.push(entry)
      addPhone(phone, entry)
      const nk = nameKey(entry.name)
      if (nk && !byName[nk]) byName[nk] = entry
    }
    return entry
  }

  // Attach cell memberships
  cellMembers.forEach(m => {
    if (m.mergedInto) return
    const entry = attachTeamRecord(m, { source: 'cell-member' })
    if (!entry) return
    const cell = cellById[m.cellId]
    entry.cells.push({ ...m, cellName: cell?.cellName || m.cellId, leader: cell?.leader || '', leaderPersonId: cell?.leaderPersonId || '' })
  })

  // Attach dept teams
  deptTeams.forEach(t => {
    const entry = attachTeamRecord(t, { source: 'dept-team' })
    if (!entry) return
    entry.deptTeams.push(t)
  })

  // Attach worship teams
  worshipTeams.forEach(t => {
    const entry = attachTeamRecord(t, { source: 'worship-team' })
    if (!entry) return
    entry.worshipTeams.push(t)
  })

  // Attach Sunday attendance records (linked from Live Control's "Others" section)
  sundayAttendance.forEach(a => {
    const entry = (a.personId && byId[a.personId]) || (a.visitorId && byVisitorId[a.visitorId])
    if (!entry) return
    entry.sundayAttendance.push(a.date)
  })

  // Visitor-first audit: does this person have a D-Light visitor record at all?
  // Linked via a matched visitor, their PCS entry, or any roster row's visitorId.
  merged.forEach(e => {
    e.hasVisitorRecord = e._visitorIds.length > 0 || !!e.pcs?.visitorId ||
      e.cells.some(c => c.visitorId) || e.deptTeams.some(t => t.visitorId) || e.worshipTeams.some(t => t.visitorId)
  })

  // Sort final merged list by date descending
  merged.sort((a, b) => {
    const da = a.attendedDate ? new Date(a.attendedDate).getTime() : 0
    const db2 = b.attendedDate ? new Date(b.attendedDate).getTime() : 0
    return db2 - da
  })

  return {
    people: merged,
    cellGroups,
    sourceCounts: {
      people: people.length,
      cellMembers: cellMembers.length,
      pcsEntries: pcsEntries.length,
      deptTeams: deptTeams.length,
      worshipTeams: worshipTeams.length,
      visitors: visitors.length,
    },
  }
}

/**
 * Former Worship members whose leaving date was never stamped (`formerSince` — the
 * Worship module's "date moved to Former") get `lastWorshipActivityDate`: the most
 * recent rehearsal they were marked present at. PCS uses it as the end of their
 * Worship tenure instead of "end not recorded". Mutates the given team docs.
 */
async function attachLastWorshipActivity(worshipTeams) {
  const needs = worshipTeams.filter(t => (t.isFormer || t.status === 'former') && !t.formerSince && !t.formerDate)
  if (!needs.length) return
  const departments = [...new Set(needs.map(t => t.department || 'Worship'))]
  const rehearsalsByDept = new Map(await Promise.all(departments.map(async (dept) => [dept, await getWorshipRehearsals(dept).catch(() => [])])))
  needs.forEach(t => {
    const nm = String(t.name || '').trim().toLowerCase()
    let last = ''
    for (const r of rehearsalsByDept.get(t.department || 'Worship') || []) {
      const a = r.attendance?.[t.id]
      const present = a?.present || Object.values(r.attendance || {}).some(x => x?.present && nm && String(x.memberName || '').trim().toLowerCase() === nm)
      const date = String(r.date || '').slice(0, 10)
      if (present && date > last) last = date
    }
    if (last) t.lastWorshipActivityDate = last
  })
}

export async function getMemberProfileWithContext(visitorId, phone, personId, name) {
  if (!db || !visitorId) return null
  const safe = (p) => p.catch(() => null)
  const normalPhone = (phone || '').replace(/\s+/g, '')

  const queries = [
    safe(getMemberProfile(visitorId)),
    safe(getDocs(query(collection(db, 'department_team_members'), where('visitorId', '==', visitorId)))),
    safe(getDocs(query(collection(db, 'worship_team_members'),    where('visitorId', '==', visitorId)))),
    normalPhone ? safe(getDocs(query(collection(db, 'department_team_members'), where('phone', '==', normalPhone)))) : Promise.resolve(null),
    normalPhone ? safe(getDocs(query(collection(db, 'worship_team_members'),    where('phone', '==', normalPhone)))) : Promise.resolve(null),
    safe(getDoc(doc(db, SEC_CORE_COLLECTION, 'director_board'))),
  ]
  const [profile, deptById, worshipById, deptByPhone, worshipByPhone, boardSnap] = await Promise.all(queries)

  // Merge visitorId results + phone results, deduplicate by doc id
  const mergeDocs = (snapA, snapB) => {
    const seen = new Set()
    const out = []
    for (const snap of [snapA, snapB]) {
      if (!snap) continue
      for (const d of snap.docs) {
        if (!seen.has(d.id)) { seen.add(d.id); out.push({ id: d.id, ...d.data() }) }
      }
    }
    return out
  }

  // Find this person's entries in the Sec Core director board
  const boardMembers = boardSnap?.exists() ? (boardSnap.data().members || []) : []
  const nameLower = (name || '').toLowerCase().trim()
  const secCoreRoles = boardMembers.filter(m =>
    (personId && m.personId && m.personId === personId) ||
    (nameLower && m.name?.toLowerCase().trim() === nameLower)
  )

  const worshipTeams = mergeDocs(worshipById, worshipByPhone)
  await attachLastWorshipActivity(worshipTeams)

  return {
    profile:      profile || {},
    deptTeams:    mergeDocs(deptById, deptByPhone),
    worshipTeams,
    secCoreRoles,
  }
}

// ─── PCS Fill Invitations ─────────────────────────────────────────────────────
// Caring Director sends a profile-fill invitation to the Cell Leader of a PCS person.

const PCS_FILL_INVITATIONS = 'pcs_fill_invitations'
const PCS_PROFILE_GRANTS = 'pcs_profile_grants'

export async function sendPCSFillInvitation({ pcsEntryId, visitorId, personName, cellId, cellName, cellLeaderName, sentBy }) {
  if (!db || !pcsEntryId || !cellId) return null
  const ref = await addDoc(collection(db, PCS_FILL_INVITATIONS), {
    pcsEntryId,
    visitorId:       visitorId       || '',
    personName:      personName      || '',
    cellId,
    cellName:        cellName        || '',
    cellLeaderName:  cellLeaderName  || '',
    sentBy:          sentBy          || '',
    sentAt:          Timestamp.now(),
    status:          'pending',
  })
  // Create a write-grant so the cell leader can write to member_profiles/{visitorId}
  if (visitorId) {
    await setDoc(doc(db, PCS_PROFILE_GRANTS, visitorId), {
      cellId,
      grantedAt: Timestamp.now(),
      invitationId: ref.id,
    })
  }
  return ref.id
}

export async function getPCSFillInvitationByEntry(pcsEntryId) {
  if (!db || !pcsEntryId) return null
  // Check for any invitation (pending or completed) for this entry
  const q = query(collection(db, PCS_FILL_INVITATIONS), where('pcsEntryId', '==', pcsEntryId), limit(1))
  const snap = await getDocs(q)
  if (snap.empty) return null
  const d = snap.docs[0]
  const data = d.data()
  return { id: d.id, ...data, sentAt: toDate(data.sentAt), completedAt: toDate(data.completedAt) }
}

// Direct by-id fetch, independent of the viewer's own cellId — used for the To-Do
// List's deep link (?openFillInvite=), which any Cell-department-visible user
// (Director, Founder) can click even though the cell-scoped subscription below only
// ever returns invitations for the *viewer's own* cell (i.e. only ever populated for
// the specific Cell Leader it was addressed to).
export async function getPCSFillInvitationById(id) {
  if (!db || !id) return null
  const snap = await getDoc(doc(db, PCS_FILL_INVITATIONS, id))
  if (!snap.exists()) return null
  const data = snap.data()
  return { id: snap.id, ...data, sentAt: toDate(data.sentAt), completedAt: toDate(data.completedAt) }
}

export function subscribePCSFillInvitationsByCellId(cellId, onChange) {
  if (!db || !cellId) return () => {}
  const q = query(
    collection(db, PCS_FILL_INVITATIONS),
    where('cellId', '==', cellId),
    where('status', '==', 'pending')
  )
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map(d => {
      const data = d.data()
      return { id: d.id, ...data, sentAt: toDate(data.sentAt) }
    }))
  }, () => {})
}

// ─── PCS removal notices (Caring → Cell Leader) ──────────────────────────────
// Written when Caring removes someone from PCS who is on an active cell roster, so
// that cell's leader is told (bell item) and the roster card shows "Removed from
// PCS" with a one-tap "Remove from Cell". status: 'pending' → 'resolved' once the
// leader acts on it (removed / requested removal from the cell).
const PCS_REMOVAL_NOTICES = 'pcs_removal_notices'

export async function createPCSRemovalNotice({ pcsEntryId, visitorId, personName, phone, cellId, cellName, cellMemberId, removedBy }) {
  if (!db || !cellId) return null
  const ref = await addDoc(collection(db, PCS_REMOVAL_NOTICES), {
    pcsEntryId: pcsEntryId || '',
    visitorId: visitorId || '',
    personName: personName || '',
    phone: phone || '',
    cellId,
    cellName: cellName || '',
    cellMemberId: cellMemberId || '',
    removedBy: removedBy || '',
    status: 'pending',
    createdAt: Timestamp.now(),
  })
  return ref.id
}

/** Every notice for one cell (pending + resolved) — the roster tag uses both. */
export function subscribePCSRemovalNoticesByCellId(cellId, onChange) {
  if (!db || !cellId) { onChange([]); return () => {} }
  const q = query(collection(db, PCS_REMOVAL_NOTICES), where('cellId', '==', cellId))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => {
      const data = d.data()
      return { id: d.id, ...data, createdAt: toDate(data.createdAt) }
    }))
  }, (err) => { console.error('subscribePCSRemovalNoticesByCellId:', err); onChange([]) })
}

export async function resolvePCSRemovalNotice(id, resolvedBy = '') {
  if (!db || !id) return
  await updateDoc(doc(db, PCS_REMOVAL_NOTICES, id), {
    status: 'resolved',
    resolvedBy: resolvedBy || '',
    resolvedAt: Timestamp.now(),
  })
}

export async function completePCSFillInvitation(id, filledBy = '', visitorId = '') {
  if (!db || !id) return
  await updateDoc(doc(db, PCS_FILL_INVITATIONS, id), {
    status:      'completed',
    completedAt: Timestamp.now(),
    filledBy,
  })
  // Revoke the write-grant so the cell leader can no longer write to member_profiles
  if (visitorId) {
    await deleteDoc(doc(db, PCS_PROFILE_GRANTS, visitorId))
  }
}

// ─── Cell Report Reminders (Director → Cell Leader, in-app) ───────────────────
const CELL_REPORT_REMINDERS = 'cell_report_reminders'

export async function createCellReportReminder({ cellId, cellName, expectedDate, leaderName, sentBy, sentByName }) {
  if (!db || !cellId) return null
  const ref = await addDoc(collection(db, CELL_REPORT_REMINDERS), {
    cellId,
    cellName:     cellName     || '',
    expectedDate: expectedDate || '',
    leaderName:   leaderName   || '',
    sentBy:       sentBy       || '',
    sentByName:   sentByName   || '',
    sentAt:       Timestamp.now(),
    status:       'unread',
  })
  return ref.id
}

export function subscribeCellReportRemindersByCellId(cellId, onChange) {
  if (!db || !cellId) return () => {}
  const q = query(
    collection(db, CELL_REPORT_REMINDERS),
    where('cellId', '==', cellId),
    where('status', '==', 'unread')
  )
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map(d => {
      const data = d.data()
      return { id: d.id, ...data, sentAt: toDate(data.sentAt) }
    }))
  }, () => {})
}

export async function dismissCellReportReminder(id) {
  if (!db || !id) return
  await updateDoc(doc(db, CELL_REPORT_REMINDERS, id), { status: 'read', readAt: Timestamp.now() })
}

// ─── PCS Add Notifications (Cell → Caring) ────────────────────────────────────
const PCS_ADD_NOTIFICATIONS = 'pcs_add_notifications'

export async function createPCSAddNotification({ visitorId, memberName, memberPhone, cellId, cellName, sentBy, sentByName }) {
  if (!db) return
  return addDoc(collection(db, PCS_ADD_NOTIFICATIONS), {
    visitorId:   visitorId   || '',
    memberName:  memberName  || '',
    memberPhone: memberPhone || '',
    cellId:      cellId      || '',
    cellName:    cellName    || '',
    sentBy:      sentBy      || '',
    sentByName:  sentByName  || '',
    sentAt:      Timestamp.now(),
    status:      'pending',
  })
}

export function subscribePCSAddNotifications(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, PCS_ADD_NOTIFICATIONS), where('status', '==', 'pending'))
  return onSnapshot(q, snap => onChange(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => {})
}

export async function completePCSAddNotification(id) {
  if (!db || !id) return
  await updateDoc(doc(db, PCS_ADD_NOTIFICATIONS, id), { status: 'added', completedAt: Timestamp.now() })
}

export async function dismissPCSAddNotification(id) {
  if (!db || !id) return
  await updateDoc(doc(db, PCS_ADD_NOTIFICATIONS, id), { status: 'dismissed' })
}

// Records that Caring asked D-Light to register this person — the notification stays
// 'pending' (still shown, still actionable) until they're actually added to PCS; this
// only flips the status message shown in the meantime.
export async function markPCSAddNotificationForwarded(id) {
  if (!db || !id) return
  await updateDoc(doc(db, PCS_ADD_NOTIFICATIONS, id), { forwardedToDLight: true, forwardedAt: Timestamp.now() })
}

// ─── Cell Leader Notes to Director (Cell Leader → Cell Director, per-member) ──
const CELL_LEADER_DIRECTOR_NOTES = 'cell_leader_director_notes'

export async function createCellLeaderDirectorNote({ cellId, cellName, memberId, memberName, memberPhone, tags, message, sentBy, sentByName }) {
  if (!db) return null
  const ref = await addDoc(collection(db, CELL_LEADER_DIRECTOR_NOTES), {
    cellId:      cellId      || '',
    cellName:    cellName    || '',
    memberId:    memberId    || '',
    memberName:  memberName  || '',
    memberPhone: memberPhone || '',
    tags:        Array.isArray(tags) ? tags : [],
    message:     String(message || '').trim(),
    sentBy:      sentBy      || '',
    sentByName:  sentByName  || '',
    sentAt:      Timestamp.now(),
    status:      'unread',
  })
  return ref.id
}

export function subscribeCellLeaderDirectorNotes(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, CELL_LEADER_DIRECTOR_NOTES), where('status', '==', 'unread'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => {
      const data = d.data()
      return { id: d.id, ...data, sentAt: toDate(data.sentAt) }
    }))
  }, () => {})
}

export async function markCellLeaderDirectorNoteRead(id) {
  if (!db || !id) return
  await updateDoc(doc(db, CELL_LEADER_DIRECTOR_NOTES, id), { status: 'read', readAt: Timestamp.now() })
}

// ─── Cell Visitor Proposals (Cell → D-Light) ──────────────────────────────────
const CELL_VISITOR_PROPOSALS = 'cell_visitor_proposals'

export async function createCellVisitorProposal({ visitorName, phone, cellId, cellName, reportId, reportDate, sentBy, sentByName }) {
  if (!db) return
  return addDoc(collection(db, CELL_VISITOR_PROPOSALS), {
    visitorName:  visitorName  || '',
    phone:        phone        || '',
    cellId:       cellId       || '',
    cellName:     cellName     || '',
    reportId:     reportId     || '',
    reportDate:   reportDate   || '',
    sentBy:       sentBy       || '',
    sentByName:   sentByName   || '',
    status:       'pending',
    createdAt:    Timestamp.now(),
  })
}

export function subscribeCellVisitorProposals(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, CELL_VISITOR_PROPOSALS), where('status', '==', 'pending'))
  return onSnapshot(q, snap => onChange(snap.docs.map(d => ({ id: d.id, ...d.data() }))), () => {})
}

export async function completeCellVisitorProposal(id) {
  if (!db || !id) return
  await updateDoc(doc(db, CELL_VISITOR_PROPOSALS, id), { status: 'completed', completedAt: Timestamp.now() })
}

export async function dismissCellVisitorProposal(id) {
  if (!db || !id) return
  await updateDoc(doc(db, CELL_VISITOR_PROPOSALS, id), { status: 'dismissed' })
}

export async function getCellVisitorProposalsByReport(reportId) {
  if (!db || !reportId) return []
  const q = query(collection(db, CELL_VISITOR_PROPOSALS), where('reportId', '==', reportId))
  const snap = await getDocs(q)
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
}

// ─── Direct Messaging ───────────────────────────────────────────────────────
// Lightweight 1-to-1 chat between any two signed-in users. `user_directory` is a
// denormalized, publicly-readable subset of `users` (name/email/role/department —
// no phone/membershipNumber) so any user can search for who to message without
// the /users read restriction getting in the way. See firestore.rules.

const USER_DIRECTORY = 'user_directory'
const CONVERSATIONS = 'conversations'

export async function upsertUserDirectoryEntry(uid, { name, email, role, department, departments, status, cellId, cellGroup, isCellLeader, deptHeadOf } = {}) {
  if (!db || !uid) return
  await setDoc(doc(db, USER_DIRECTORY, uid), {
    uid,
    name: name || '',
    email: (email || '').toLowerCase(),
    role: role || '',
    department: department || '',
    departments: Array.isArray(departments) ? departments : [],
    status: status || 'active',
    // Cell link, so a cell group's leader can be found for workspace notifications.
    cellId: cellId || '',
    cellGroup: cellGroup || '',
    isCellLeader: !!isCellLeader,
    // Departments this user is Director/Coordinator of — lets the Finance Assistant
    // see who hasn't filed a month's expenses without reading /users.
    deptHeadOf: Array.isArray(deptHeadOf) ? deptHeadOf : [],
    updatedAt: Timestamp.now(),
  }, { merge: true })
}

export async function getDeptHeadsFromDirectory() {
  if (!db) return []
  const snap = await getDocs(collection(db, USER_DIRECTORY))
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((u) => (u.status || 'active') === 'active' && Array.isArray(u.deptHeadOf) && u.deptHeadOf.length)
}

// ─── Finance expense filing reminders ───────────────────────────────────────
// Finance Assistant → department Director/Coordinator: "please file your
// expenses for <month> before the 5th of the next month". Shown in the
// recipient's bell until dismissed, or until the department files an expense
// for that month (resolveFinanceExpenseReminders, called from DeptExpenseTab).
const FINANCE_EXPENSE_REMINDERS = 'finance_expense_reminders'

export async function sendFinanceExpenseReminders(reminders, sentBy) {
  const batch = writeBatch(db)
  reminders.forEach((r) => {
    batch.set(doc(db, FINANCE_EXPENSE_REMINDERS, `${r.month}_${r.toUid}_${r.department}`.replace(/\//g, '-')), {
      ...r,
      resolved: false,
      sentBy: sentBy || '',
      sentAt: Timestamp.now(),
    })
  })
  await batch.commit()
}

export async function getFinanceExpenseRemindersForMonth(month) {
  if (!db || !month) return []
  const snap = await getDocs(query(collection(db, FINANCE_EXPENSE_REMINDERS), where('month', '==', month)))
  return snap.docs.map((d) => ({ id: d.id, ...d.data(), sentAt: toDate(d.data().sentAt) }))
}

export function subscribeMyFinanceExpenseReminders(uid, onChange) {
  if (!db || !uid) return () => {}
  const q = query(collection(db, FINANCE_EXPENSE_REMINDERS), where('toUid', '==', uid))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs
      .map((d) => ({ id: d.id, ...d.data(), sentAt: toDate(d.data().sentAt) }))
      .filter((r) => !r.resolved))
  }, () => onChange([]))
}

// ─── Late expense-entry unlocks ─────────────────────────────────────────────
// After the 5th of the following month a department can no longer enter that
// month's expenses (utils/financeEntryLock.js) unless the Accounts Director
// unlocks it for one named Director/Coordinator. Doc id `${month}_${toUid}_${department}`.
const FINANCE_ENTRY_UNLOCKS = 'finance_entry_unlocks'

export async function setFinanceEntryUnlock({ month, monthLabel, department, toUid, toName }, active, by) {
  await setDoc(doc(db, FINANCE_ENTRY_UNLOCKS, `${month}_${toUid}_${department}`.replace(/\//g, '-')), {
    month,
    monthLabel: monthLabel || '',
    department,
    toUid,
    toName: toName || '',
    active: !!active,
    ...(active
      ? { unlockedBy: by || '', unlockedAt: Timestamp.now() }
      : { completed: true, lockedBy: by || '', lockedAt: serverTimestamp() }),
  }, { merge: true })
}

export async function getFinanceEntryUnlocksForMonth(month) {
  if (!db || !month) return []
  const snap = await getDocs(query(collection(db, FINANCE_ENTRY_UNLOCKS), where('month', '==', month)))
  return snap.docs.map((d) => ({ id: d.id, ...d.data(), unlockedAt: toDate(d.data().unlockedAt) }))
}

export function subscribeMyFinanceEntryUnlocks(uid, onChange) {
  if (!db || !uid) return () => {}
  const q = query(collection(db, FINANCE_ENTRY_UNLOCKS), where('toUid', '==', uid))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs
      .map((d) => ({ id: d.id, ...d.data(), unlockedAt: toDate(d.data().unlockedAt) }))
      .filter((u) => u.active))
  }, () => onChange([]))
}

// ─── Accounts Director → Founder unlock requests ────────────────────────────
// The Accounts Director asks the Founder to reopen a locked month; the Founder
// approves (unlocking for N days) or declines from My Workspace / Month locks.
const FINANCE_UNLOCK_REQUESTS = 'finance_unlock_requests'

export async function createFinanceUnlockRequest({ month, monthLabel, type = 'expense', reason, by, uid }) {
  await addDoc(collection(db, FINANCE_UNLOCK_REQUESTS), {
    month,
    type,
    monthLabel: monthLabel || '',
    reason: reason || '',
    requestedBy: by || '',
    requestedByUid: uid || '',
    status: 'pending',
    createdAt: Timestamp.now(),
  })
}

export function subscribePendingFinanceUnlockRequests(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, FINANCE_UNLOCK_REQUESTS), where('status', '==', 'pending'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs
      .map((d) => ({ id: d.id, ...d.data(), createdAt: toDate(d.data().createdAt) }))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)))
  }, () => onChange([]))
}

export async function approveFinanceUnlockRequest(request, days, by) {
  await setFinanceMonthUnlock(request.month, days, by, request.type || 'expense')
  await updateDoc(doc(db, FINANCE_UNLOCK_REQUESTS, request.id), {
    status: 'approved', approvedDays: days, decidedBy: by || '', decidedAt: Timestamp.now(),
  })
}

export async function declineFinanceUnlockRequest(id, by) {
  await updateDoc(doc(db, FINANCE_UNLOCK_REQUESTS, id), {
    status: 'declined', decidedBy: by || '', decidedAt: Timestamp.now(),
  })
}

// ─── Disputed expenses + Accounts follow-ups ────────────────────────────────
// A bill the department disapproved (status 'disapproved') or rejected
// (deptConfirmation 'rejected') is escalated to the Accounts Director's My
// Workspace ribbon. The Director can follow up any number of times
// (finance_expense_followups/{expenseId}) until the department approves it or
// Accounts removes it — both clear the follow-up doc.
const FINANCE_EXPENSE_FOLLOWUPS = 'finance_expense_followups'

export function subscribeDisputedExpenses(onChange) {
  if (!db) return () => {}
  const results = { disapproved: [], rejected: [] }
  const emit = () => {
    const byId = new Map([...results.disapproved, ...results.rejected].map((e) => [e.id, e]))
    onChange([...byId.values()].sort((a, b) => (b.date || 0) - (a.date || 0)))
  }
  const toRows = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data(), date: toDate(d.data().date) }))
  const unsubA = onSnapshot(query(collection(db, 'finance_expense'), where('status', '==', 'disapproved')),
    (snap) => { results.disapproved = toRows(snap); emit() }, () => {})
  const unsubB = onSnapshot(query(collection(db, 'finance_expense'), where('deptConfirmation', '==', 'rejected')),
    (snap) => { results.rejected = toRows(snap); emit() }, () => {})
  return () => { unsubA(); unsubB() }
}

export function subscribeExpenseFollowUps(onChange) {
  if (!db) return () => {}
  return onSnapshot(collection(db, FINANCE_EXPENSE_FOLLOWUPS), (snap) => {
    const out = {}
    snap.docs.forEach((d) => {
      const data = d.data()
      out[d.id] = { id: d.id, ...data, lastAt: toDate(data.lastAt) }
    })
    onChange(out)
  }, () => onChange({}))
}

export async function sendExpenseFollowUp(expense, note, by) {
  const at = Timestamp.now()
  await setDoc(doc(db, FINANCE_EXPENSE_FOLLOWUPS, expense.id), {
    expenseId: expense.id,
    department: expense.department || '',
    item: expense.item || '',
    amount: Number(expense.amount) || 0,
    date: expense.date instanceof Date ? Timestamp.fromDate(expense.date) : null,
    count: increment(1),
    lastAt: at,
    lastBy: by || '',
    lastNote: note || '',
    history: arrayUnion({ at, by: by || '', note: note || '' }),
  }, { merge: true })
}

export async function clearExpenseFollowUp(expenseId) {
  if (!db || !expenseId) return
  await deleteDoc(doc(db, FINANCE_EXPENSE_FOLLOWUPS, expenseId))
}

// ─── Founder's finance-month unlocks ────────────────────────────────────────
// After the 10th of the following month a month's expenses lock for the whole
// finance team (utils/financeEntryLock.js + firestore.rules). The Founder can
// reopen it for N days, any number of times. Doc id = 'yyyy-MM'.
const FINANCE_MONTH_UNLOCKS = 'finance_month_unlocks'

// One doc per month ever reopened — small enough to watch whole.
export function subscribeFinanceMonthUnlocks(onChange) {
  if (!db) { onChange({}); return () => {} }
  return onSnapshot(collection(db, FINANCE_MONTH_UNLOCKS), (snap) => {
    const out = {}
    // Keyed by doc id: 'yyyy-MM' (expense) / 'income_yyyy-MM' — see unlockDocId().
    snap.docs.forEach((d) => {
      const data = d.data()
      out[d.id] = { ...data, unlockedUntil: toDate(data.unlockedUntil), unlockedAt: toDate(data.unlockedAt) }
    })
    onChange(out)
  }, () => onChange({}))
}

export async function setFinanceMonthUnlock(month, days, by, type = 'expense') {
  // Locking (days 0 — "Mark entry completed" / Lock now) uses the server clock so
  // firestore.rules can let the finance team re-lock but never extend an unlock.
  const ref = doc(db, FINANCE_MONTH_UNLOCKS, unlockDocId(type, month))
  if (days > 0) {
    await setDoc(ref, {
      month,
      type,
      unlockedUntil: Timestamp.fromDate(new Date(Date.now() + days * 24 * 60 * 60 * 1000)),
      unlockedBy: by || '',
      unlockedAt: Timestamp.now(),
      unlockDays: days,
      unlockCount: increment(1),
    }, { merge: true })
    return
  }
  // "Entry completed": `completed: true` is what firestore.rules require from the
  // finance team and what the Months Closed progress / ✓ Completed badge read.
  // month/type only go on a new doc — an older doc without `type` would otherwise
  // make the update touch a key the finance team's rule doesn't allow.
  const exists = (await getDoc(ref)).exists()
  await setDoc(ref, {
    ...(exists ? {} : { month, type }),
    unlockedUntil: serverTimestamp(),
    completed: true,
    lockedBy: by || '',
    lockedAt: Timestamp.now(),
  }, { merge: true })
}

export async function resolveFinanceExpenseReminders(department, month) {
  if (!db || !department || !month) return
  const snap = await getDocs(query(collection(db, FINANCE_EXPENSE_REMINDERS), where('month', '==', month)))
  const variants = departmentNameVariants(department)
  const open = snap.docs.filter((d) => !d.data().resolved && variants.includes(d.data().department))
  if (!open.length) return
  const batch = writeBatch(db)
  open.forEach((d) => batch.update(d.ref, { resolved: true, resolvedAt: Timestamp.now() }))
  await batch.commit()
}

/** { email(lowercase) → display name } for the given emails, read from user_directory. */
export async function getUserDirectoryNamesByEmail(emails = []) {
  const list = Array.from(new Set(emails.map((e) => String(e || '').trim().toLowerCase()).filter((e) => e.includes('@'))))
  if (!db || !list.length) return {}
  const out = {}
  for (let i = 0; i < list.length; i += 30) {
    const snap = await getDocs(query(collection(db, USER_DIRECTORY), where('email', 'in', list.slice(i, i + 30))))
    snap.docs.forEach((d) => {
      const data = d.data()
      if (data.email && data.name) out[String(data.email).toLowerCase()] = data.name
    })
  }
  return out
}

export function subscribeUserDirectory(onChange) {
  if (!db) return () => {}
  return onSnapshot(collection(db, USER_DIRECTORY), (snap) => {
    onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
  }, () => {})
}

// Backfills user_directory from the full `users` collection. Only succeeds for
// callers with Firestore-level full access (Founder — see isFullAccess() in
// firestore.rules); getAllUsers() throws permission-denied for everyone else,
// which callers should catch and ignore. Used to auto-populate the directory
// (on Founder login, and again defensively when the "new message" picker is
// opened) so the search list isn't stuck empty just because `user_directory`
// hasn't caught up with `users` yet. Returns the synced rows for callers that
// want to render them immediately without waiting on the user_directory listener.
export async function syncAllUsersToDirectory() {
  if (!db || !functions) return []
  // Runs server-side via Admin SDK (Cloud Function), so it works for any signed-in
  // caller — including Cell Leaders/Directors who can't list the full `users`
  // collection themselves under firestore.rules. See functions/index.js.
  await httpsCallable(functions, 'syncUserDirectory')()
  const snap = await getDocs(collection(db, USER_DIRECTORY))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

function directConversationId(uidA, uidB) {
  return [uidA, uidB].sort().join('_')
}

export async function getOrCreateDirectConversation(uidA, nameA, uidB, nameB) {
  if (!db || !uidA || !uidB) return null
  const conversationId = directConversationId(uidA, uidB)
  await setDoc(doc(db, CONVERSATIONS, conversationId), {
    participantIds: [uidA, uidB],
    participantNames: { [uidA]: nameA || '', [uidB]: nameB || '' },
    unreadCounts: { [uidA]: 0, [uidB]: 0 },
    createdAt: Timestamp.now(),
  }, { merge: true })
  return conversationId
}

export function subscribeUserConversations(uid, onChange) {
  if (!db || !uid) return () => {}
  const q = query(collection(db, CONVERSATIONS), where('participantIds', 'array-contains', uid))
  return onSnapshot(q, (snap) => {
    const rows = snap.docs.map((d) => {
      const data = d.data()
      return { id: d.id, ...data, lastMessageAt: toDate(data.lastMessageAt) }
    })
    rows.sort((a, b) => (b.lastMessageAt?.getTime?.() || 0) - (a.lastMessageAt?.getTime?.() || 0))
    onChange(rows)
  }, () => {})
}

export function subscribeConversationMessages(conversationId, onChange) {
  if (!db || !conversationId) return () => {}
  const q = query(collection(db, CONVERSATIONS, conversationId, 'messages'), orderBy('createdAt', 'asc'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => {
      const data = d.data()
      return { id: d.id, ...data, createdAt: toDate(data.createdAt) }
    }))
  }, () => {})
}

export async function sendDirectMessage(conversationId, { senderId, senderName, text }) {
  if (!db || !conversationId || !senderId || !text?.trim()) return
  const convoRef = doc(db, CONVERSATIONS, conversationId)
  const convoSnap = await getDoc(convoRef)
  const participantIds = convoSnap.exists() ? (convoSnap.data().participantIds || []) : []
  const otherId = participantIds.find((id) => id !== senderId)

  await addDoc(collection(db, CONVERSATIONS, conversationId, 'messages'), {
    senderId,
    senderName: senderName || '',
    text: text.trim(),
    createdAt: Timestamp.now(),
  })

  const update = {
    lastMessageText: text.trim(),
    lastMessageAt: Timestamp.now(),
    lastMessageSenderId: senderId,
  }
  if (otherId) update[`unreadCounts.${otherId}`] = increment(1)
  await updateDoc(convoRef, update)
}

export async function markConversationRead(conversationId, uid) {
  if (!db || !conversationId || !uid) return
  await updateDoc(doc(db, CONVERSATIONS, conversationId), { [`unreadCounts.${uid}`]: 0 })
}

// ─── Dismissed Notifications (per-user "Ignore" on the bell dropdown) ─────────
// Notifications are synthesized client-side from several source collections
// (pcs_fill_invitations, cell visitor proposals, D-Light consult tasks). Dismissing
// one from the bell must not touch that underlying business record — it only hides
// the alert from this user's own feed, so this is a small independent overlay collection.
const DISMISSED_NOTIFICATIONS = 'dismissed_notifications'

export async function dismissNotification(uid, notificationId) {
  if (!db || !uid || !notificationId) return
  await setDoc(doc(db, DISMISSED_NOTIFICATIONS, `${uid}_${notificationId}`), {
    uid,
    notificationId,
    dismissedAt: Timestamp.now(),
  })
}

export function subscribeDismissedNotificationIds(uid, onChange) {
  if (!db || !uid) return () => {}
  const q = query(collection(db, DISMISSED_NOTIFICATIONS), where('uid', '==', uid))
  return onSnapshot(q, (snap) => {
    onChange(new Set(snap.docs.map((d) => d.data().notificationId)))
  }, () => {})
}

// Per-user "already added to To-Do" flag — separate from dismissal. Adding a
// notification to the To-Do list does NOT remove it from the bell (only Ignore does);
// this just persists which ones already have a task so the button can permanently
// switch to a disabled "✓ Added" state (survives dropdown close/reopen and reload,
// and prevents creating duplicate task docs from repeated clicks).
const NOTIFICATION_TODO_ADDITIONS = 'notification_todo_additions'

export async function markNotificationAddedToTodo(uid, notificationId) {
  if (!db || !uid || !notificationId) return
  await setDoc(doc(db, NOTIFICATION_TODO_ADDITIONS, `${uid}_${notificationId}`), {
    uid,
    notificationId,
    addedAt: Timestamp.now(),
  })
}

export function subscribeNotificationTodoAdditionIds(uid, onChange) {
  if (!db || !uid) return () => {}
  const q = query(collection(db, NOTIFICATION_TODO_ADDITIONS), where('uid', '==', uid))
  return onSnapshot(q, (snap) => {
    onChange(new Set(snap.docs.map((d) => d.data().notificationId)))
  }, () => {})
}

// ─── Cell Director Cockpit: "Unassigned" card dismissal ───────────────────────
// The Sunday-attendance-derived Unassigned cards have no task/member doc of their
// own — they're just a name diffed out of Sunday attendance vs. cell rosters — so
// dismissing one needs its own small durable record, shared across all Cell
// Directors (doc id = normalized lowercase name).
const CELL_UNASSIGNED_DISMISSALS = 'cell_unassigned_dismissals'

export async function dismissUnassignedPerson(nameKey, dismissedBy = '') {
  if (!db || !nameKey) return
  await setDoc(doc(db, CELL_UNASSIGNED_DISMISSALS, nameKey), {
    nameKey,
    dismissedBy,
    dismissedAt: Timestamp.now(),
  })
}

/** Undo a dismissUnassignedPerson() call — removes the durable dismissal record. */
export async function undismissUnassignedPerson(nameKey) {
  if (!db || !nameKey) return
  await deleteDoc(doc(db, CELL_UNASSIGNED_DISMISSALS, nameKey))
}

export function subscribeCellUnassignedDismissals(onChange) {
  if (!db) return () => {}
  return onSnapshot(collection(db, CELL_UNASSIGNED_DISMISSALS), (snap) => {
    onChange(new Set(snap.docs.map((d) => d.id)))
  }, () => {})
}

// ─── Founder Worklist Sheet ─────────────────────────────────────────────────
// Digitized version of the Founder's handwritten Worklist Sheet: each doc is one
// "page" of up to WORKLIST_ROWS_PER_SHEET rows (No/Date/Work/RMRK). Pages fill
// automatically — see the auto-page-creation effect in WorklistSheet.jsx — so
// there's no manual "add page" step. Shared across all Founder accounts — not
// per-user. See docs/superpowers/specs/2026-08-20-founder-worklist-sheet-design.md
// for the full design.
const WORKLIST_SHEETS = 'worklist_sheets'
export const WORKLIST_ROWS_PER_SHEET = 30

function makeWorklistRows() {
  return Array.from({ length: WORKLIST_ROWS_PER_SHEET }, (_, i) => ({
    no: i + 1,
    date: '',
    work: '',
    doneDate: '',
    department: '',
  }))
}

export function subscribeWorklistSheets(onChange) {
  if (!db) return () => {}
  const q = query(collection(db, WORKLIST_SHEETS), orderBy('order'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
  }, () => {})
}

export async function createWorklistSheet(order, label) {
  const ref = await addDoc(collection(db, WORKLIST_SHEETS), {
    order,
    label,
    rows: makeWorklistRows(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  return ref.id
}

// Firestore's dotted-path update syntax (`updateDoc(ref, {'a.b.c': v})`) only descends
// through nested MAPS — it can't index into an array element. `rows` is an array, so a
// path like `rows.5.work` doesn't reach into it; Firestore instead writes a literal map
// key named "5" onto the `rows` field, silently turning it from an array into a map and
// breaking every reader that expects `rows.forEach` to exist. The fix is a normal
// read-modify-write on the whole `rows` array — callers pass the current `rows` array
// (already in hand from the live subscription) and get back the array with one row
// replaced, which is then written back as a single whole-array field.
function replaceWorklistRow(rows, rowIndex, updateRow) {
  return rows.map((row, ri) => (ri !== rowIndex ? row : updateRow(row)))
}

export async function updateWorklistCell(sheetId, rows, rowIndex, field, value) {
  const newRows = replaceWorklistRow(rows, rowIndex, (row) => ({ ...row, [field]: value }))
  await updateDoc(doc(db, WORKLIST_SHEETS, sheetId), { rows: newRows, updatedAt: serverTimestamp() })
}

// A row's Date column is its entry date, not something the Founder should have to fill
// in by hand every time — so the first time Work is typed into a still-blank row, Date
// auto-populates with today. `hadDate` tells us whether the row already carried a Date
// (manually entered or previously auto-set) so re-editing Work never overwrites it.
export async function updateWorklistWork(sheetId, rows, rowIndex, work, hadDate) {
  const newRows = replaceWorklistRow(rows, rowIndex, (row) => ({
    ...row,
    work,
    date: work && !hadDate ? new Date().toISOString().slice(0, 10) : row.date,
  }))
  await updateDoc(doc(db, WORKLIST_SHEETS, sheetId), { rows: newRows, updatedAt: serverTimestamp() })
}

export async function clearWorklistRow(sheetId, rows, rowIndex) {
  const newRows = replaceWorklistRow(rows, rowIndex, (row) => ({ no: row.no, date: '', work: '', doneDate: '', department: '' }))
  await updateDoc(doc(db, WORKLIST_SHEETS, sheetId), { rows: newRows, updatedAt: serverTimestamp() })
}

export async function deleteWorklistSheet(sheetId) {
  await deleteDoc(doc(db, WORKLIST_SHEETS, sheetId))
}

// Repairs a sheet whose `rows` field was corrupted by the old dot-path array-update bug
// (see replaceWorklistRow above), or that still carries the old blocks[4]x10 shape from
// before rows were flattened — overwrites it with a fresh, empty skeleton.
export async function resetWorklistSheetRows(sheetId) {
  await updateDoc(doc(db, WORKLIST_SHEETS, sheetId), {
    rows: makeWorklistRows(),
    updatedAt: serverTimestamp(),
  })
}

// ── RFF (school program) ────────────────────────────────────────────────────
// Two collections, deliberately not shared with any other department's data —
// see docs/superpowers/specs/2026-08-26-rff-department-design.md. Kept
// self-contained so a future standalone RFF app can be connected to this data
// without untangling it from the rest of the church's records.

const RFF_PROGRAMS_COLLECTION = 'rff_programs'
const RFF_STUDENTS_COLLECTION = 'rff_students'

export async function getRFFPrograms() {
  if (!db) return []
  const snap = await getDocs(query(collection(db, RFF_PROGRAMS_COLLECTION), orderBy('name')))
  return snap.docs.map((d) => ({ id: d.id, name: String(d.data().name || '') }))
}

export async function createRFFProgram(name) {
  if (!db || !name) return null
  const ref = await addDoc(collection(db, RFF_PROGRAMS_COLLECTION), {
    name: String(name).trim(),
    createdAt: serverTimestamp(),
  })
  return ref.id
}

export async function updateRFFProgram(id, name) {
  if (!db || !id) return
  await updateDoc(doc(db, RFF_PROGRAMS_COLLECTION, id), { name: String(name || '').trim() })
}

export async function deleteRFFProgram(id) {
  if (!db || !id) return
  await deleteDoc(doc(db, RFF_PROGRAMS_COLLECTION, id))
}

// Field mapping for this project's RFF docs. The standalone RFF app's docs are
// mapped server-side by rffMapProgram/rffMapStudent in functions/index.js.
function mapRFFProgram(d) {
  return { id: d.id, name: String(d.data().name || '') }
}

function mapRFFStudent(d) {
  const data = d.data()
  return {
    id: d.id,
    ...data,
    feeAmount: Number(data.feeAmount) || 0,
    feePaid: !!data.feePaid,
    admissionDate: toDate(data.admissionDate),
    feePaidDate: toDate(data.feePaidDate),
  }
}

// This project's own RFF collections (the standalone RFF app is read through
// the getRFFData Cloud Function instead). `callback` also receives the
// snapshot metadata so the UI can tell a server-confirmed sync from a cache read.
export function listenRFFPrograms(callback, onError) {
  const q = query(collection(db, RFF_PROGRAMS_COLLECTION), orderBy('name'))
  return onSnapshot(q, { includeMetadataChanges: true }, snap => callback(snap.docs.map(mapRFFProgram), snap.metadata), onError)
}

export function listenRFFStudents(callback, onError) {
  const q = query(collection(db, RFF_STUDENTS_COLLECTION), orderBy('name'))
  return onSnapshot(q, { includeMetadataChanges: true }, snap => callback(snap.docs.map(mapRFFStudent), snap.metadata), onError)
}

/** One-shot server read of both RFF collections (the manual "Refresh"). */
export async function fetchRFFFromServer() {
  const [p, st] = await Promise.all([
    getDocsFromServer(query(collection(db, RFF_PROGRAMS_COLLECTION), orderBy('name'))),
    getDocsFromServer(query(collection(db, RFF_STUDENTS_COLLECTION), orderBy('name'))),
  ])
  return { programs: p.docs.map(mapRFFProgram), students: st.docs.map(mapRFFStudent) }
}

export async function createRFFStudent(data) {
  const ref = await addDoc(collection(db, RFF_STUDENTS_COLLECTION), {
    name: data.name || '',
    programId: data.programId || '',
    ageOrClass: data.ageOrClass || '',
    guardianName: data.guardianName || '',
    guardianPhone: data.guardianPhone || '',
    admissionDate: data.admissionDate ? Timestamp.fromDate(new Date(data.admissionDate)) : null,
    feeAmount: Number(data.feeAmount) || 0,
    feePaid: !!data.feePaid,
    feePaidDate: data.feePaid && data.feePaidDate ? Timestamp.fromDate(new Date(data.feePaidDate)) : null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  return ref.id
}

export async function updateRFFStudent(id, data) {
  await updateDoc(doc(db, RFF_STUDENTS_COLLECTION, id), {
    name: data.name || '',
    programId: data.programId || '',
    ageOrClass: data.ageOrClass || '',
    guardianName: data.guardianName || '',
    guardianPhone: data.guardianPhone || '',
    admissionDate: data.admissionDate ? Timestamp.fromDate(new Date(data.admissionDate)) : null,
    feeAmount: Number(data.feeAmount) || 0,
    feePaid: !!data.feePaid,
    feePaidDate: data.feePaid && data.feePaidDate ? Timestamp.fromDate(new Date(data.feePaidDate)) : null,
    updatedAt: serverTimestamp(),
  })
}

export async function deleteRFFStudent(id) {
  await deleteDoc(doc(db, RFF_STUDENTS_COLLECTION, id))
}

// ── Founder File Manager (office file registry) ─────────────────────────────
// Digitized version of the church office's physical project-file tracking log:
// each doc is one file record (SL No / name / status / closing date) with an
// append-only activity ledger that prints as the file's cover sheet. See
// docs/superpowers/specs/2026-08-26-file-manager-design.md.
const PROJECT_FILES = 'project_files'

// `onChange` is guaranteed to fire at least once — with `[]` if Firestore isn't
// configured or the listener errors (e.g. a permission-denied because the
// project_files rules block hasn't been deployed yet) — so a caller's `loading`
// flag can never hang forever waiting on a callback that never comes. The error
// itself is still surfaced via console.error and the optional `onError`, rather
// than swallowed, so a rules gap like that is visible instead of just "stuck".
export function subscribeProjectFiles(onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, PROJECT_FILES), orderBy('createdAt', 'desc'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
  }, (err) => {
    console.error('subscribeProjectFiles failed:', err)
    onChange([])
    onError?.(err)
  })
}

export async function createProjectFile(data, createdBy) {
  const ref = await addDoc(collection(db, PROJECT_FILES), {
    slNo: data.slNo || '',
    fileName: data.fileName || '',
    remarks: data.remarks || 'Active',
    closingDate: data.closingDate || null,
    activities: [],
    createdAt: serverTimestamp(),
    createdBy: createdBy || null,
    updatedAt: serverTimestamp(),
  })
  return ref.id
}

export async function updateProjectFile(id, data) {
  await updateDoc(doc(db, PROJECT_FILES, id), {
    slNo: data.slNo || '',
    fileName: data.fileName || '',
    remarks: data.remarks || 'Active',
    closingDate: data.closingDate || null,
    updatedAt: serverTimestamp(),
  })
}

// Whole-array read-modify-write, same reasoning as replaceWorklistRow above —
// Firestore's dotted-path update can't append into an array field safely, so
// callers pass the doc's current `activities` array (already in hand from the
// live subscription) and this writes it back with the new entry appended.
// Targeted status change from the File Detail view — a partial update, so it
// never rewrites slNo / fileName. `extra` lets the caller also set closingDate
// (e.g. auto-fill "today" when a file is marked Project Completed).
export async function setProjectFileRemarks(id, remarks, extra = {}) {
  await updateDoc(doc(db, PROJECT_FILES, id), {
    remarks,
    ...extra,
    updatedAt: serverTimestamp(),
  })
}

export async function addProjectFileActivity(id, activities, entry) {
  await updateDoc(doc(db, PROJECT_FILES, id), {
    activities: [...(activities || []), entry],
    updatedAt: serverTimestamp(),
  })
}

export async function deleteProjectFile(id) {
  await deleteDoc(doc(db, PROJECT_FILES, id))
}

// Bulk-create from an imported Excel sheet (digitizing the office's existing
// paper/spreadsheet ledger) — same sequential add-with-per-row-error-count
// pattern as bulkAddDlightMembers, so one bad row doesn't abort the rest.
export async function bulkCreateProjectFiles(rows, createdBy) {
  if (!db || !rows?.length) return { imported: 0, failed: 0 }
  let imported = 0
  let failed = 0
  for (const row of rows) {
    try {
      await addDoc(collection(db, PROJECT_FILES), {
        slNo: String(row.slNo || '').trim(),
        fileName: String(row.fileName || '').trim(),
        remarks: row.remarks || 'Active',
        closingDate: row.closingDate || null,
        activities: [],
        createdAt: serverTimestamp(),
        createdBy: createdBy || null,
        updatedAt: serverTimestamp(),
      })
      imported++
    } catch {
      failed++
    }
  }
  return { imported, failed }
}

// ─── Baptism Applications ─────────────────────────────────────────────────────
// One doc per application, keyed by an unguessable random token that doubles as
// the public QR link (/baptism-apply?token=…). Firestore rules let anyone *get*
// (never list) an unexpired doc by its token and submit the applicant's part
// once; everything else is Caring-only. See firestore.rules → baptism_applications.

const BAPTISM_APPLICATIONS = 'baptism_applications'
const BAPTISM_LINK_DAYS = 30

function randomToken() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function mapBaptismApplication(d) {
  const data = d.data()
  return {
    id: d.id,
    ...data,
    createdAt: toDate(data.createdAt),
    expiresAt: toDate(data.expiresAt),
    submittedAt: toDate(data.submittedAt),
    examOpenUntil: toDate(data.examOpenUntil),
    examRequestedAt: toDate(data.examRequestedAt),
  }
}

/** Create an application for a PCS entry; returns the new doc (its id is the token). */
/** Create an application for a PCS entry in one click; returns the new doc (its id is
 *  the token). Batch No. / Serial No. (the Form ID) are assigned later by Caring when
 *  reviewing (assignBaptismBatch); the applicant gives their preferred baptism place
 *  and batch / service date on the form itself. */
export async function createBaptismApplication({ pcsEntryId, visitorId, personId, prefill }, createdBy = '') {
  if (!db || !pcsEntryId) throw new Error('Missing PCS entry')
  const token = randomToken()
  const payload = {
    pcsEntryId, visitorId: visitorId || '', personId: personId || '',
    batch: '', seq: null, formId: '',
    place: '',
    prefill: prefill || {},
    applicant: {},
    customQuestions: await formQuestionsForNewLink('baptism'),
    ...(await sharedDocumentsPayload(pcsEntryId)),
    signatureDataUrl: '', declarationAccepted: false,
    status: 'pending', officeNotes: '',
    createdAt: Timestamp.now(), createdBy,
    expiresAt: Timestamp.fromDate(new Date(Date.now() + BAPTISM_LINK_DAYS * 24 * 60 * 60 * 1000)),
    submittedAt: null,
  }
  await setDoc(doc(db, BAPTISM_APPLICATIONS, token), payload)
  return { id: token, ...payload, createdAt: new Date(), expiresAt: payload.expiresAt.toDate() }
}

/** Next free Serial No. — one more than the highest assigned across all applications. */
export async function getNextBaptismSerial() {
  if (!db) return 1
  const all = await getDocs(collection(db, BAPTISM_APPLICATIONS))
  return all.docs.reduce((max, d) => Math.max(max, Number(d.data().seq) || 0), 0) + 1
}

/** Caring: assign the formal Batch No. + Serial No. → Form ID "B-<batch> / <serial>". */
export async function assignBaptismBatch(token, { batch, seq, place }) {
  if (!db || !token) return null
  const batchStr = String(batch || '').trim()
  const serial = Number(seq) || null
  const formId = batchStr && serial ? `B-${batchStr} / ${serial}` : ''
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, token), {
    batch: batchStr, seq: serial, formId,
    ...(place !== undefined ? { place: String(place || '').trim() } : {}),
  })
  return formId
}

/** Public read by token (works signed-out while the link is unexpired). */
export async function getBaptismApplicationByToken(token) {
  if (!db || !token) return null
  const snap = await getDoc(doc(db, BAPTISM_APPLICATIONS, token))
  return snap.exists() ? mapBaptismApplication(snap) : null
}

/** Caring: live list of applications for one PCS entry, newest first. */
export function subscribeBaptismApplicationsForEntry(pcsEntryId, onChange, onError) {
  if (!db || !pcsEntryId) { onChange([]); return () => {} }
  return onSnapshot(
    query(collection(db, BAPTISM_APPLICATIONS), where('pcsEntryId', '==', pcsEntryId)),
    (snap) => onChange(snap.docs.map(mapBaptismApplication).sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0))),
    (err) => { console.error('subscribeBaptismApplicationsForEntry:', err); onError?.(err) }
  )
}

/** Applicant submission from the public page — the only update rules allow signed-out. */
export async function submitBaptismApplication(token, { applicant, photoDataUrl, signatureDataUrl }) {
  if (!db || !token) throw new Error('Missing link')
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, token), {
    applicant: applicant || {},
    photoDataUrl: photoDataUrl || '',
    signatureDataUrl: signatureDataUrl || '',
    declarationAccepted: true,
    status: 'submitted',
    submittedAt: Timestamp.now(),
  })
}

/** Caring: office notes / status changes / extending the link. */
export async function updateBaptismApplication(token, data) {
  if (!db || !token) return
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, token), data)
}

export async function deleteBaptismApplication(token) {
  if (!db || !token) return
  await deleteDoc(doc(db, BAPTISM_APPLICATIONS, token))
  // Its exam answer key, if one was bound (staff without Caring access have none to remove).
  await deleteDoc(doc(db, BAPTISM_EXAM_KEYS, token)).catch(() => {})
}

// ── Withhold / Continue / Cancel (Baptism, Dedication, Marriage ribbons) ─────
// Same behaviour as the Membership Onboarding Pipeline's hold actions, for any
// application type in APPLICATION_COLLECTIONS. Withhold flags the application
// (withheld: true — status and every stage kept), so subscribeApplicationsByStatus
// leaves it out of every list, ribbon and bell, and moves its open workspace
// notifications (e.g. the baptism cell leader sign-off) to 'withheld'. Continue (on
// the PCS profile) undoes both. Cancel deletes it for good and closes its notifications.
async function applicationNotifications(appId) {
  const snap = await getDocs(query(collection(db, WORKSPACE_NOTIFICATIONS), where('applicationId', '==', appId)))
  return snap.docs
}

export async function withholdApplication(type, app, { by = '', reason = '', stageLabel = '' } = {}) {
  const cfg = APPLICATION_COLLECTIONS[type]
  if (!db || !cfg || !app?.id) return
  const at = nowIso()
  await updateDoc(doc(db, cfg[0], app.id), {
    withheld: true, withheldAt: at, withheldBy: by || 'unknown',
    withheldReason: String(reason || '').trim(), withheldStage: stageLabel || '',
  })
  const notifs = await applicationNotifications(app.id)
  await Promise.all(notifs.filter((d) => ['pending', 'accepted'].includes(d.data().status)).map((d) =>
    updateDoc(d.ref, { status: 'withheld', withheldFrom: d.data().status, withheldAt: at })
      .catch((e) => console.error(`withhold ${type} notification:`, e))))
}

export async function resumeApplication(type, app) {
  const cfg = APPLICATION_COLLECTIONS[type]
  if (!db || !cfg || !app?.id) return
  await updateDoc(doc(db, cfg[0], app.id), {
    withheld: false, withheldAt: '', withheldBy: '', withheldReason: '', withheldStage: '',
  })
  const notifs = await applicationNotifications(app.id)
  await Promise.all(notifs.filter((d) => d.data().status === 'withheld').map((d) =>
    updateDoc(d.ref, { status: d.data().withheldFrom || 'pending', withheldFrom: deleteField(), withheldAt: deleteField() })
      .catch((e) => console.error(`resume ${type} notification:`, e))))
}

export async function cancelApplication(type, app) {
  const cfg = APPLICATION_COLLECTIONS[type]
  if (!db || !cfg || !app?.id) return
  const notifs = await applicationNotifications(app.id)
  await Promise.all(notifs.filter((d) => ['pending', 'accepted', 'withheld'].includes(d.data().status)).map((d) =>
    updateDoc(d.ref, { status: 'cancelled', respondedAt: nowIso() })
      .catch((e) => console.error(`cancel ${type} notification:`, e))))
  await deleteDoc(doc(db, cfg[0], app.id))
  if (type === 'baptism' && app.examSet?.key) {
    await deleteDoc(doc(db, BAPTISM_EXAM_KEYS, app.id)).catch((e) => console.error('delete baptism exam key:', e))
  }
}

export const withholdBaptismApplication = (app, opts) => withholdApplication('baptism', app, opts)
export const resumeBaptismApplication = (app) => resumeApplication('baptism', app)
export const deleteBaptismApplicationFully = (app) => cancelApplication('baptism', app)

// ── Baptism Stage 2: Cell Leader sign-off ────────────────────────────────────
// Caring presses "Notify Cell Leader" on a submitted application: the cell's leader
// gets a ribbon on My Workspace (workspace_notifications type 'baptism_cell_signoff'),
// confirms readiness after a shared cell meeting, and their answer is written onto
// the application (cellLeaderSignoff) — see utils/baptismProgress.js. Since the Dec
// 2026 order this is Stage 3; the exam link opens later, when Caring marks the
// Baptism Class attended (markBaptismClassAttended), for BAPTISM_EXAM_DAYS (examOpenUntil).
const BAPTISM_EXAM_DAYS = 60
const baptismExamDeadline = () => Timestamp.fromDate(new Date(Date.now() + BAPTISM_EXAM_DAYS * 24 * 60 * 60 * 1000))

export async function requestBaptismCellSignoff(app, { candidateName = '', cellName = '', cellGroup = null, cellLeaderName = '', leaderPersonId = '', phone = '', by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  let leaderEmail = ''
  if (leaderPersonId) {
    const p = await getDoc(doc(db, 'people', leaderPersonId)).catch(() => null)
    leaderEmail = p?.exists() ? String(p.data().email || '') : ''
  }
  const account = await findCellLeaderAccount({ cellGroup, cellLeaderName, leaderEmail })
  // A Cell Leader Interview still valid for this person (same cell, < 3 months)
  // completes Stage 2 straight away — no second meeting.
  const { interview, types } = await cellLeaderInterviewContext(app.pcsEntryId, 'baptism', { cellGroup, cellName })
  if (interview) {
    await completeBaptismSignoffFromInterview(app, interview, by)
    return { request: null, account, autoCompleted: interview }
  }
  const prev = app.cellLeaderRequest
  if (prev?.notificationId && prev.status === 'Requested') {
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, prev.notificationId), { status: 'cancelled', respondedAt: nowIso() }).catch(() => {})
  }
  const notifRef = doc(collection(db, WORKSPACE_NOTIFICATIONS))
  const request = {
    status: 'Requested',
    cellName: cellName || '',
    cellLeaderName: cellLeaderName || '',
    recipientName: account?.name || '',
    recipientUid: account?.id || '',
    recipientEmail: String(account?.email || leaderEmail || '').trim().toLowerCase(),
    notificationId: notifRef.id,
    requestedBy: by || 'unknown',
    requestedAt: nowIso(),
  }
  await setDoc(notifRef, {
    type: 'baptism_cell_signoff',
    status: 'pending',
    applicationId: app.id,
    candidatePcsId: app.pcsEntryId || '',
    cellGroupId: cellGroup?.id || '',
    interviewTypes: types,
    candidateName: candidateName || '',
    candidateCell: cellName || '',
    candidatePhone: phone || '',
    cellLeaderName: cellLeaderName || '',
    recipientName: request.recipientName,
    recipientUid: request.recipientUid,
    recipientEmail: request.recipientEmail,
    createdBy: request.requestedBy,
    createdAt: Timestamp.now(),
    respondedAt: '', respondedBy: '', responseNote: '',
  })
  // A re-send after "not ready yet" clears that answer so Stage 2 is open again.
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), {
    cellLeaderRequest: request,
    ...(app.cellLeaderSignoff?.status === 'not_ready' ? { cellLeaderSignoff: deleteField() } : {}),
  })
  return { request, account }
}

/** The signed-in cell leader's pending baptism sign-offs (by uid and by email), live. */
export function subscribeMyBaptismSignoffs({ uid, email }, onChange) {
  if (!db || (!uid && !email)) { onChange([]); return () => {} }
  const lists = { uid: [], email: [] }
  const emit = () => {
    const seen = new Set()
    onChange([...lists.uid, ...lists.email].filter((n) => !seen.has(n.id) && seen.add(n.id)))
  }
  const map = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: toDate(d.data().createdAt) }))
  const base = [where('type', '==', 'baptism_cell_signoff'), where('status', '==', 'pending')]
  const unsubs = []
  if (uid) unsubs.push(onSnapshot(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientUid', '==', uid), ...base),
    (s) => { lists.uid = map(s); emit() }, (e) => console.error('subscribeMyBaptismSignoffs(uid):', e)))
  const em = String(email || '').trim().toLowerCase()
  if (em) unsubs.push(onSnapshot(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientEmail', '==', em), ...base),
    (s) => { lists.email = map(s); emit() }, (e) => console.error('subscribeMyBaptismSignoffs(email):', e)))
  return () => unsubs.forEach((u) => u())
}

/**
 * The cell leader's answer: ready → Stage 2 complete and the exam opens; not ready →
 * Stage 2 flagged with their note (Caring can re-send later). The application and
 * the ribbon change in one batch. Rules: only the leader the request was sent to.
 */
export async function submitBaptismCellSignoff(notif, { ready, checks = {}, questions = null, notes = '', by = '', uid = '', interviewId = '' }) {
  if (!db || !notif?.id || !notif.applicationId) throw new Error('Missing request')
  const at = nowIso()
  const cleanNotes = String(notes || '').trim()
  const batch = writeBatch(db)
  batch.update(doc(db, BAPTISM_APPLICATIONS, notif.applicationId), {
    cellLeaderSignoff: {
      status: ready ? 'completed' : 'not_ready',
      at, by: by || notif.cellLeaderName || 'Cell Leader', uid: uid || '',
      checks, notes: cleanNotes,
      // The questions as worded when answered (Application Questions settings).
      ...(questions ? { questions } : {}),
      ...(interviewId ? { interviewId } : {}),
    },
    'cellLeaderRequest.status': ready ? 'Completed' : 'Declined',
    'cellLeaderRequest.respondedAt': at,
  })
  batch.update(doc(db, WORKSPACE_NOTIFICATIONS, notif.id), {
    status: ready ? 'completed' : 'declined', respondedAt: at, respondedBy: by || '', responseNote: cleanNotes,
  })
  await batch.commit()
}

/** Caring: keep the exam link open for another BAPTISM_EXAM_DAYS. */
export async function extendBaptismExam(token) {
  if (!db || !token) return
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, token), {
    examOpenUntil: baptismExamDeadline(),
  })
}

// ── Inline stage actions (My Workspace → Baptism Applications ribbon) ────────
// components/workspace/BaptismStageActions.jsx. Caring-only writes (caringAppUpdate).

/** Stage 1: the form was filled on paper / in person — mark it submitted by hand. */
export async function markBaptismApplicationSubmitted(app, { by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), {
    status: 'submitted', submittedAt: Timestamp.now(), submittedManuallyBy: by || 'Caring',
  })
}

/** Stage 1: an expired application link is opened again for BAPTISM_LINK_DAYS. */
export async function extendBaptismApplicationLink(token) {
  if (!db || !token) return
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, token), {
    expiresAt: Timestamp.fromDate(new Date(Date.now() + BAPTISM_LINK_DAYS * 24 * 60 * 60 * 1000)),
  })
}

/**
 * Stage 2: Caring records the cell leader's sign-off on their behalf (they confirmed
 * by phone / in person). Same result as the leader's own "ready" answer — Stage 3
 * (Cell Leader Sign Off) done — and their pending ribbon is closed.
 */
export async function recordBaptismCellSignoffByStaff(app, { by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  const at = nowIso()
  const req = app.cellLeaderRequest || {}
  const leader = req.recipientName || req.cellLeaderName || ''
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), {
    cellLeaderSignoff: {
      status: 'completed', at, by: leader || by || 'Cell Leader', uid: '',
      checks: {}, notes: `Recorded by ${by || 'Caring'}`, recordedBy: by || '',
    },
    ...(req.status ? { 'cellLeaderRequest.status': 'Completed', 'cellLeaderRequest.respondedAt': at } : {}),
  })
  if (req.notificationId && req.status === 'Requested') {
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, req.notificationId), {
      status: 'completed', respondedAt: at, respondedBy: by || '', responseNote: 'Recorded by Caring',
    }).catch((e) => console.error('close baptism sign-off ribbon:', e))
  }
}

/**
 * Stage 4: Caring marks the Baptism Class attended. Opens the exam link (Stage 5,
 * Confirmation) for BAPTISM_EXAM_DAYS unless it is already open.
 */
export async function markBaptismClassAttended(app, { by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  const open = app.examOpenUntil instanceof Date && app.examOpenUntil > new Date()
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), {
    classAttended: { at: nowIso(), by: by || 'Caring' },
    ...(open ? {} : { examOpenUntil: baptismExamDeadline() }),
  })
}

/** Stage 5: Caring marks the exam passed by hand (attempts are kept). */
export async function markBaptismExamPassed(app, { by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), {
    'exam.manualPass': { by: by || 'Caring', at: nowIso() },
    'exam.passed': true,
    'exam.status': 'released',
    'exam.resultsReleased': true,
  })
}

// ── Baptism Stage 5: Confirmation (Exam) ─────────────────────────────────────
// Three question sets (constants/baptismExam.js). Answer keys stay in these two
// staff-only collections; the application doc is readable through the exam link.
const BAPTISM_EXAM_BANK_DOC = ['baptism_exam_bank', 'sets']
const BAPTISM_EXAM_KEYS = 'baptism_exam_keys'

/** Application Questions → Baptism Exam: the three sets, live ({ A, B, C }). */
export function subscribeBaptismExamBank(onChange, onError) {
  if (!db) { onChange(normalizeExamBank(null)); return () => {} }
  return onSnapshot(
    doc(db, ...BAPTISM_EXAM_BANK_DOC),
    (snap) => onChange(normalizeExamBank(snap.exists() ? snap.data() : null)),
    (err) => { console.error('subscribeBaptismExamBank:', err); onError?.(err) }
  )
}

/** Save one or more sets ({ A?: set, … }). Unfinished sets may be saved; only complete ones are sent. */
export async function saveBaptismExamSets(sets, updatedBy) {
  if (!db) throw new Error('Database unavailable')
  const keys = Object.keys(sets || {}).filter((k) => EXAM_SET_KEYS.includes(k))
  if (!keys.length) return
  const data = Object.fromEntries(keys.map((k) => [k, normalizeExamSet(sets[k])]))
  await setDoc(doc(db, ...BAPTISM_EXAM_BANK_DOC),
    { ...data, updatedBy: updatedBy || 'unknown', updatedAt: Timestamp.now() },
    { mergeFields: [...keys, 'updatedBy', 'updatedAt'] })
}

/**
 * attempts with the paper of the LAST one stored on it (its questions + answer key), so
 * a released paper stays readable after a re-examination binds another set. Only
 * written once the result is released, never before.
 */
function withPaperOnLastAttempt(cur, keyDoc) {
  const attempts = [...(cur?.exam?.attempts || [])]
  const last = attempts[attempts.length - 1]
  if (!last || last.questions || !keyDoc?.answers || keyDoc.setKey !== last.setKey) return attempts
  attempts[attempts.length - 1] = { ...last, questions: cur.examSet?.questions || [], answerKey: keyDoc.answers }
  return attempts
}

/**
 * Bind a question set to an applicant's exam link: a complete set picked at random,
 * balanced across applicants (pickExamSet). Already bound → nothing changes, so
 * re-sending a link keeps its questions. `retake`: after a released result below the
 * pass mark, bind another set and open the link again.
 */
export async function assignBaptismExamSet(app, { displayName = '', by = '', retake = false } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  if (app.examSet?.key && !retake) return
  const bankSnap = await getDoc(doc(db, ...BAPTISM_EXAM_BANK_DOC))
  const bank = normalizeExamBank(bankSnap.exists() ? bankSnap.data() : null)
  const ready = EXAM_SET_KEYS.filter((k) => examSetComplete(bank[k]))
  if (!ready.length) throw Object.assign(new Error('No complete exam question set'), { code: 'exam-sets-incomplete' })
  const issued = await getDocs(collection(db, BAPTISM_EXAM_KEYS))
  const used = issued.docs.flatMap((d) => d.data().usedSets || [])
  const appRef = doc(db, BAPTISM_APPLICATIONS, app.id)
  const keyRef = doc(db, BAPTISM_EXAM_KEYS, app.id)
  await runTransaction(db, async (tx) => {
    const cur = (await tx.get(appRef)).data()
    if (!cur) throw new Error('Application not found')
    const prevKey = (await tx.get(keyRef)).data()
    // Someone else sent the link / allowed the retake a moment ago.
    if (retake ? cur.exam?.status !== 'released' || cur.exam?.passed : cur.examSet?.key) return
    const setKey = pickExamSet(ready, used, cur.examSet?.key || '')
    const questions = bank[setKey].questions
    const at = nowIso()
    tx.update(appRef, {
      examSet: {
        key: setKey, assignedAt: at, displayName: String(displayName || '').trim(),
        questions: questions.map((q) => ({ id: q.id, text: q.text.trim(), options: q.options.map((o) => o.trim()) })),
      },
      examOpenUntil: baptismExamDeadline(),
      // Approve Exam Start (or a retake): the questions open in the application link.
      examStartApproved: true, examStartApprovedAt: at, examStartApprovedBy: by || '',
      ...(retake ? { exam: { attempts: withPaperOnLastAttempt(cur, prevKey), status: 'retake', resultsReleased: false, passed: false } } : {}),
    })
    tx.set(keyRef, {
      setKey, answers: Object.fromEntries(questions.map((q) => [q.id, q.answer])),
      usedSets: [...(prevKey?.usedSets || []), setKey],
      assignedAt: at, assignedBy: by || '',
    })
  })
}

/** Staff: the answer key bound to one application ({ setKey, answers, releasedBy? }), live. */
export function subscribeBaptismExamKey(applicationId, onChange, onError) {
  if (!db || !applicationId) { onChange(null); return () => {} }
  return onSnapshot(doc(db, BAPTISM_EXAM_KEYS, applicationId),
    (snap) => onChange(snap.exists() ? snap.data() : null),
    (err) => { console.error('subscribeBaptismExamKey:', err); onError?.(err) })
}

/** The exam page: one application by its token, live (works signed-out). */
export function subscribeBaptismApplicationByToken(token, onChange, onError) {
  if (!db || !token) { onChange(null); return () => {} }
  return onSnapshot(doc(db, BAPTISM_APPLICATIONS, token),
    (snap) => onChange(snap.exists() ? mapBaptismApplication(snap) : null),
    (err) => { console.warn('subscribeBaptismApplicationByToken:', err?.code || err); onError?.(err) })
}

/**
 * Stage 5, from the applicant's own Baptism Application link: "Proceed to Exam".
 * Only asks; Caring's Approve Exam Start (assignBaptismExamSet) binds a question set
 * and opens the questions. Rules allow just these two fields, once, at Stage 5.
 */
export async function requestBaptismExamStart(app) {
  if (!db || !app?.id) throw new Error('Missing link')
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), { examRequested: true, examRequestedAt: serverTimestamp() })
}

/**
 * Applicant's answers from /baptism-exam (works signed-out; rules allow only `exam`,
 * one submission at a time). Stored as pending approval with no score: the marks are
 * worked out from the staff-only key wherever Caring reviews it.
 */
export async function submitBaptismExamAttempt(app, answers) {
  if (!db || !app?.id || !app.examSet?.key) throw new Error('Missing link')
  const attempts = [...(Array.isArray(app.exam?.attempts) ? app.exam.attempts : []), { at: nowIso(), answers: answers || {}, setKey: app.examSet.key }]
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), {
    exam: { attempts, status: 'pending', resultsReleased: false, passed: false },
  })
}

/**
 * Caring: Approve & Release Result. Marks the pending attempt against its key, writes
 * the score onto the application (the exam link shows it from then on) and keeps the
 * link open so the applicant can see it. Returns { score, total, passCount, passed }.
 */
export async function releaseBaptismExamResult(app, { by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  const appRef = doc(db, BAPTISM_APPLICATIONS, app.id)
  const keyRef = doc(db, BAPTISM_EXAM_KEYS, app.id)
  // First exam (Dec 2026, user's call): a fail opens the Re-examination straight away
  // with another set, so read the bank now (outside the transaction, as when sending).
  const firstExam = (app.exam?.attempts || []).length === 1
  let bank = null; let ready = []; let used = []
  if (firstExam) {
    const bankSnap = await getDoc(doc(db, ...BAPTISM_EXAM_BANK_DOC))
    bank = normalizeExamBank(bankSnap.exists() ? bankSnap.data() : null)
    ready = EXAM_SET_KEYS.filter((k) => examSetComplete(bank[k]))
    used = (await getDocs(collection(db, BAPTISM_EXAM_KEYS))).docs.flatMap((d) => d.data().usedSets || [])
  }
  return runTransaction(db, async (tx) => {
    const cur = (await tx.get(appRef)).data()
    const key = (await tx.get(keyRef)).data()
    const attempts = cur?.exam?.attempts || []
    const last = attempts[attempts.length - 1]
    if (cur?.exam?.status !== 'pending' || !last) throw Object.assign(new Error('Nothing to release'), { code: 'exam-not-pending' })
    if (!key?.answers || key.setKey !== last.setKey) throw Object.assign(new Error('Answer key missing'), { code: 'exam-key-missing' })
    const result = gradeExam(last.answers, key.answers)
    const at = nowIso()
    if (!result.passed && attempts.length === 1 && ready.length) {
      // Re-examination: result kept on the attempt (with its paper), another set bound,
      // status 'retake' so the link can submit again (firestore.rules → baptism_applications).
      const setKey = pickExamSet(ready, used, last.setKey)
      const questions = bank[setKey].questions
      const scored = { ...last, score: result.score, total: result.total, passed: false, passCount: result.passCount, releasedAt: at }
      tx.update(appRef, {
        examSet: {
          key: setKey, assignedAt: at, displayName: String(cur.examSet?.displayName || '').trim(),
          questions: questions.map((q) => ({ id: q.id, text: q.text.trim(), options: q.options.map((o) => o.trim()) })),
        },
        exam: { attempts: withPaperOnLastAttempt({ ...cur, exam: { ...cur.exam, attempts: [...attempts.slice(0, -1), scored] } }, key), status: 'retake', resultsReleased: false, passed: false },
        examOpenUntil: baptismExamDeadline(),
        examStartApproved: true, examStartApprovedAt: at, examStartApprovedBy: by || '',
      })
      tx.set(keyRef, {
        setKey, answers: Object.fromEntries(questions.map((q) => [q.id, q.answer])),
        usedSets: [...(key.usedSets || []), setKey],
        assignedAt: at, assignedBy: by || 'Caring', reexamOf: { setKey: last.setKey, releasedAt: at, releasedBy: by || 'Caring' },
      })
      return { ...result, reexam: true }
    }
    tx.update(appRef, {
      exam: {
        attempts: [...attempts.slice(0, -1), { ...last, score: result.score, total: result.total, passed: result.passed }],
        status: 'released', resultsReleased: true, passed: result.passed, result, releasedAt: at,
        // Dec 2026, user's call: once released, the applicant sees their answer sheet
        // (and can download it), so the key for THIS set goes onto the application —
        // only now, never before release. A retake replaces `exam`, dropping it.
        answerKey: key.answers,
      },
      examOpenUntil: baptismExamDeadline(),
    })
    tx.update(keyRef, { releasedAt: at, releasedBy: by || 'Caring' })
    return result
  })
}

// ─── Membership Applications ──────────────────────────────────────────────────
// Same shape as Baptism Applications: one doc per application, keyed by an
// unguessable token that is also the public QR link (/membership-apply?token=…).
// Signed-out, anyone holding the link can read it while unexpired and submit the
// applicant's part once (status pending → submitted); everything else — creating,
// listing, the office decision — is Caring-only. See firestore.rules →
// membership_applications. Photo, signature and document scans are stored as
// compressed data URLs inside the doc (no Storage upload from a signed-out page).

const MEMBERSHIP_APPLICATIONS = 'membership_applications'
const MEMBERSHIP_LINK_DAYS = 30

function mapMembershipApplication(d) {
  const data = d.data()
  return {
    id: d.id,
    ...data,
    createdAt: toDate(data.createdAt),
    expiresAt: toDate(data.expiresAt),
    submittedAt: toDate(data.submittedAt),
    decidedAt: toDate(data.decidedAt),
    closedAt: toDate(data.closedAt),
  }
}

/** Caring: create a pre-filled application for a PCS entry; returns it (id = token). */
export async function createMembershipApplication({ pcsEntryId, visitorId, personId, prefill }, createdBy = '') {
  if (!db || !pcsEntryId) throw new Error('Missing PCS entry')
  const token = randomToken()
  const payload = {
    pcsEntryId, visitorId: visitorId || '', personId: personId || '',
    prefill: prefill || {},
    applicant: {},
    customQuestions: await formQuestionsForNewLink('membership'),
    ...(await sharedDocumentsPayload(pcsEntryId)),
    signatureDataUrl: '', documents: {},
    status: 'pending', officeNotes: '',
    createdAt: Timestamp.now(), createdBy,
    expiresAt: Timestamp.fromDate(new Date(Date.now() + MEMBERSHIP_LINK_DAYS * 24 * 60 * 60 * 1000)),
    submittedAt: null,
  }
  await setDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), payload)
  return { id: token, ...payload, createdAt: new Date(), expiresAt: payload.expiresAt.toDate() }
}

/** Public read by token (works signed-out while the link is unexpired). */
export async function getMembershipApplicationByToken(token) {
  if (!db || !token) return null
  const snap = await getDoc(doc(db, MEMBERSHIP_APPLICATIONS, token))
  return snap.exists() ? mapMembershipApplication(snap) : null
}

/** Public live view of one application by its token — the applicant's progress
 *  tracker after submission (staff mirror pipelineProgress onto the doc).
 *  Snapshots of the page's own not-yet-confirmed writes are skipped: Firestore
 *  shows a local write at once, so a submit the server then refuses would flash
 *  the page to 'submitted' and back (losing the scroll position). */
export function subscribeMembershipApplicationByToken(token, onChange, onError) {
  if (!db || !token) { onChange(null); return () => {} }
  return onSnapshot(doc(db, MEMBERSHIP_APPLICATIONS, token),
    (snap) => { if (!snap.metadata.hasPendingWrites) onChange(snap.exists() ? mapMembershipApplication(snap) : null) },
    (err) => { console.error('subscribeMembershipApplicationByToken:', err); onError?.(err) })
}

/** PCS → Church Members: approved applications by PCS entry id (latest decision wins). */
export async function getApprovedMembershipApplications() {
  if (!db) return new Map()
  const snap = await getDocs(query(collection(db, MEMBERSHIP_APPLICATIONS), where('status', '==', 'approved')))
  const map = new Map()
  snap.docs.map(mapMembershipApplication)
    .sort((a, b) => (a.decidedAt?.getTime() || 0) - (b.decidedAt?.getTime() || 0))
    .forEach((a) => { if (a.pcsEntryId) map.set(a.pcsEntryId, a) })
  return map
}

/** Visitor ids whose profile says "Member" (the status is not stored on the PCS entry). */
export async function getMemberStatusVisitorIds() {
  if (!db) return new Set()
  const snap = await getDocs(query(collection(db, MEMBER_PROFILES_COLLECTION), where('membershipStatus', '==', 'member')))
  return new Set(snap.docs.map((d) => d.id))
}

/** Caring: live list of applications for one PCS entry, newest first. */
export function subscribeMembershipApplicationsForEntry(pcsEntryId, onChange, onError) {
  if (!db || !pcsEntryId) { onChange([]); return () => {} }
  return onSnapshot(
    query(collection(db, MEMBERSHIP_APPLICATIONS), where('pcsEntryId', '==', pcsEntryId)),
    (snap) => onChange(snap.docs.map(mapMembershipApplication).sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0))),
    (err) => { console.error('subscribeMembershipApplicationsForEntry:', err); onError?.(err) }
  )
}

/** Applicant submission from the public page — the only update rules allow signed-out. */
export async function submitMembershipApplication(token, { applicant, photoDataUrl, signatureDataUrl, documents }) {
  if (!db || !token) throw new Error('Missing link')
  await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), {
    applicant: applicant || {},
    photoDataUrl: photoDataUrl || '',
    signatureDataUrl: signatureDataUrl || '',
    documents: documents || {},
    status: 'submitted',
    submittedAt: Timestamp.now(),
  })
}

/**
 * Stage 4 → baptism self-declaration: sends the SAME application link back to the
 * applicant for just the declaration. Status 'declaration_requested' keeps the
 * pipeline on Stage 3 until they sign; the link is renewed for 30 days.
 */
export async function requestMembershipDeclaration(token, requestedBy = '') {
  if (!db || !token) return
  await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), {
    status: 'declaration_requested',
    declarationRequest: { requestedAt: new Date().toISOString(), requestedBy: requestedBy || 'unknown' },
    expiresAt: Timestamp.fromDate(new Date(Date.now() + MEMBERSHIP_LINK_DAYS * 24 * 60 * 60 * 1000)),
  })
}

/** Applicant signs the requested declaration (public page) → back to submitted. */
export async function submitMembershipDeclaration(token, response) {
  if (!db || !token) throw new Error('Missing link')
  await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), {
    status: 'submitted',
    declarationResponse: response,
  })
}

/**
 * Stage 4 → "Return Application for Revisions": the flagged checklist items
 * (['ITEM_1', …], see constants/membershipRevision.js) go back to the applicant on
 * the same token (/membership-application/edit?token=…). Status
 * 'revision_requested' puts the pipeline back on Stage 3 until they resubmit; the
 * link is renewed for 30 days. Also noted on the PCS pipeline (membershipPipeline.revision).
 */
export async function returnMembershipApplicationForRevision({ token, pcsEntryId, flaggedItems, notes = {}, by = '' }) {
  if (!db || !token || !flaggedItems?.length) throw new Error('Nothing flagged')
  const revisionRequest = {
    flaggedItems,
    notes: Object.fromEntries(Object.entries(notes).filter(([k, v]) => flaggedItems.includes(k) && String(v || '').trim()).map(([k, v]) => [k, String(v).trim()])),
    requestedAt: nowIso(),
    requestedBy: by || 'unknown',
  }
  await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), {
    status: 'revision_requested',
    revisionRequest,
    revisionResponse: deleteField(),
    expiresAt: Timestamp.fromDate(new Date(Date.now() + MEMBERSHIP_LINK_DAYS * 24 * 60 * 60 * 1000)),
  })
  if (pcsEntryId) {
    await updateDoc(doc(db, CARING_PCS_COLLECTION, pcsEntryId), {
      'membershipPipeline.revision': { status: 'Returned For Revision', flaggedItems, requestedAt: revisionRequest.requestedAt, requestedBy: revisionRequest.requestedBy },
    }).catch((e) => console.error('returnMembershipApplicationForRevision (PCS note):', e))
  }
  return revisionRequest
}

/**
 * Applicant resubmits the requested revisions (public page) → back to 'submitted',
 * so Stage 3 completes again and Stage 4 re-verifies the flagged items.
 * `fields` holds only what the revision touched (applicant, photoDataUrl,
 * signatureDataUrl, 'documents.<key>' scans, declarationResponse).
 */
export async function submitMembershipRevision(token, fields, response = {}) {
  if (!db || !token) throw new Error('Missing link')
  await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), {
    ...fields,
    status: 'submitted',
    revisionResponse: { ...response, submittedAt: nowIso() },
  })
}

/** Staff screens: once the applicant has resubmitted, the PCS pipeline's revision
 *  note goes back to 'In Progress' (the signed-out applicant can't write PCS). */
export async function markMembershipRevisionResubmitted(pcsEntryId, resubmittedAt) {
  if (!db || !pcsEntryId) return
  await updateDoc(doc(db, CARING_PCS_COLLECTION, pcsEntryId), {
    'membershipPipeline.revision.status': 'In Progress',
    'membershipPipeline.revision.resubmittedAt': resubmittedAt || nowIso(),
  })
}

/**
 * ID proof (Stage 4, Stage 8 or the application view): only after the office
 * explicitly downloads / prints the uploaded ID card, delete the stored copy (an
 * in-doc scan, or a Storage file for any URL-based one) and leave the badge
 * "Downloaded & Printed (Deleted from Storage)". Nothing purges it automatically.
 */
export async function purgeMembershipIdProof(token, url = '', by = '') {
  if (!db || !token) throw new Error('Missing application')
  const at = nowIso()
  if (storage && /^https?:\/\//.test(url)) {
    // Already gone (e.g. a retry after a half-finished purge) still counts as deleted.
    try { await deleteObject(ref(storage, url)) } catch (e) { if (e?.code !== 'storage/object-not-found') throw e }
  }
  await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), {
    'documents.idProof': deleteField(),
    'attachments.idProofDeletedFromStorage': true,
    'attachments.idProofPurgedAt': at,
    'attachments.idProofDownloadedAt': at,
    'attachments.idProofPurgedBy': by || 'unknown',
  })
  // The shared vault copy goes too (it is the same image), leaving "printed copy on file".
  await markSharedIdProofPurged(token, url).catch((e) => console.error('purgeMembershipIdProof (shared vault):', e))
}

/** Caring: office notes, decision (approved / rejected), extending the link. */
export async function updateMembershipApplication(token, data) {
  if (!db || !token) return
  await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), data)
  if (data?.status === 'approved') await syncVerifiedApplicationToPcs('membership', token, { stage: 'approved', by: data.decidedBy || '' })
}

/** Close the application link (it does not expire on time): when the membership
 *  card is issued, or manually from the office. reopen=true opens it again. */
export async function closeMembershipApplication(token, { by = '', reason = '', reopen = false } = {}) {
  if (!db || !token) return
  await updateDoc(doc(db, MEMBERSHIP_APPLICATIONS, token), reopen
    ? { closedAt: deleteField(), closedBy: deleteField(), closedReason: deleteField() }
    : { closedAt: Timestamp.now(), closedBy: by || 'unknown', closedReason: reason || 'Closed manually' })
}

export async function deleteMembershipApplication(token) {
  if (!db || !token) return
  await deleteDoc(doc(db, MEMBERSHIP_APPLICATIONS, token))
}

// ─── Caring Events (pastoral lifecycle registry) ──────────────────────────────
// Baptism / Marriage / Baby Dedication / Burial events with linked PCS
// participants. Saving an event writes its details into each participant's
// profile (member_profiles by visitorId, people by personId, caring_pcs for
// burial). Every write is logged on the event (`syncLog`) with the value it
// replaced, so removing a participant or deleting the event can undo it — but
// only for fields that still hold the event's value, so a later manual
// correction in PCS is never overwritten.

const CARING_EVENTS = 'caring_events'
const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const plain = (v) => JSON.parse(JSON.stringify(v ?? null))

function mapCaringEvent(d) {
  const data = d.data()
  return { id: d.id, ...data, createdAt: toDate(data.createdAt), updatedAt: toDate(data.updatedAt), syncedAt: toDate(data.syncedAt) }
}

/** Caring: live list of events, newest event date first. */
export function subscribeCaringEvents(onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  return onSnapshot(collection(db, CARING_EVENTS), (snap) => {
    onChange(snap.docs.map(mapCaringEvent).sort((a, b) =>
      String(b.date || '').localeCompare(String(a.date || '')) || String(b.batchCode || '').localeCompare(String(a.batchCode || ''))))
  }, (err) => { console.error('subscribeCaringEvents:', err); onError?.(err) })
}

// Plain field writes an event makes, one per profile doc it touches.
function caringEventFieldWrites(event) {
  const writes = []
  const add = (participantKey, coll, id, mode, fields) => { if (id) writes.push({ participantKey, coll, id, mode, fields }) }
  for (const p of event.participants || []) {
    if (event.type === 'baptism') {
      // Dec 2026, user's rule: a participant is Baptised only once the event is
      // marked Completed. Until then the event only records that a baptism is
      // scheduled for them ("Baptism is in process" in PCS).
      if (event.status === 'completed') {
        add(p.key, MEMBER_PROFILES_COLLECTION, p.visitorId, 'merge', {
          baptised: 'yes', baptismDate: event.date, baptismChurch: event.venue || '',
          baptismBatch: event.batchCode || '', baptismSerialNo: p.serialNo, baptismOfficiant: event.officiant || '',
          baptismTime: event.time || '', baptismEventId: event.id,
        })
        add(p.key, PEOPLE_COLLECTION, p.personId, 'update', { baptised: 'yes', baptismDate: event.date, baptismChurch: event.venue || '' })
      } else {
        const scheduled = { baptismScheduledEventId: event.id, baptismScheduledDate: event.date || '', baptismScheduledBatch: event.batchCode || '' }
        add(p.key, MEMBER_PROFILES_COLLECTION, p.visitorId, 'merge', scheduled)
        add(p.key, PEOPLE_COLLECTION, p.personId, 'update', scheduled)
      }
    } else if (event.type === 'marriage') {
      // Couple row: writes both partners. Individual row: writes this person only
      // (their partner is a row of its own).
      const partner = couplePartnerOf(event, p) || {}
      const pair = p.spouse ? [[p, partner], [partner, p]] : [[p, partner]]
      // Until Caring marks the event Completed the couple is only "Marriage in
      // Process": maritalStatus / spouse are left alone and the proposed date and
      // bride/groom are recorded instead. Mark Completed re-saves the event, which
      // undoes these and writes Married + Marriage Date + Spouse.
      if (event.status !== 'completed') {
        for (const [me, other] of pair) {
          add(p.key, MEMBER_PROFILES_COLLECTION, me.visitorId, 'merge', {
            marriageInProcess: true, proposedMarriageDate: event.date || '',
            marriagePartnerName: other.name || '', marriagePartnerVisitorId: other.visitorId || '',
            marriageEventId: event.id, marriageChurchSide: event.churchSide || '',
          })
        }
        continue
      }
      for (const [me, other] of pair) {
        add(p.key, MEMBER_PROFILES_COLLECTION, me.visitorId, 'merge', {
          maritalStatus: 'Married', marriageDate: event.date, spouseName: other.name || '',
          spouseVisitorId: other.visitorId || '', marriageEventId: event.id,
          marriageChurchSide: event.churchSide || '',
        })
        add(p.key, PEOPLE_COLLECTION, me.personId, 'update', {
          maritalStatus: 'Married', marriageDate: event.date, spouseName: other.name || '', spousePersonId: other.personId || '',
        })
      }
    } else if (event.type === 'engagement') {
      const partner = couplePartnerOf(event, p) || {}
      for (const [me, other] of (p.spouse ? [[p, partner], [partner, p]] : [[p, partner]])) {
        add(p.key, MEMBER_PROFILES_COLLECTION, me.visitorId, 'merge', {
          engagementDate: event.date, engagedTo: other.name || '', engagementEventId: event.id,
          engagementChurchSide: event.churchSide || '',
        })
      }
    } else if (event.type === 'burial') {
      add(p.key, CARING_PCS_COLLECTION, p.pcsEntryId, 'update', { departed: true, departedDate: event.date, departedEventId: event.id })
    }
  }
  return writes
}

async function applyCaringFieldWrite(w) {
  const ref = doc(db, w.coll, w.id)
  const snap = await getDoc(ref)
  if (w.mode === 'update' && !snap.exists()) return null
  const cur = snap.exists() ? snap.data() : {}
  const keys = Object.keys(w.fields)
  const before = Object.fromEntries(keys.map((k) => [k, k in cur ? plain(cur[k]) : null]))
  const missing = keys.filter((k) => !(k in cur))
  await setDoc(ref, w.fields, { merge: true })
  return { kind: 'field', participantKey: w.participantKey, coll: w.coll, id: w.id, fields: plain(w.fields), before, missing }
}

// Baby dedication: recorded on the child's entry inside each parent's
// member_profiles.children list (added there if the child isn't listed yet).
async function applyDedication(event, p, parent) {
  const ref = doc(db, MEMBER_PROFILES_COLLECTION, parent.visitorId)
  const snap = await getDoc(ref)
  const cur = snap.exists() ? snap.data() : {}
  const children = Array.isArray(cur.children) ? plain(cur.children) : []
  const norm = (s) => String(s || '').trim().toLowerCase()
  let idx = children.findIndex((c) => (p.riverKidsChildId && c.riverKidsChildId === p.riverKidsChildId) || norm(c.name) === norm(p.childName))
  const after = { dedicationDate: event.date, dedicationOfficiant: event.officiant || '', dedicationEventId: event.id }
  const added = idx === -1
  if (added) {
    children.push({ id: `ev_${event.id}_${p.key}`, name: p.childName, ...(p.riverKidsChildId ? { riverKidsChildId: p.riverKidsChildId, inRiverKids: 'yes' } : {}), addedByEventId: event.id })
    idx = children.length - 1
  }
  const child = children[idx]
  const before = Object.fromEntries(Object.keys(after).map((k) => [k, k in child ? child[k] : null]))
  children[idx] = { ...child, ...after }
  await setDoc(ref, { children, hasKids: 'yes' }, { merge: true })
  return {
    kind: 'child', participantKey: p.key, coll: MEMBER_PROFILES_COLLECTION, id: parent.visitorId,
    childId: children[idx].id || '', childName: children[idx].name || '', added, before, after,
    hasKidsBefore: cur.hasKids ?? null,
  }
}

async function syncCaringEvent(event) {
  const log = []
  const warnings = []
  for (const w of caringEventFieldWrites(event)) {
    const rec = await applyCaringFieldWrite(w)
    if (rec) log.push(rec)
  }
  if (event.type === 'dedication') {
    for (const p of event.participants || []) {
      for (const parent of p.parents || []) {
        if (parent.visitorId) log.push(await applyDedication(event, p, parent))
      }
    }
  }
  // Participants nothing could be written for (no linked profile record).
  for (const p of event.participants || []) {
    if (!log.some((r) => r.participantKey === p.key)) warnings.push(p.key)
  }
  return { log, warnings }
}

async function undoCaringLogRecord(rec, eventId) {
  const ref = doc(db, rec.coll, rec.id)
  const snap = await getDoc(ref)
  if (!snap.exists()) return
  const cur = snap.data()
  if (rec.kind === 'field') {
    const patch = {}
    for (const [k, v] of Object.entries(rec.fields || {})) {
      if (!sameValue(cur[k], v)) continue
      const prev = rec.before?.[k]
      patch[k] = (rec.missing || []).includes(k) || prev === null || prev === undefined ? deleteField() : prev
    }
    if (Object.keys(patch).length) await updateDoc(ref, patch)
    return
  }
  // Dedication child record
  const children = Array.isArray(cur.children) ? plain(cur.children) : []
  const idx = children.findIndex((c) => c.dedicationEventId === eventId && (rec.childId ? c.id === rec.childId : c.name === rec.childName))
  if (idx === -1) return
  if (rec.added && children[idx].addedByEventId === eventId) {
    children.splice(idx, 1)
  } else {
    const c = { ...children[idx] }
    for (const k of Object.keys(rec.after || {})) {
      if (rec.before?.[k] === null || rec.before?.[k] === undefined) delete c[k]
      else c[k] = rec.before[k]
    }
    children[idx] = c
  }
  const patch = { children }
  if (rec.added && children.length === 0 && rec.hasKidsBefore !== 'yes') patch.hasKids = rec.hasKidsBefore ?? deleteField()
  await updateDoc(ref, patch)
}

/** Undo everything an event wrote (newest write first). */
async function undoCaringEventSync(event) {
  const log = Array.isArray(event?.syncLog) ? event.syncLog : []
  for (const rec of [...log].reverse()) {
    try { await undoCaringLogRecord(rec, event.id) } catch (err) { console.error('undo caring event write failed:', rec, err) }
  }
}

/**
 * Create or update an event and sync its participants into PCS. On an update the
 * previous version's writes are undone first, then the new version is applied, so
 * removed participants are cleaned up and changed dates/codes are rewritten.
 * Returns { id, warnings } — warnings are participant keys with no profile record.
 */
export async function saveCaringEvent(event, { previous = null, savedBy = '' } = {}) {
  if (!db) throw new Error('No database')
  if (previous) await undoCaringEventSync(previous)
  const ref = event.id ? doc(db, CARING_EVENTS, event.id) : doc(collection(db, CARING_EVENTS))
  const full = plain({ ...event, id: ref.id })
  // A baptism batch holds each person once (the first row is kept; serials are
  // re-indexed by the Events tab's baptismSerialRenumbering).
  if (full.type === 'baptism') full.participants = dedupeBaptismParticipants(full.participants) || full.participants || []
  full.participants = await attachEventApplications(full.type, ref.id, full.participants || [])
  const { log, warnings } = await syncCaringEvent(full)
  delete full.id
  await setDoc(ref, {
    ...full,
    syncLog: log, syncWarnings: warnings, syncedAt: Timestamp.now(),
    updatedAt: Timestamp.now(), updatedBy: savedBy,
    createdAt: previous?.createdAt || Timestamp.now(),
    createdBy: previous ? (previous.createdBy || '') : savedBy,
  })
  await linkEventApplications(full.type, ref.id, full.participants || [], previous?.participants || [])
  return { id: ref.id, warnings }
}

// ── Event ↔ application links (Nov 2026) ─────────────────────────────────────
// Baptism / Dedication / Marriage events link each participant's application:
// a participant added straight from PCS gets that person's open application of the
// event's type (by pcsEntryId), and every linked application carries
// linkedEventId + linkedEventSerialNo. Participants removed from the event have
// the link taken off again (only if it still points at this event). The details
// themselves are read live from the event (LinkedEventCard), so an edited event
// shows its new date / venue / officiant everywhere without copying them around.
// Event type → the application collection it links, and the link fields on it. A
// Marriage Engagement links the couple's marriage application through its own
// fields, so it never replaces the wedding link (linkedEventId).
const EVENT_APPLICATION_LINKS = {
  baptism: { appType: 'baptism', idField: 'linkedEventId', serialField: 'linkedEventSerialNo' },
  dedication: { appType: 'dedication', idField: 'linkedEventId', serialField: 'linkedEventSerialNo' },
  marriage: { appType: 'marriage', idField: 'linkedEventId', serialField: 'linkedEventSerialNo' },
  engagement: { appType: 'marriage', idField: 'linkedEngagementEventId', serialField: 'linkedEngagementSerialNo' },
}

async function attachEventApplications(type, eventId, participants) {
  const cfg = EVENT_APPLICATION_LINKS[type]
  if (!cfg) return participants
  const coll = APPLICATION_COLLECTIONS[cfg.appType][0]
  const taken = new Set(participants.map((p) => p.applicationId).filter(Boolean))
  const out = []
  for (const p of participants) {
    // A couple's application may sit under either partner's PCS entry.
    const owners = [p.pcsEntryId, p.spouse?.pcsEntryId].filter(Boolean)
    if (p.applicationId || !owners.length) { out.push(p); continue }
    let found = null
    for (const owner of owners) {
      try {
        const snap = await getDocs(query(collection(db, coll), where('pcsEntryId', '==', owner)))
        found = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((a) => !taken.has(a.id) && !a.withheld && !['rejected', 'pending'].includes(a.status)
            && (!a[cfg.idField] || a[cfg.idField] === eventId))
          .sort((a, b) => (toDate(b.createdAt)?.getTime?.() || 0) - (toDate(a.createdAt)?.getTime?.() || 0))[0] || null
      } catch (err) { console.warn('attachEventApplications:', err?.code || err) }
      if (found) break
    }
    if (found) { taken.add(found.id); out.push({ ...p, applicationId: found.id }) } else out.push(p)
  }
  return out
}

async function linkEventApplications(type, eventId, participants, previousParticipants) {
  const cfg = EVENT_APPLICATION_LINKS[type]
  if (!cfg) return
  const coll = APPLICATION_COLLECTIONS[cfg.appType][0]
  const now = new Set()
  for (const p of participants) {
    if (!p.applicationId) continue
    now.add(p.applicationId)
    try {
      await updateDoc(doc(db, coll, p.applicationId), { [cfg.idField]: eventId, [cfg.serialField]: Number(p.serialNo) || null })
    } catch (err) { console.warn('linkEventApplications:', p.applicationId, err?.code || err) }
  }
  for (const p of previousParticipants) {
    if (!p.applicationId || now.has(p.applicationId)) continue
    try {
      const ref = doc(db, coll, p.applicationId)
      const snap = await getDoc(ref)
      if (snap.exists() && snap.data()[cfg.idField] === eventId) {
        await updateDoc(ref, { [cfg.idField]: deleteField(), [cfg.serialField]: deleteField() })
      }
    } catch (err) { console.warn('unlinkEventApplication:', p.applicationId, err?.code || err) }
  }
}

/** Delete an event after undoing what it wrote into PCS profiles. */
export async function deleteCaringEvent(event) {
  if (!db || !event?.id) return
  await undoCaringEventSync(event)
  await deleteDoc(doc(db, CARING_EVENTS, event.id))
  await linkEventApplications(event.type, event.id, [], event.participants || [])
}

/**
 * Rename one person on every Caring event they're on (participant, marriage partner,
 * dedication parent), matched by pcsEntryId / visitorId / personId. Part of the
 * rename cascade (cascadeNameChangeToAttendance). Only Caring + Founder may write
 * events: for anyone else this quietly does nothing, and the Events tab corrects
 * the names the next time Caring opens it (CaringEventsTab self-heal). Returns the
 * number of events changed.
 */
export async function renamePersonInCaringEvents({ visitorId = '', pcsEntryId = '', personId = '', newName }) {
  const toName = String(newName || '').trim()
  if (!db || !toName || (!visitorId && !pcsEntryId && !personId)) return 0
  try {
    const pcsIds = new Set([pcsEntryId].filter(Boolean))
    if (visitorId) {
      const snap = await getDocs(query(collection(db, CARING_PCS_COLLECTION), where('visitorId', '==', visitorId))).catch(() => null)
      snap?.docs.forEach((d) => pcsIds.add(d.id))
    }
    const isThem = (ref) => (ref.pcsEntryId && pcsIds.has(ref.pcsEntryId))
      || (visitorId && ref.visitorId === visitorId) || (personId && ref.personId === personId)
    const events = await getDocs(collection(db, CARING_EVENTS))
    let changed = 0
    for (const d of events.docs) {
      const next = renameEventParticipants(d.data().participants, (ref) => (isThem(ref) ? toName : ''))
      if (next) { await updateDoc(d.ref, { participants: next }); changed++ }
    }
    return changed
  } catch (err) {
    if (err?.code !== 'permission-denied') console.error('renamePersonInCaringEvents:', err)
    return 0
  }
}

/** Caring: write corrected participant names onto an event (no PCS re-sync). */
export async function updateCaringEventParticipants(eventId, participants) {
  if (!db || !eventId || !Array.isArray(participants)) return
  await updateDoc(doc(db, CARING_EVENTS, eventId), { participants })
}

/**
 * Set a Caring event's status ('scheduled' | 'completed'). Not re-synced into PCS,
 * except a Marriage or Baptism event moving into / out of Completed: that re-saves
 * it, so the couple switch between "Marriage in Process" (bride/groom, proposed
 * date) and Married (spouse, marriage date), and baptism participants between
 * "Baptism is in process" and Baptised (date, church) — see caringEventFieldWrites.
 */
export async function setCaringEventStatus(eventId, status, by = '') {
  if (!db || !eventId) return
  const snap = await getDoc(doc(db, CARING_EVENTS, eventId))
  const ev = snap.exists() ? mapCaringEvent(snap) : null
  // Baptism too (Dec 2026): Baptised only once Completed, "Baptism is in process" before.
  if ((ev?.type === 'marriage' || ev?.type === 'baptism') && (ev.status === 'completed') !== (status === 'completed')) {
    const done = status === 'completed'
    await saveCaringEvent({ ...ev, status, completedAt: done ? new Date().toISOString() : null, completedBy: done ? by : '' },
      { previous: ev, savedBy: by || ev.updatedBy || '' })
    return
  }
  await updateDoc(doc(db, CARING_EVENTS, eventId), {
    status, ...(status === 'completed' ? { completedAt: Timestamp.now(), completedBy: by } : { completedAt: null, completedBy: '' }),
  })
}

// ─── Baby Dedication Applications ─────────────────────────────────────────────
// Same token/QR model as baptism_applications. A "surprise" child name is never
// written to the application doc: it goes to dedication_secret_names/{token},
// readable only by Founder / Senior Pastor / Admin — and by Caring once the
// application is `revealed`, which rules only allow after its dedication event is
// marked Completed. See firestore.rules → dedication_applications.

const DEDICATION_APPLICATIONS = 'dedication_applications'
const DEDICATION_SECRET_NAMES = 'dedication_secret_names'
const DEDICATION_LINK_DAYS = 30

function mapDedicationApplication(d) {
  const data = d.data()
  return {
    id: d.id, ...data,
    createdAt: toDate(data.createdAt), expiresAt: toDate(data.expiresAt),
    submittedAt: toDate(data.submittedAt), revealedAt: toDate(data.revealedAt),
  }
}

export async function createDedicationApplication({ pcsEntryId, visitorId, personId, prefill }, createdBy = '') {
  if (!db || !pcsEntryId) throw new Error('Missing PCS entry')
  const token = randomToken()
  const payload = {
    pcsEntryId, visitorId: visitorId || '', personId: personId || '',
    prefill: prefill || {}, applicant: {},
    isSurpriseName: false, childName: '', publicDisplayName: '',
    revealed: false, revealEventId: '',
    status: 'pending', officeNotes: '',
    createdAt: Timestamp.now(), createdBy,
    expiresAt: Timestamp.fromDate(new Date(Date.now() + DEDICATION_LINK_DAYS * 24 * 60 * 60 * 1000)),
    submittedAt: null,
  }
  await setDoc(doc(db, DEDICATION_APPLICATIONS, token), payload)
  return { id: token, ...payload, createdAt: new Date(), expiresAt: payload.expiresAt.toDate() }
}

export async function getDedicationApplicationByToken(token) {
  if (!db || !token) return null
  const snap = await getDoc(doc(db, DEDICATION_APPLICATIONS, token))
  return snap.exists() ? mapDedicationApplication(snap) : null
}

const sortNewest = (list) => list.sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0))

export function subscribeDedicationApplicationsForEntry(pcsEntryId, onChange, onError) {
  if (!db || !pcsEntryId) { onChange([]); return () => {} }
  return onSnapshot(query(collection(db, DEDICATION_APPLICATIONS), where('pcsEntryId', '==', pcsEntryId)),
    (snap) => onChange(sortNewest(snap.docs.map(mapDedicationApplication))),
    (err) => { console.error('subscribeDedicationApplicationsForEntry:', err); onError?.(err) })
}

/** Caring Events: submitted applications, for adding children to a dedication event. */
export function subscribeSubmittedDedicationApplications(onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  return onSnapshot(query(collection(db, DEDICATION_APPLICATIONS), where('status', '==', 'submitted')),
    (snap) => onChange(sortNewest(snap.docs.map(mapDedicationApplication))),
    (err) => { console.error('subscribeSubmittedDedicationApplications:', err); onError?.(err) })
}

/** Parents' submission from the public page (signed-out). */
export async function submitDedicationApplication(token, { applicant, childNameParts, isSurpriseName, publicDisplayName }) {
  if (!db || !token) throw new Error('Missing link')
  const parts = childNameParts || {}
  const childName = parts.legalFullName || ''
  // Legal name parts travel with the name: on the application, or in the secret doc.
  const partFields = { firstName: parts.firstName || '', middleName: parts.middleName || '', lastName: parts.lastName || '' }
  const batch = writeBatch(db)
  batch.update(doc(db, DEDICATION_APPLICATIONS, token), {
    applicant: isSurpriseName ? (applicant || {}) : { ...(applicant || {}), childFirstName: partFields.firstName, childMiddleName: partFields.middleName, childLastName: partFields.lastName },
    isSurpriseName: !!isSurpriseName,
    publicDisplayName: publicDisplayName || '',
    childName: isSurpriseName ? '' : String(childName || '').trim(),
    status: 'submitted',
    submittedAt: Timestamp.now(),
  })
  if (isSurpriseName) {
    batch.set(doc(db, DEDICATION_SECRET_NAMES, token), { name: childName, ...partFields, createdAt: Timestamp.now() })
  }
  await batch.commit()
}

/** Founder / Senior Pastor / Admin: read a surprise name. null when not allowed / none. */
export async function getDedicationSecretName(token) {
  if (!db || !token) return null
  try {
    const snap = await getDoc(doc(db, DEDICATION_SECRET_NAMES, token))
    return snap.exists() ? (snap.data().name || '') : null
  } catch (err) {
    if (err?.code === 'permission-denied') return null
    throw err
  }
}

/**
 * Reveal a surprise name after its dedication event is completed: marks the
 * application revealed (rules require `eventId` to be a completed dedication
 * event), then copies the secret name onto the application. Returns the name.
 */
export async function revealDedicationApplication(token, eventId, by = '') {
  if (!db || !token) return ''
  await updateDoc(doc(db, DEDICATION_APPLICATIONS, token), {
    revealed: true, revealEventId: eventId || '', revealedAt: Timestamp.now(), revealedBy: by,
  })
  const name = (await getDedicationSecretName(token)) || ''
  if (name) await updateDoc(doc(db, DEDICATION_APPLICATIONS, token), { childName: name })
  return name
}

export async function updateDedicationApplication(token, data) {
  if (!db || !token) return
  await updateDoc(doc(db, DEDICATION_APPLICATIONS, token), data)
}

export async function deleteDedicationApplication(token) {
  if (!db || !token) return
  await deleteDoc(doc(db, DEDICATION_SECRET_NAMES, token)).catch(() => {})
  await deleteDoc(doc(db, DEDICATION_APPLICATIONS, token))
}

// ─── Baptism Self-Declarations ────────────────────────────────────────────────
// Stage 4 Verification, item 3: a candidate without a baptism certificate signs a
// self-declaration on /baptism-declaration?token=… (signed-out, token model like
// the application forms). The syncBaptismSelfDeclaration Cloud Function copies
// the signed declaration onto caring_pcs.membershipPipeline.baptismSelfDeclaration.

const BAPTISM_SELF_DECLARATIONS = 'baptism_self_declarations'
const BAPTISM_DECLARATION_LINK_DAYS = 30

function mapBaptismDeclaration(d) {
  const data = d.data()
  return { id: d.id, ...data, requestedAt: toDate(data.requestedAt), expiresAt: toDate(data.expiresAt) }
}

/** Caring: create (or reuse the pending) self-declaration request for a candidate. */
export async function requestBaptismSelfDeclaration(entry, { requestedBy = '', declarationText = '' } = {}) {
  if (!db || !entry?.id) throw new Error('Missing PCS entry')
  const existing = await getDocs(query(collection(db, BAPTISM_SELF_DECLARATIONS), where('pcsEntryId', '==', entry.id)))
  const pending = existing.docs.map(mapBaptismDeclaration)
    .find((r) => r.status === 'pending' && r.expiresAt && r.expiresAt > new Date())
  if (pending) return pending
  const token = randomToken()
  const created = await createBaptismDeclarationDoc(entry, token, { requestedBy, declarationText })
  // Recorded on the candidate's pipeline too, and — when they have an app account —
  // a "please sign" ribbon on their My Workspace. Both best-effort: the QR / link
  // shown to staff works regardless.
  await updateDoc(doc(db, CARING_PCS_COLLECTION, entry.id), {
    'membershipPipeline.baptismSelfDeclarationRequest': {
      token, status: 'pending', requestedBy: requestedBy || 'unknown',
      requestedAt: nowIso(), expiresAt: created.expiresAt.toISOString(),
    },
  }).catch((e) => console.error('baptismSelfDeclarationRequest on pipeline:', e))
  const account = await findAccountForPerson({ email: entry.email, name: entry.name }).catch(() => null)
  if (account) {
    await setDoc(doc(collection(db, WORKSPACE_NOTIFICATIONS)), {
      type: 'baptism_self_declaration', status: 'pending',
      recipientUid: account.id, recipientEmail: String(account.email || '').toLowerCase(),
      candidatePcsId: entry.id, candidateName: entry.name || '', token,
      createdBy: requestedBy || 'unknown', createdAt: Timestamp.now(),
      respondedAt: '', respondedBy: '', responseNote: '',
    }).catch((e) => console.error('baptism declaration notification:', e))
  }
  return { ...created, notified: !!account }
}

async function createBaptismDeclarationDoc(entry, token, { requestedBy = '', declarationText = '' } = {}) {
  const payload = {
    pcsEntryId: entry.id,
    candidateName: entry.legalName || entry.name || '',
    declarationText,
    status: 'pending',
    requestedBy: requestedBy || 'unknown',
    requestedAt: Timestamp.now(),
    expiresAt: Timestamp.fromDate(new Date(Date.now() + BAPTISM_DECLARATION_LINK_DAYS * 24 * 60 * 60 * 1000)),
    agreed: false, signatureDataUrl: '', signedName: '', declaredAt: '',
  }
  await setDoc(doc(db, BAPTISM_SELF_DECLARATIONS, token), payload)
  return { id: token, ...payload, requestedAt: new Date(), expiresAt: payload.expiresAt.toDate() }
}

/** Caring: live list of a candidate's declaration requests, newest first. */
export function subscribeBaptismDeclarationsForEntry(pcsEntryId, onChange, onError) {
  if (!db || !pcsEntryId) { onChange([]); return () => {} }
  return onSnapshot(query(collection(db, BAPTISM_SELF_DECLARATIONS), where('pcsEntryId', '==', pcsEntryId)),
    (snap) => onChange(snap.docs.map(mapBaptismDeclaration).sort((a, b) => (b.requestedAt?.getTime() || 0) - (a.requestedAt?.getTime() || 0))),
    (err) => { console.error('subscribeBaptismDeclarationsForEntry:', err); onError?.(err) })
}

/** Public read by token (signed-out, while the link is unexpired). */
export async function getBaptismDeclarationByToken(token) {
  if (!db || !token) return null
  const snap = await getDoc(doc(db, BAPTISM_SELF_DECLARATIONS, token))
  return snap.exists() ? mapBaptismDeclaration(snap) : null
}

/** Candidate signs on the public page — the only update rules allow signed-out. */
export async function signBaptismDeclaration(token, { signatureDataUrl, signedName }) {
  if (!db || !token) throw new Error('Missing link')
  await updateDoc(doc(db, BAPTISM_SELF_DECLARATIONS, token), {
    status: 'signed', agreed: true,
    signatureDataUrl: signatureDataUrl || '', signedName: String(signedName || '').trim(),
    declaredAt: new Date().toISOString(),
  })
}

// ─── Pastoral applications: cross-type queue (Caring Hub) ─────────────────────
// Live list of baptism / membership / dedication applications in the given
// statuses — the "Applications & Form Requests" card and PCS profile list.
// ─── Marriage (Holy Matrimony) Applications ───────────────────────────────────
// Same token model as baptism / membership: the doc id is the unguessable QR
// token (/marriage-apply?token=…); signed-out holders of the link may read an
// unexpired doc and submit the applicant's part once. See firestore.rules →
// marriage_applications. Wording / fields: constants/marriageForm.js.

const MARRIAGE_APPLICATIONS = 'marriage_applications'
const MARRIAGE_LINK_DAYS = 30

function mapMarriageApplication(d) {
  const data = d.data()
  return {
    id: d.id, ...data,
    createdAt: toDate(data.createdAt), expiresAt: toDate(data.expiresAt),
    submittedAt: toDate(data.submittedAt), decidedAt: toDate(data.decidedAt),
  }
}

export async function createMarriageApplication({ pcsEntryId, visitorId, personId, prefill, linkedEventId = '' }, createdBy = '') {
  if (!db || !pcsEntryId) throw new Error('Missing PCS entry')
  const token = randomToken()
  const payload = {
    pcsEntryId, visitorId: visitorId || '', personId: personId || '',
    prefill: prefill || {}, applicant: {},
    customQuestions: await formQuestionsForNewLink('marriage'),
    // The Marriage event the couple is on (Dec 2026: an application is opened only
    // after that event exists with both partners on it).
    ...(linkedEventId ? { linkedEventId } : {}),
    changeRequests: [],
    ...(await sharedDocumentsPayload(pcsEntryId)),
    signatureDataUrl: '', declarationAccepted: false,
    status: 'pending', officeNotes: '',
    createdAt: Timestamp.now(), createdBy,
    expiresAt: Timestamp.fromDate(new Date(Date.now() + MARRIAGE_LINK_DAYS * 24 * 60 * 60 * 1000)),
    submittedAt: null,
  }
  await setDoc(doc(db, MARRIAGE_APPLICATIONS, token), payload)
  return { id: token, ...payload, createdAt: new Date(), expiresAt: payload.expiresAt.toDate() }
}

export async function getMarriageApplicationByToken(token) {
  if (!db || !token) return null
  const snap = await getDoc(doc(db, MARRIAGE_APPLICATIONS, token))
  return snap.exists() ? mapMarriageApplication(snap) : null
}

export function subscribeMarriageApplicationsForEntry(pcsEntryId, onChange, onError) {
  if (!db || !pcsEntryId) { onChange([]); return () => {} }
  return onSnapshot(query(collection(db, MARRIAGE_APPLICATIONS), where('pcsEntryId', '==', pcsEntryId)),
    (snap) => onChange(sortNewest(snap.docs.map(mapMarriageApplication))),
    (err) => { console.error('subscribeMarriageApplicationsForEntry:', err); onError?.(err) })
}

/** Applicant submission from the public page (signed-out). */
export async function submitMarriageApplication(token, { applicant, photoDataUrl, signatureDataUrl, changeRequests = [] }) {
  if (!db || !token) throw new Error('Missing link')
  await updateDoc(doc(db, MARRIAGE_APPLICATIONS, token), {
    applicant: applicant || {},
    // "Suggest Change" requests on locked / pre-filled details: Pending Caring
    // Review. Nothing changes until Caring confirms (decideMarriageChangeRequest).
    changeRequests: Array.isArray(changeRequests) ? changeRequests : [],
    photoDataUrl: photoDataUrl || '',
    signatureDataUrl: signatureDataUrl || '',
    declarationAccepted: true,
    status: 'submitted',
    submittedAt: Timestamp.now(),
  })
}

// ── Marriage Lifecycle Pipeline (utils/marriagePipeline.js) ──────────────────
// 13 stages stored on the application as pipeline.stages.<key>; PCS facts the
// signed-out pages can't read are mirrored as pipeline.facts by staff screens.

/** Record (rec) or clear (null) one stage. rec.status defaults to 'completed'. */
export async function setMarriageStage(token, key, rec, by = '', extraUpdates = {}) {
  if (!db || !token || !key) throw new Error('Missing stage')
  const value = rec ? { ...rec, status: rec.status || 'completed', completedAt: nowIso(), by: by || '' } : deleteField()
  await updateDoc(doc(db, MARRIAGE_APPLICATIONS, token), { [`pipeline.stages.${key}`]: value, ...extraUpdates })
  // Verification (Stage 4) and Pastoral Approval (Stage 10) → submitted details into PCS.
  if (rec && (rec.status || 'completed') === 'completed' && (key === 'verification' || key === 'pastoralApproval')) {
    await syncVerifiedApplicationToPcs('marriage', token, { stage: key === 'verification' ? 'verified' : 'approved', by })
  }
  return rec ? value : null
}

/**
 * Founder / Senior Pastor: close an old marriage application as Completed without
 * recording its remaining stages. It also becomes 'approved', so it leaves the
 * review lists; the earlier status is kept for undoMarriageCompleted. The Marriage
 * event and PCS are not touched.
 */
export async function markMarriageCompleted(app, { by = '', note = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  await updateDoc(doc(db, MARRIAGE_APPLICATIONS, app.id), {
    'pipeline.completed': { at: nowIso(), by: by || '', note: String(note || '').trim(), prevStatus: app.status || 'submitted' },
    ...(app.status === 'approved' ? {} : { status: 'approved', decidedBy: by || '', decidedAt: Timestamp.now() }),
  })
}

export async function undoMarriageCompleted(app) {
  if (!db || !app?.id) throw new Error('Missing application')
  const prev = app.pipeline?.completed?.prevStatus || 'approved'
  await updateDoc(doc(db, MARRIAGE_APPLICATIONS, app.id), {
    'pipeline.completed': deleteField(),
    ...(prev === 'approved' ? {} : { status: prev, decidedBy: deleteField(), decidedAt: deleteField() }),
  })
}

/** Mirror the couple's PCS baptism / membership onto the application. */
export async function setMarriagePipelineFacts(token, facts) {
  if (!db || !token) return
  await updateDoc(doc(db, MARRIAGE_APPLICATIONS, token), { 'pipeline.facts': { ...facts, updatedAt: nowIso() } })
}

/**
 * Stage 5: the Caring Director's meeting, with its required agenda item "Schedule
 * Premarital Counselling" — the counsellor, centre and dates go onto the application
 * (the form's counselling answers) as well as the stage record.
 */
export async function recordMarriageDirectorMeeting(app, rec, by = '') {
  const side = app.status === 'pending' ? 'prefill' : 'applicant'
  return setMarriageStage(app.id, 'directorMeeting', rec, by, {
    [`${side}.counsellorName`]: String(rec.counsellorName || '').trim(),
    [`${side}.counsellingCentre`]: String(rec.counsellingCentre || '').trim(),
    [`${side}.counsellingSchedule`]: String(rec.counsellingSchedule || '').trim(),
  })
}

/** Stage 10: Pastoral Approval is also the decision on the application. */
export async function recordMarriagePastoralApproval(app, rec, by = '') {
  return setMarriageStage(app.id, 'pastoralApproval', rec, by, rec
    ? { status: 'approved', decidedBy: rec.approvedBy || by || '', decidedAt: Timestamp.now() }
    : { status: 'submitted', decidedBy: deleteField(), decidedAt: deleteField() })
}

/**
 * Stage 6: ask the applicant's Cell Leader to sign the application on My Workspace
 * (workspace_notifications type 'marriage_cell_signoff'). Their signature lands on
 * the application as cellLeaderEndorsement (method 'digital').
 */
export async function requestMarriageCellSignoff(app, { coupleName = '', cellName = '', cellGroup = null, cellLeaderName = '', leaderPersonId = '', by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  let leaderEmail = ''
  if (leaderPersonId) {
    const p = await getDoc(doc(db, 'people', leaderPersonId)).catch(() => null)
    leaderEmail = p?.exists() ? String(p.data().email || '') : ''
  }
  const account = await findCellLeaderAccount({ cellGroup, cellLeaderName, leaderEmail })
  // The signature is always asked for; a still-valid Cell Leader Interview only
  // spares the leader the questions (the notification carries it).
  const { interview, types } = await cellLeaderInterviewContext(app.pcsEntryId, 'marriage', { cellGroup, cellName })
  const prev = app.cellLeaderRequest
  if (prev?.notificationId && prev.status === 'Requested') {
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, prev.notificationId), { status: 'cancelled', respondedAt: nowIso() }).catch(() => {})
  }
  const notifRef = doc(collection(db, WORKSPACE_NOTIFICATIONS))
  const request = {
    status: 'Requested', cellName: cellName || '', cellLeaderName: cellLeaderName || '',
    recipientName: account?.name || '', recipientUid: account?.id || '',
    recipientEmail: String(account?.email || leaderEmail || '').trim().toLowerCase(),
    notificationId: notifRef.id, requestedBy: by || 'unknown', requestedAt: nowIso(),
  }
  await setDoc(notifRef, {
    type: 'marriage_cell_signoff', status: 'pending', applicationId: app.id,
    candidatePcsId: app.pcsEntryId || '', cellGroupId: cellGroup?.id || '',
    interviewTypes: interview ? ['marriage'] : types,
    interview: interview ? { id: interview.id, at: interview.at || '', leaderName: interview.leaderName || '' } : null,
    coupleName: coupleName || '', candidateCell: cellName || '', cellLeaderName: cellLeaderName || '',
    recipientName: request.recipientName, recipientUid: request.recipientUid, recipientEmail: request.recipientEmail,
    createdBy: request.requestedBy, createdAt: Timestamp.now(),
    respondedAt: '', respondedBy: '', responseNote: '',
  })
  await updateDoc(doc(db, MARRIAGE_APPLICATIONS, app.id), { cellLeaderRequest: request })
  return { request, account }
}

/** The signed-in cell leader's pending marriage-application signatures, live. */
export function subscribeMyMarriageSignoffs({ uid, email }, onChange) {
  if (!db || (!uid && !email)) { onChange([]); return () => {} }
  const lists = { uid: [], email: [] }
  const emit = () => {
    const seen = new Set()
    onChange([...lists.uid, ...lists.email].filter((n) => !seen.has(n.id) && seen.add(n.id)))
  }
  const map = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: toDate(d.data().createdAt) }))
  const base = [where('type', '==', 'marriage_cell_signoff'), where('status', '==', 'pending')]
  const unsubs = []
  if (uid) unsubs.push(onSnapshot(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientUid', '==', uid), ...base),
    (s) => { lists.uid = map(s); emit() }, (e) => console.error('subscribeMyMarriageSignoffs(uid):', e)))
  const em = String(email || '').trim().toLowerCase()
  if (em) unsubs.push(onSnapshot(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientEmail', '==', em), ...base),
    (s) => { lists.email = map(s); emit() }, (e) => console.error('subscribeMyMarriageSignoffs(email):', e)))
  return () => unsubs.forEach((u) => u())
}

/** The cell leader signs (digital signature + note). Rules: only the leader it was sent to. */
export async function submitMarriageCellSignoff(notif, { signatureDataUrl = '', notes = '', by = '', uid = '', interviewId = '', answers = null, questions = null }) {
  if (!db || !notif?.id || !notif.applicationId) throw new Error('Missing request')
  const at = nowIso()
  const batch = writeBatch(db)
  batch.update(doc(db, MARRIAGE_APPLICATIONS, notif.applicationId), {
    cellLeaderEndorsement: {
      status: 'endorsed', method: 'digital', at, leaderName: by || notif.cellLeaderName || 'Cell Leader', uid: uid || '',
      signatureDataUrl: signatureDataUrl || '', notes: String(notes || '').trim(), by: by || '',
      ...(interviewId ? { interviewId } : {}), ...(answers ? { answers } : {}), ...(questions ? { questions } : {}),
    },
    'cellLeaderRequest.status': 'Completed',
    'cellLeaderRequest.respondedAt': at,
  })
  batch.update(doc(db, WORKSPACE_NOTIFICATIONS, notif.id), {
    status: 'completed', respondedAt: at, respondedBy: by || '', responseNote: String(notes || '').trim(),
  })
  await batch.commit()
}

/**
 * Caring records the Cell Leader's physical signature on the printed form (optional
 * photo of the signed page), or clears the endorsement (endorsed = false).
 */
export async function recordMarriageCellSignoffByStaff(app, { endorsed = true, leaderName = '', signedOn = '', imageDataUrl = '', by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  const at = nowIso()
  const req = app.cellLeaderRequest || {}
  await updateDoc(doc(db, MARRIAGE_APPLICATIONS, app.id), {
    cellLeaderEndorsement: endorsed
      ? { status: 'endorsed', method: 'physical', at: signedOn || at, leaderName: leaderName || req.cellLeaderName || '', recordedBy: by || '', by: by || '', signedPageDataUrl: imageDataUrl || '' }
      : { status: '' },
    ...(endorsed && req.status === 'Requested' ? { 'cellLeaderRequest.status': 'Completed', 'cellLeaderRequest.respondedAt': at } : {}),
  })
  if (endorsed && req.notificationId && req.status === 'Requested') {
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, req.notificationId), {
      status: 'completed', respondedAt: at, respondedBy: by || '', responseNote: 'Physical signature recorded by Caring',
    }).catch((e) => console.error('close marriage sign-off ribbon:', e))
  }
}

const splitFullName = (full) => {
  const parts = String(full || '').trim().split(/\s+/).filter(Boolean)
  return {
    firstName: parts[0] || '',
    middleName: parts.length > 2 ? parts.slice(1, -1).join(' ') : '',
    lastName: parts.length > 1 ? parts[parts.length - 1] : '',
  }
}

/**
 * Caring confirms or rejects one "Suggest Change" request on a marriage application.
 * Rejecting only marks it. Confirming applies it:
 *  - a couple name (bride / groom / applicant / partner) → the application, the
 *    Marriage event's participant (its Official Name, `legalName`) and that person's
 *    PCS Official Name (caring_pcs.legalName; the everyday `name` that attendance is
 *    matched on is left alone);
 *  - any other detail → the application only.
 * Returns { warnings: [what could not be updated] }.
 */
export async function decideMarriageChangeRequest(token, requestId, decision, decidedBy = '') {
  if (!db || !token || !requestId) throw new Error('Missing request')
  const ref = doc(db, MARRIAGE_APPLICATIONS, token)
  const snap = await getDoc(ref)
  if (!snap.exists()) throw new Error('Application not found')
  const app = snap.data()
  const list = Array.isArray(app.changeRequests) ? app.changeRequests : []
  const req = list.find((r) => r.id === requestId)
  if (!req || req.status !== 'pending') throw new Error('This request was already decided')
  const confirmed = decision === 'confirm'
  const updates = {
    changeRequests: list.map((r) => (r.id === requestId
      ? { ...r, status: confirmed ? 'confirmed' : 'rejected', decidedBy, decidedAt: new Date().toISOString() }
      : r)),
  }
  const warnings = []
  let historyPcsId = '' // whose PCS Activity History records an accepted change
  const value = String(req.suggested || '').trim()
  if (confirmed && value) {
    const pre = app.prefill || {}
    const isName = ['brideName', 'groomName', 'applicantName', 'partnerName'].includes(req.field)
    if (!isName) {
      updates[`${app.status === 'pending' ? 'prefill' : 'applicant'}.${req.field}`] = value
      // Dec 2026: an accepted detail also goes to its source record: the Marriage
      // event (wedding date / place / pastor, re-saved so PCS stays in sync) or
      // that person's PCS member profile.
      const evField = MARRIAGE_CHANGE_EVENT_FIELDS[req.field]
      if (evField) {
        const evId = app.linkedEventId
        if (!evId) warnings.push('the Marriage event (none linked)')
        else {
          try {
            const evSnap = await getDoc(doc(db, CARING_EVENTS, evId))
            if (evSnap.exists()) {
              const ev = mapCaringEvent(evSnap)
              await saveCaringEvent({ ...ev, [evField]: value }, { previous: ev, savedBy: decidedBy || ev.updatedBy || '' })
              historyPcsId = app.pcsEntryId || ''
            } else warnings.push('the Marriage event')
          } catch (err) {
            console.warn('decideMarriageChangeRequest event field:', err?.code || err)
            warnings.push('the Marriage event')
          }
        }
      } else {
        const target = marriageChangeProfileTarget(req.field)
        if (target) {
          try {
            const pcsId = target.side === 'applicant' ? app.pcsEntryId : await marriagePartnerPcsId(app)
            const pcsSnap = pcsId ? await getDoc(doc(db, CARING_PCS_COLLECTION, pcsId)) : null
            const visitorId = (target.side === 'applicant' && app.visitorId) || (pcsSnap?.exists() ? pcsSnap.data().visitorId : '')
            if (!pcsId) warnings.push('the partner\'s PCS profile (not on PCS)')
            else if (!visitorId) warnings.push('the PCS profile (no member profile)')
            else {
              await setDoc(doc(db, MEMBER_PROFILES_COLLECTION, visitorId),
                { [target.profileField]: value, updatedAt: Timestamp.now(), updatedBy: decidedBy || 'Marriage application' }, { merge: true })
              historyPcsId = pcsId
            }
          } catch (err) {
            console.warn('decideMarriageChangeRequest profile:', err?.code || err)
            warnings.push('the PCS profile')
          }
        }
      }
    } else {
      const side = req.field === 'applicantName' ? 'applicant'
        : req.field === 'partnerName' ? 'partner'
        : (req.field === 'brideName') === (pre.applicantRole === 'bride') ? 'applicant' : 'partner'
      const split = splitFullName(value)
      updates[`prefill.${req.field}`] = value
      updates[`prefill.${side === 'applicant' ? 'applicantName' : 'partnerName'}`] = value
      if (side === 'applicant') {
        Object.assign(updates, { 'prefill.firstName': split.firstName, 'prefill.middleName': split.middleName, 'prefill.lastName': split.lastName })
        if (app.status !== 'pending') {
          Object.assign(updates, { 'applicant.legalFullName': value, 'applicant.firstName': split.firstName, 'applicant.middleName': split.middleName, 'applicant.lastName': split.lastName })
        }
      } else if (app.status !== 'pending') {
        Object.assign(updates, { 'applicant.partnerLegalFullName': value, 'applicant.partnerFirstName': split.firstName, 'applicant.partnerMiddleName': split.middleName, 'applicant.partnerLastName': split.lastName })
      }

      // That person on the Marriage event (their Official Name there) …
      let pcsId = side === 'applicant' ? app.pcsEntryId : ''
      if (app.linkedEventId) {
        try {
          const evRef = doc(db, CARING_EVENTS, app.linkedEventId)
          const evSnap = await getDoc(evRef)
          const participants = evSnap.exists() ? (evSnap.data().participants || []) : []
          const isMe = (r) => !!r?.pcsEntryId && r.pcsEntryId === app.pcsEntryId
          const rowIdx = participants.findIndex((r) => isMe(r) || isMe(r.spouse))
          let next = null
          if (rowIdx >= 0) {
            const row = participants[rowIdx]
            const meIsRow = isMe(row)
            const rename = (r) => { if (side === 'partner' && r?.pcsEntryId) pcsId = r.pcsEntryId; return { ...r, legalName: value } }
            if (side === 'applicant') {
              next = participants.map((r, i) => (i !== rowIdx ? r : meIsRow ? rename(r) : { ...r, spouse: rename(r.spouse) }))
            } else if (meIsRow && row.spouse) {
              next = participants.map((r, i) => (i === rowIdx ? { ...r, spouse: rename(r.spouse) } : r))
            } else if (!meIsRow) {
              next = participants.map((r, i) => (i === rowIdx ? rename(r) : r))
            } else if (participants.length === 2 && !participants.some((r) => r.spouse)) {
              // Couple added as two separate rows: the partner is the other row.
              next = participants.map((r, i) => (i !== rowIdx ? rename(r) : r))
            }
          }
          if (next) await updateDoc(evRef, { participants: next })
          else warnings.push('the Marriage event (partner not found on it)')
        } catch (err) {
          console.warn('decideMarriageChangeRequest event:', err?.code || err)
          warnings.push('the Marriage event')
        }
      }
      // … and their PCS profile's Official Name.
      if (pcsId) {
        try {
          await updateDoc(doc(db, CARING_PCS_COLLECTION, pcsId), {
            legalName: value, legalNameParts: split,
            legalNameSource: 'Marriage application (Caring confirmed change)',
            legalNameVerifiedAt: Timestamp.now(), updatedAt: Timestamp.now(),
          })
          historyPcsId = pcsId
        } catch (err) {
          console.warn('decideMarriageChangeRequest PCS:', err?.code || err)
          warnings.push('the PCS profile')
        }
      }
    }
  }
  await updateDoc(ref, updates)
  // Activity History on that person's PCS profile (caring_pcs.changeHistory).
  if (historyPcsId) {
    await updateDoc(doc(db, CARING_PCS_COLLECTION, historyPcsId), {
      changeHistory: arrayUnion({
        at: new Date().toISOString(), label: req.label || req.field, from: String(req.current || ''), to: value,
        by: decidedBy || '', source: 'Marriage application',
      }),
    }).catch((err) => console.warn('decideMarriageChangeRequest history:', err?.code || err))
  }
  return { warnings }
}

// Suggested-change field → what it updates when Caring accepts it.
const MARRIAGE_CHANGE_EVENT_FIELDS = { marriageDate: 'date', marriagePlace: 'venue', solemnizationPastor: 'officiant' }
const MARRIAGE_CHANGE_PROFILE_FIELDS = {
  dob: 'dob', phone: 'phone', occupation: 'occupation', education: 'education', currentAddress: 'currentPlace',
  fatherName: 'fatherName', motherName: 'motherName', permHouse: 'permanentAddress', baptismDate: 'baptismDate',
  gender: 'gender', email: 'email',
}
/** { side, profileField } for a person field ('dob' / 'partnerDob' …), else null. */
function marriageChangeProfileTarget(field) {
  if (MARRIAGE_CHANGE_PROFILE_FIELDS[field]) return { side: 'applicant', profileField: MARRIAGE_CHANGE_PROFILE_FIELDS[field] }
  const m = /^partner([A-Z].*)$/.exec(field || '')
  const base = m ? m[1][0].toLowerCase() + m[1].slice(1) : ''
  return base && MARRIAGE_CHANGE_PROFILE_FIELDS[base] && !['gender', 'email'].includes(base)
    ? { side: 'partner', profileField: MARRIAGE_CHANGE_PROFILE_FIELDS[base] } : null
}
/** The partner's PCS entry: from the pipeline facts, else their row on the Marriage event. */
async function marriagePartnerPcsId(app) {
  const fromFacts = app.pipeline?.facts?.partnerPcsEntryId
  if (fromFacts) return fromFacts
  if (!app.linkedEventId) return ''
  const evSnap = await getDoc(doc(db, CARING_EVENTS, app.linkedEventId)).catch(() => null)
  if (!evSnap?.exists()) return ''
  const ev = { id: evSnap.id, ...evSnap.data() }
  const isMe = (r) => !!r?.pcsEntryId && r.pcsEntryId === app.pcsEntryId
  const row = (ev.participants || []).find((r) => isMe(r) || isMe(r.spouse))
  if (!row) return ''
  return (isMe(row) ? (row.spouse?.pcsEntryId || couplePartnerOf(ev, row)?.pcsEntryId) : row.pcsEntryId) || ''
}

export async function updateMarriageApplication(token, data) {
  if (!db || !token) return
  await updateDoc(doc(db, MARRIAGE_APPLICATIONS, token), data)
}

export async function deleteMarriageApplication(token) {
  if (!db || !token) return
  await deleteDoc(doc(db, MARRIAGE_APPLICATIONS, token))
}

const APPLICATION_COLLECTIONS = {
  marriage: [MARRIAGE_APPLICATIONS, mapMarriageApplication],
  baptism: [BAPTISM_APPLICATIONS, mapBaptismApplication],
  membership: [MEMBERSHIP_APPLICATIONS, (d) => {
    const data = d.data()
    return { id: d.id, ...data, createdAt: toDate(data.createdAt), expiresAt: toDate(data.expiresAt), submittedAt: toDate(data.submittedAt), decidedAt: toDate(data.decidedAt) }
  }],
  dedication: [DEDICATION_APPLICATIONS, mapDedicationApplication],
}

// Every office list, ribbon and bell reads applications through this feed, so a
// withheld application (withheld: true — Withhold on a ribbon row) drops out of all
// of them in one place. The PCS profile reads its own via the *ForEntry feeds.
export function subscribeApplicationsByStatus(type, statuses, onChange, onError) {
  const cfg = APPLICATION_COLLECTIONS[type]
  if (!db || !cfg) { onChange([]); return () => {} }
  const [name, map] = cfg
  return onSnapshot(query(collection(db, name), where('status', 'in', statuses)),
    (snap) => onChange(snap.docs.map(map).filter((a) => !a.withheld)
      .sort((a, b) => (b.submittedAt?.getTime?.() || 0) - (a.submittedAt?.getTime?.() || 0))),
    (err) => { console.error(`subscribeApplicationsByStatus(${type}):`, err); onError?.(err) })
}

// ── Member-level shared documents (utils/sharedDocuments.js) ─────────────────
// person_documents/{pcsEntryId}: photo / ID proof / baptism certificate handed in
// with any Baptism, Membership or Marriage application, kept once per person and
// copied onto every open application of theirs as `sharedDocuments` (the public
// forms read only their own application). Staff screens run the sync
// (components/caring/SharedDocumentsSync.jsx): signed-out applicants can't write here.
const PERSON_DOCUMENTS = 'person_documents'
const SHARED_DOC_TYPES = ['baptism', 'membership', 'marriage']

/** Live vault of one person (null when nothing is on file yet). */
export function subscribePersonDocuments(pcsEntryId, onChange, onError) {
  if (!db || !pcsEntryId) { onChange(null); return () => {} }
  return onSnapshot(doc(db, PERSON_DOCUMENTS, pcsEntryId),
    (snap) => onChange(snap.exists() ? snap.data() : null),
    (err) => { console.error('subscribePersonDocuments:', err); onError?.(err) })
}

async function readPersonDocuments(pcsEntryId) {
  const snap = await getDoc(doc(db, PERSON_DOCUMENTS, pcsEntryId))
  return snap.exists() ? snap.data() : null
}

/** For a new application: the documents already on file (+ the photo pre-attached).
 *  Never blocks creating the link: an unreadable vault just means nothing shared. */
async function sharedDocumentsPayload(pcsEntryId) {
  let shared = {}
  try { if (db && pcsEntryId) shared = vaultToSharedDocuments((await readPersonDocuments(pcsEntryId))?.documents) } catch (e) {
    console.warn('sharedDocumentsPayload:', e?.code || e)
  }
  return { sharedDocuments: shared, photoDataUrl: shared.photo?.url || '' }
}

/** Copy the vault onto every open application of the person (rejected / closed ones
 *  are left as they were). An unsubmitted link without a photo gets the shared one. */
export async function linkSharedDocumentsToApplications(pcsEntryId, documents) {
  if (!db || !pcsEntryId) return 0
  const shared = vaultToSharedDocuments(documents)
  let n = 0
  for (const type of SHARED_DOC_TYPES) {
    const [name] = APPLICATION_COLLECTIONS[type]
    const snap = await getDocs(query(collection(db, name), where('pcsEntryId', '==', pcsEntryId)))
    for (const d of snap.docs) {
      const a = d.data()
      if (a.status === 'rejected' || a.closedAt) continue
      const upd = {}
      if (JSON.stringify(a.sharedDocuments || {}) !== JSON.stringify(shared)) upd.sharedDocuments = shared
      if (a.status === 'pending' && !a.photoDataUrl && shared.photo?.url) upd.photoDataUrl = shared.photo.url
      if (!Object.keys(upd).length) continue
      await updateDoc(d.ref, upd).then(() => { n++ }).catch((e) => console.error(`linkSharedDocumentsToApplications(${type}):`, e))
    }
  }
  return n
}

/**
 * One submitted application → the person's vault (new or newer documents only),
 * then out to their other open applications. Stamps `sharedDocsFingerprint` on the
 * application so an unchanged one is skipped next time. Returns true if the vault changed.
 */
export async function syncApplicationSharedDocuments(type, app) {
  if (!db || !app?.id || !app.pcsEntryId || !SHARED_DOC_TYPES.includes(type)) return false
  const docs = extractApplicationDocuments(type, app)
  const fp = sharedDocsFingerprint(docs)
  if (app.sharedDocsFingerprint === fp) return false
  const current = await readPersonDocuments(app.pcsEntryId)
  const { vault, changed } = mergeIntoVault(current?.documents, docs)
  if (changed) {
    await setDoc(doc(db, PERSON_DOCUMENTS, app.pcsEntryId), {
      pcsEntryId: app.pcsEntryId,
      displayName: applicationDisplayName(app) || current?.displayName || '',
      documents: vault,
      updatedAt: nowIso(),
    }, { merge: true })
  }
  // Backfill: link what is on file to the person's other open applications (also
  // the first time an older application is seen, so existing ones get linked).
  if (changed || (current?.documents && !app.sharedDocsFingerprint)) await linkSharedDocumentsToApplications(app.pcsEntryId, vault)
  const [name] = APPLICATION_COLLECTIONS[type]
  await updateDoc(doc(db, name, app.id), { sharedDocsFingerprint: fp })
  return changed
}

/** Membership ID card printed + deleted: the vault keeps only "printed copy on file". */
async function markSharedIdProofPurged(token, url) {
  const app = (await getDoc(doc(db, MEMBERSHIP_APPLICATIONS, token))).data()
  if (!app?.pcsEntryId) return
  const current = await readPersonDocuments(app.pcsEntryId)
  const cur = current?.documents?.idProof
  if (!cur || (cur.url && url && cur.url !== url)) return
  const documents = { ...current.documents, idProof: { purged: true, physical: true, source: cur.source || { type: 'membership', label: 'Membership application' }, at: nowIso() } }
  await setDoc(doc(db, PERSON_DOCUMENTS, app.pcsEntryId), { documents, updatedAt: nowIso() }, { merge: true })
  await linkSharedDocumentsToApplications(app.pcsEntryId, documents)
}

/** Office decision on any application type (status, notes, linked event, …).
 *  Approving also syncs the applicant's Family Details back to their profile. */
/**
 * Certificate of Baptism — details Caring fills in at Print / Download when they are
 * missing: Father's / Mother's Name, Date of Birth (yyyy-MM-dd) and the Certificate
 * Number. Saved to member_profiles (and the PCS entry's dob), and onto the person's
 * latest Baptism application (applicant.* + certificateNo). Blank values are skipped,
 * so nothing already recorded is cleared. Returns the values written.
 */
/** The person's latest Baptism application (not cancelled / rejected) as a snapshot, or null. */
async function latestBaptismApplicationDoc(pcsEntryId) {
  if (!db || !pcsEntryId) return null
  const snap = await getDocs(query(collection(db, BAPTISM_APPLICATIONS), where('pcsEntryId', '==', pcsEntryId)))
  const ms = (d) => d.data().submittedAt?.toMillis?.() || d.data().createdAt?.toMillis?.() || 0
  return snap.docs.filter((d) => !['cancelled', 'rejected'].includes(d.data().status)).sort((a, b) => ms(b) - ms(a))[0] || null
}

/**
 * Certificate fields as the person's Baptism application has them (the applicant's
 * answer, else its PCS pre-fill): { fatherName, motherName, dob, certificateNo } —
 * '' where the application has nothing. Used to pre-fill "Complete the certificate".
 */
export async function getBaptismApplicationCertificateFields(pcsEntryId) {
  const d = await latestBaptismApplicationDoc(pcsEntryId).catch(() => null)
  return resolveCertificateFields({ application: d?.data() || null })
}

/**
 * Certificates with their four details (parents, date of birth, certificate number)
 * resolved from the person's Baptism application first, then what each certificate
 * already carries from the member profile / PCS (resolveCertificateFields). `apps[i]`
 * = an application already in hand for certs[i]; otherwise the latest one is read.
 * The status line, "Complete the certificate" and the PDF all start from this.
 */
export async function withApplicationCertificateFields(certs, apps = []) {
  return Promise.all((certs || []).map(async (c, i) => {
    const application = apps[i] || (c?.pcsEntryId ? (await latestBaptismApplicationDoc(c.pcsEntryId).catch(() => null))?.data() || null : null)
    return { ...c, ...resolveCertificateFields({ application, cert: c }) }
  }))
}

/** `applicationId` = the application on the Baptism event, when the caller knows it. */
export async function saveBaptismCertificateDetails({ pcsEntryId = '', visitorId = '', applicationId = '', fatherName, motherName, dob, certificateNo }, updatedBy = '') {
  if (!db) throw new Error('Database not available')
  const clean = (v) => String(v ?? '').trim()
  const values = {}
  if (clean(fatherName)) values.fatherName = clean(fatherName)
  if (clean(motherName)) values.motherName = clean(motherName)
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean(dob))) values.dob = clean(dob)
  if (clean(certificateNo)) values.baptismCertificateNo = clean(certificateNo)
  if (!Object.keys(values).length) return values
  let vid = visitorId
  if (!vid && pcsEntryId) vid = (await getDoc(doc(db, CARING_PCS_COLLECTION, pcsEntryId)).catch(() => null))?.data()?.visitorId || ''
  if (!vid) throw new Error('This person has no PCS profile to save to.')
  await upsertMemberProfile(vid, values, updatedBy)
  if (pcsEntryId && values.dob) await updatePCSEntry(pcsEntryId, { dob: values.dob }).catch((e) => console.warn('PCS dob', e))
  // The Baptism application record: the one on the event, else the latest not cancelled.
  if (pcsEntryId || applicationId) {
    try {
      const linked = applicationId ? await getDoc(doc(db, BAPTISM_APPLICATIONS, applicationId)) : null
      const app = linked?.exists() ? linked : await latestBaptismApplicationDoc(pcsEntryId)
      if (app) {
        const upd = {}
        if (values.fatherName) upd['applicant.fatherName'] = values.fatherName
        if (values.motherName) upd['applicant.motherName'] = values.motherName
        if (values.dob) upd['applicant.dob'] = values.dob
        if (values.baptismCertificateNo) {
          upd.certificateNo = values.baptismCertificateNo
          // The same number saved again keeps its first date.
          if (app.data().certificateNo !== values.baptismCertificateNo || !app.data().certificateNoAt) upd.certificateNoAt = nowIso()
        }
        if (Object.keys(upd).length) await updateDoc(app.ref, upd)
      }
    } catch (e) {
      // The stage is read from the application: a failed write must not look saved.
      if (applicationId) throw e
      console.warn('Baptism application certificate details', e)
    }
  }
  return values
}

/** Stage 7: tick / untick one printout (BAPTISM_PRINTOUTS key) as printed. */
export async function setBaptismPrintout(app, key, printed, { by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), {
    [`certificatePrints.${key}`]: printed ? { at: nowIso(), by: by || 'Caring' } : deleteField(),
  })
}

/** Stage 9: Caring marks the Certificate of Baptism handed over. Ends the application's
 *  work; the date is also kept on the member profile (PCS → Baptised). */
export async function markBaptismCertificateIssued(app, { by = '' } = {}) {
  if (!db || !app?.id) throw new Error('Missing application')
  const at = nowIso()
  const visitorId = app.visitorId || (app.pcsEntryId ? (await getPCSEntryById(app.pcsEntryId))?.visitorId : '') || ''
  if (visitorId) await upsertMemberProfile(visitorId, { baptismCertificateIssuedAt: at }, by)
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), { certificateIssued: { at, by: by || 'Caring' } })
}

export async function updateApplication(type, token, data) {
  const cfg = APPLICATION_COLLECTIONS[type]
  if (!db || !cfg || !token) return
  await updateDoc(doc(db, cfg[0], token), data)
  if (data?.status === 'approved') {
    await syncApplicationFamilyToProfile(type, token)
    await syncVerifiedApplicationToPcs(type, token, { stage: 'approved', by: data.decidedBy || '' })
  }
}

/**
 * On approval: merge the applicant's submitted spouse / children (applicant.family,
 * see utils/familyDetails.js) into member_profiles/{visitorId}. Marriage
 * applications sync children only — the partner becomes the spouse when the
 * wedding is recorded as a Caring > Events marriage, not at approval. Best-effort:
 * a failure is recorded on the application (familySyncError), never thrown, so it
 * can't undo or block the approval itself.
 */
async function syncApplicationFamilyToProfile(type, token) {
  const ref = doc(db, APPLICATION_COLLECTIONS[type][0], token)
  try {
    const snap = await getDoc(ref)
    const app = snap.exists() ? snap.data() : null
    const family = app?.applicant?.family
    if (!family || !app.visitorId) return
    const profile = await getMemberProfile(app.visitorId)
    const patch = mergeFamilyIntoProfile(profile || {}, family, { includeSpouse: type !== 'marriage' })
    if (!patch) return
    await upsertMemberProfile(app.visitorId, patch, 'application-approval')
    await updateDoc(ref, { familySyncedAt: Timestamp.now(), familySyncError: '' })
  } catch (err) {
    console.error('syncApplicationFamilyToProfile:', err)
    updateDoc(ref, { familySyncError: String(err?.message || err) }).catch(() => {})
  }
}

const APPLICATION_TITLE = { baptism: 'Baptism', membership: 'Membership', marriage: 'Marriage', dedication: 'Baby Dedication' }
const PCS_ENTRY_CONTACT_FIELDS = ['phone', 'email', 'dob', 'nativity', 'currentPlace']

/**
 * Verified / Approved application → PCS Member Profile, by category (see
 * utils/applicationPcsSync.js): Contact & Personal, Personal, Spiritual, the verified
 * Official Name, and one Activity History line. Safe merge: only blank PCS fields
 * are filled. Runs on approval (updateApplication / updateMembershipApplication /
 * Marriage Pastoral Approval) and at the Membership / Marriage Verification stage;
 * running it again changes nothing. Best-effort: never throws.
 * stage: 'approved' | 'verified'.
 */
export async function syncVerifiedApplicationToPcs(type, token, { stage = 'approved', by = '' } = {}) {
  const cfg = APPLICATION_COLLECTIONS[type]
  if (!db || !cfg || !token) return
  try {
    const snap = await getDoc(doc(db, cfg[0], token))
    if (!snap.exists()) return
    const app = { id: snap.id, ...snap.data() }
    if (app.status === 'pending') return // nothing submitted yet
    for (const target of applicationPcsTargets(type, app)) {
      const pcsId = target.side === 'applicant' ? app.pcsEntryId : await marriagePartnerPcsId(app)
      if (!pcsId) continue
      const pcsRef = doc(db, CARING_PCS_COLLECTION, pcsId)
      const pcsSnap = await getDoc(pcsRef)
      if (!pcsSnap.exists()) continue
      const pcs = pcsSnap.data()
      const visitorId = pcs.visitorId || (target.side === 'applicant' ? app.visitorId : '') || ''
      const [profile, visitor, person] = await Promise.all([
        visitorId ? getDoc(doc(db, MEMBER_PROFILES_COLLECTION, visitorId)).then((d) => (d.exists() ? d.data() : {})).catch(() => ({})) : {},
        visitorId ? getDoc(doc(db, DELIGHT_VISITORS_COLLECTION, visitorId)).then((d) => (d.exists() ? d.data() : {})).catch(() => ({})) : {},
        pcs.personId ? getDoc(doc(db, PEOPLE_COLLECTION, pcs.personId)).then((d) => (d.exists() ? d.data() : {})).catch(() => ({})) : {},
      ])
      // What the PCS profile shows now: member profile, else PCS entry / visitor / People.
      const current = (f) => profile[f] || (PCS_ENTRY_CONTACT_FIELDS.includes(f) ? pcs[f] || visitor[f] : '') || person[f] || ''
      let baptismInProcess = !!profile.baptismScheduledEventId
      if (!baptismInProcess) {
        const bq = await getDocs(query(collection(db, BAPTISM_APPLICATIONS), where('pcsEntryId', '==', pcsId))).catch(() => null)
        baptismInProcess = (bq?.docs || []).some((d) => { const a = d.data(); return !a.withheld && ['submitted', 'info_requested', 'approved'].includes(a.status) })
      }
      const patch = mergeVerifiedValues(target.values, current, { baptismInProcess })
      const synced = Object.keys(patch)
      if (synced.length) {
        const stamp = { updatedAt: Timestamp.now(), updatedBy: by || `${APPLICATION_TITLE[type]} application` }
        if (visitorId) await setDoc(doc(db, MEMBER_PROFILES_COLLECTION, visitorId), { ...patch, ...stamp }, { merge: true })
        else if (pcs.personId) await updateDoc(doc(db, PEOPLE_COLLECTION, pcs.personId), { ...patch, updatedAt: Timestamp.now() })
      }

      // Verified Official Name (forms / certificates); the Display Name is left alone.
      const pcsPatch = {}
      const official = String(target.officialName || '').trim()
      if (official) {
        const parts = official.split(/\s+/)
        const split = { firstName: parts[0] || '', middleName: parts.length > 2 ? parts.slice(1, -1).join(' ') : '', lastName: parts.length > 1 ? parts[parts.length - 1] : '' }
        const source = `${APPLICATION_TITLE[type]} application (${stage === 'verified' ? 'verified' : 'approved'})`
        if (!String(pcs.legalName || '').trim()) {
          Object.assign(pcsPatch, { legalName: official, legalNameParts: split, legalNameSource: source, legalNameVerifiedAt: Timestamp.now() })
          synced.push('legalName')
        } else if (pcs.legalName.trim().toLowerCase() === official.toLowerCase() && !pcs.legalNameVerifiedAt) {
          Object.assign(pcsPatch, { legalNameSource: source, legalNameVerifiedAt: Timestamp.now() })
        }
      }

      // Activity History: one line per application and stage.
      const refKey = `${type}:${app.id}:${stage}`
      if (!(pcs.changeHistory || []).some((c) => c?.ref === refKey)) {
        pcsPatch.changeHistory = arrayUnion({
          at: new Date().toISOString(), kind: 'verified', ref: refKey, by: by || '',
          label: `${APPLICATION_TITLE[type]} Application ${stage === 'verified' ? 'verified' : 'approved'}`,
          summary: synced.length ? describeSyncedFields(synced) : '',
        })
      }
      if (Object.keys(pcsPatch).length) await updateDoc(pcsRef, { ...pcsPatch, updatedAt: Timestamp.now() })
    }
  } catch (err) {
    console.error('syncVerifiedApplicationToPcs:', type, err)
  }
}

/** One PCS person's applications of a type, newest first (any status). */
export function subscribeApplicationsForEntry(type, pcsEntryId, onChange, onError) {
  const cfg = APPLICATION_COLLECTIONS[type]
  if (!db || !cfg || !pcsEntryId) { onChange([]); return () => {} }
  const [name, map] = cfg
  return onSnapshot(query(collection(db, name), where('pcsEntryId', '==', pcsEntryId)),
    (snap) => onChange(snap.docs.map(map).sort((a, b) => (b.createdAt?.getTime?.() || 0) - (a.createdAt?.getTime?.() || 0))),
    (err) => { console.error(`subscribeApplicationsForEntry(${type}):`, err); onError?.(err) })
}

// ─── PCS duplicate merge ──────────────────────────────────────────────────────
// Folds duplicate PCS entries into one master profile (see utils/pcsDedupe.js):
//  • blank master fields are filled from the duplicates; follow-ups, Away
//    periods and manual ministries are combined;
//  • Baptism / Membership / Dedication applications and Caring Events participant
//    rows that pointed at a duplicate now point at the master;
//  • the duplicate's member_profiles details fill blanks on the master's;
//  • the duplicate is archived (status inactive, mergedInto = master id) — never
//    hard-deleted — and its visitorId is kept on the master (mergedVisitorIds).
// Attendance is recorded by name / visitor id on the attendance sheets, so it is
// not moved; the master's own records carry on as before.
const PCS_MERGE_FILL_FIELDS = ['phone', 'email', 'dob', 'nativity', 'currentPlace', 'serviceAttended', 'howKnown',
  'attendedDate', 'membershipNumber', 'memberSince', 'leadershipPosition', 'displayName', 'personId', 'year']
const MEMBER_PROFILE_FILL_FIELDS = ['phone', 'email', 'dob', 'nativity', 'currentPlace', 'gender', 'baptised', 'baptismDate',
  'baptismPlace', 'baptismChurch', 'maritalStatus', 'marriageDate', 'spouseName', 'spouseVisitorId', 'previousChurchName',
  'previousChurchPlace', 'membershipStatus', 'permanentAddress', 'photoUrl', 'hasKids']

export async function mergePCSEntries(masterId, duplicateIds, mergedBy = '') {
  if (!db || !masterId || !duplicateIds?.length) return { moved: 0 }
  const load = async (id) => { const s = await getDoc(doc(db, CARING_PCS_COLLECTION, id)); return s.exists() ? { id: s.id, raw: s.data() } : null }
  const master = await load(masterId)
  if (!master) throw new Error('Master profile not found')
  const dups = (await Promise.all(duplicateIds.filter((id) => id !== masterId).map(load))).filter(Boolean)
  const blank = (v) => v === undefined || v === null || String(v).trim() === ''

  // 1. Master fields + combined lists
  const patch = {}
  const followUps = [...(master.raw.followUps || [])]
  const awayPeriods = [...(master.raw.awayPeriods || [])]
  const ministries = [...(master.raw.ministries || [])]
  const mergedVisitorIds = new Set(master.raw.mergedVisitorIds || [])
  dups.forEach(({ raw }) => {
    PCS_MERGE_FILL_FIELDS.forEach((k) => { if (blank(patch[k] ?? master.raw[k]) && !blank(raw[k])) patch[k] = raw[k] })
    ;(raw.followUps || []).forEach((f) => { if (!followUps.some((x) => x.at === f.at && x.note === f.note)) followUps.push(f) })
    ;(raw.awayPeriods || []).forEach((a) => { if (!awayPeriods.some((x) => x.from === a.from && x.to === a.to)) awayPeriods.push(a) })
    ;(raw.ministries || []).forEach((m) => {
      const key = String(m?.ministry || '').toLowerCase()
      if (key && !ministries.some((x) => String(x?.ministry || '').toLowerCase() === key)) ministries.push(m)
    })
    if (raw.visitorId && raw.visitorId !== master.raw.visitorId) mergedVisitorIds.add(raw.visitorId)
  })
  followUps.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))
  await updateDoc(doc(db, CARING_PCS_COLLECTION, masterId), {
    ...plain({ ...patch, followUps, awayPeriods, ministries, mergedVisitorIds: [...mergedVisitorIds] }),
    updatedAt: Timestamp.now(),
  })

  // 2. Applications → master
  let moved = 0
  const dupIds = dups.map((d) => d.id)
  for (const coll of [BAPTISM_APPLICATIONS, MEMBERSHIP_APPLICATIONS, DEDICATION_APPLICATIONS, MARRIAGE_APPLICATIONS]) {
    for (const id of dupIds) {
      const snap = await getDocs(query(collection(db, coll), where('pcsEntryId', '==', id))).catch(() => null)
      for (const d of snap?.docs || []) {
        await updateDoc(d.ref, { pcsEntryId: masterId, visitorId: master.raw.visitorId || '', personId: master.raw.personId || '' })
        moved++
      }
    }
  }

  // 3. Caring Events participant references → master
  const evSnap = await getDocs(collection(db, CARING_EVENTS)).catch(() => null)
  const swap = (p) => (p && dupIds.includes(p.pcsEntryId) ? { ...p, pcsEntryId: masterId, visitorId: master.raw.visitorId || p.visitorId || '' } : p)
  for (const d of evSnap?.docs || []) {
    const parts = d.data().participants || []
    const touched = parts.some((p) => dupIds.includes(p.pcsEntryId) || dupIds.includes(p.spouse?.pcsEntryId) || (p.parents || []).some((x) => dupIds.includes(x.pcsEntryId)))
    if (!touched) continue
    const next = parts.map((p) => ({ ...swap(p), ...(p.spouse ? { spouse: swap(p.spouse) } : {}), ...(p.parents ? { parents: p.parents.map(swap) } : {}) }))
    await updateDoc(d.ref, { participants: plain(next) })
    moved++
  }

  // 4. member_profiles: duplicate's details fill blanks on the master's
  if (master.raw.visitorId) {
    const masterProfile = (await getMemberProfile(master.raw.visitorId).catch(() => null)) || {}
    const fill = {}
    for (const { raw } of dups) {
      if (!raw.visitorId || raw.visitorId === master.raw.visitorId) continue
      const p = await getMemberProfile(raw.visitorId).catch(() => null)
      if (!p) continue
      MEMBER_PROFILE_FILL_FIELDS.forEach((k) => { if (blank(fill[k] ?? masterProfile[k]) && !blank(p[k])) fill[k] = p[k] })
      if (!(masterProfile.children || []).length && (p.children || []).length && !fill.children) fill.children = p.children
    }
    if (Object.keys(fill).length) await upsertMemberProfile(master.raw.visitorId, fill, mergedBy)
  }

  // 5. Archive the duplicates
  for (const id of dupIds) {
    await updateDoc(doc(db, CARING_PCS_COLLECTION, id), {
      status: 'inactive', mergedInto: masterId, removedAt: Timestamp.now(), removedBy: `merge: ${mergedBy || 'unknown'}`,
    })
    deleteDoc(doc(db, PCS_LOOKUP_COLLECTION, id)).catch(() => {})
  }
  return { moved, archived: dupIds.length }
}

// ─── People Directory duplicate merge (TEMPORARY tool) ────────────────────────
// Backs components/people/DuplicateFinder.jsx (Founder-only). Folds duplicate
// directory entries (see getMergedPeopleDirectory) into one master profile that has
// a D-Light visitor record (visitor-first rule). Nothing is hard-deleted by a merge:
//  • the master gets one People record (adopting a duplicate's, or created), with
//    blanks filled from the duplicates;
//  • duplicate People / visitor records are stamped mergedInto (the directory then
//    skips them and routes anything that pointed at them to the master);
//  • PCS entries are merged with mergePCSEntries, or re-linked if the master had none;
//  • cell roster rows are renamed + relinked; a second row in the SAME cell is
//    archived (inactive, mergedInto) and its meeting attendance moved to the kept row;
//  • department / worship team rows are renamed + relinked;
//  • Sunday report name lists (not Others — those are unidentified) rename the given
//    alias names to the master's, and per-person Sunday records are re-pointed.
const SUNDAY_NAME_LIST_FIELDS = ['nonCell', 'newComers', 'pastoralAttendees', 'secondWeekAttendeesNames', 'thirdWeekAttendeesNames', 'fourthWeekAttendeesNames']
const SUNDAY_NAME_MAP_FIELDS = ['sundayCellAttendance', 'sundayCellAway']
const nameNorm = (n) => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ')

/** The D-Light visitor record behind a directory entry, if any. The PCS entry's own
 *  visitorId comes first: PCS profile details (member_profiles), photo and
 *  applications are keyed on it, so the merged profile must keep that one. */
export function directoryEntryVisitorId(e) {
  return e?.pcs?.visitorId || e?._visitorIds?.[0] ||
    e?.cells?.find((c) => c.visitorId)?.visitorId ||
    e?.deptTeams?.find((t) => t.visitorId)?.visitorId ||
    e?.worshipTeams?.find((t) => t.visitorId)?.visitorId || ''
}

/** Replace alias names with toName in one name list; null when nothing changed. */
function renameInList(arr, fromNorms, toName) {
  if (!Array.isArray(arr)) return null
  const toKey = nameNorm(toName)
  let changed = false
  let haveTo = false
  const out = []
  for (const n of arr) {
    const k = nameNorm(n)
    const isAlias = fromNorms.has(k)
    if (isAlias || k === toKey) {
      if (isAlias) changed = true
      if (haveTo) { changed = true; continue } // same person listed twice — keep one
      haveTo = true
      out.push(isAlias ? toName : n)
    } else out.push(n)
  }
  return changed ? out : null
}

async function rewriteSundayReportNames(fromNorms, toName) {
  if (!fromNorms.size) return 0
  const snap = await getDocs(collection(db, SUNDAY_REPORTS_COLLECTION))
  let touched = 0
  for (const d of snap.docs) {
    const data = d.data()
    const patch = {}
    SUNDAY_NAME_LIST_FIELDS.forEach((f) => { const next = renameInList(data[f], fromNorms, toName); if (next) patch[f] = next })
    SUNDAY_NAME_MAP_FIELDS.forEach((f) => {
      Object.entries(data[f] || {}).forEach(([cellId, arr]) => {
        const next = renameInList(arr, fromNorms, toName)
        if (next) patch[`${f}.${cellId}`] = next
      })
    })
    // An Others name an older report linked to this person (identified) — rename it too.
    const linked = data.othersLinked || {}
    const linkedAliases = (data.others || []).filter((n) => fromNorms.has(nameNorm(n)) && linked[String(n).trim().toLowerCase()])
    if (linkedAliases.length) {
      const next = renameInList(data.others, new Set(linkedAliases.map(nameNorm)), toName)
      if (next) {
        patch.others = next
        const nextLinked = { ...linked }
        linkedAliases.forEach((n) => {
          const k = String(n).trim().toLowerCase()
          nextLinked[nameNorm(toName)] = nextLinked[k]
          delete nextLinked[k]
        })
        patch.othersLinked = nextLinked
      }
    }
    if (Object.keys(patch).length) { await updateDoc(d.ref, patch); touched++ }
  }
  return touched
}

/** Move one roster row's cell-meeting attendance to another row of the same cell. */
async function moveCellRowAttendance(cellId, fromRowId, toRowId, name) {
  const reports = await getDocs(query(collection(db, CELL_REPORTS_COLLECTION), where('cellId', '==', cellId)))
  let touched = 0
  for (const r of reports.docs) {
    const att = await getDocs(cellReportAttendeesRef(r.id))
    const from = att.docs.filter((a) => a.data().memberId === fromRowId)
    if (!from.length) continue
    const hasTo = fromRowId !== toRowId && att.docs.some((a) => a.data().memberId === toRowId)
    for (const a of from) {
      if (hasTo) await deleteDoc(a.ref) // already counted under the kept row
      else await updateDoc(a.ref, { memberId: toRowId, name })
    }
    if (hasTo) await updateDoc(r.ref, { membersAttended: att.docs.length - from.length })
    touched++
  }
  if (fromRowId !== toRowId) {
    const svc = await getDocs(query(collection(db, SUNDAY_SVC_ATTENDANCE), where('cellId', '==', cellId)))
    for (const d of svc.docs) {
      const ids = d.data().presentIds || []
      if (!ids.includes(fromRowId)) continue
      await updateDoc(d.ref, { presentIds: [...new Set(ids.map((x) => (x === fromRowId ? toRowId : x)))] })
    }
  }
  return touched
}

// ─── Name change → attendance history ────────────────────────────────────────
// Cell-meeting and Sunday attendance are matched by NAME, so editing someone's
// name orphaned all their past attendance (Kingston/Mercy, Nov 2026). Every name
// edit now rewrites the old name to the new one in:
//  • cell_reports/{id}/attendees of the person's cell(s) — rows linked by memberId
//    (the roster row id) always; name-only rows only when no other roster row in
//    that cell shares the name — plus the report's awayNames;
//  • sunday_reports.sundayCellAttendance / sundayCellAway under the person's cell(s);
//  • the church-wide Sunday name lists (Non Cell, New Comers, …) only when no other
//    person in the church goes by the old name.
// Old names also come from the attendee rows themselves (memberId still points at
// the roster row), so running it with no oldNames repairs an earlier rename.

const ATTENDANCE_NAME_SUNDAY_LISTS = ['nonCell', 'newComers', 'pastoralAttendees', 'secondWeekAttendeesNames', 'thirdWeekAttendeesNames', 'fourthWeekAttendeesNames']

/** Normalized names every OTHER person in the church uses (cell rosters + PCS). */
async function namesUsedByOthers(visitorId, rowIds) {
  const used = new Set()
  const [members, pcs] = await Promise.all([
    getDocs(collectionGroup(db, 'members')).catch(() => null),
    getDocs(collection(db, PCS_LOOKUP_COLLECTION)).catch(() => null),
  ])
  // Can't see everyone → can't prove the name is unique; the caller then leaves the
  // church-wide lists alone rather than risk taking a namesake's attendance.
  if (!members || !pcs) return null
  members.docs.forEach((d) => {
    const m = d.data()
    if (rowIds.has(d.id) || (visitorId && m.visitorId === visitorId) || m.status === 'inactive') return
    used.add(nameNorm(m.name))
  })
  pcs.docs.forEach((d) => {
    const p = d.data()
    if (visitorId && p.visitorId === visitorId) return
    used.add(nameNorm(p.name))
  })
  return used
}

/**
 * Carry a person's name change into their cell + Sunday attendance history.
 * `oldNames` = name(s) they were recorded under (may be empty — then the old names
 * are discovered from their cell attendee rows). Returns counts + the old names used.
 * Throws on a write failure so the caller can tell the user.
 */
export async function cascadeNameChangeToAttendance({ visitorId = '', pcsEntryId = '', personId = '', cellRowIds = [], cellRows: extraRows = [], oldNames = [], newName }) {
  const toName = String(newName || '').trim()
  if (!db || !toName) return { cellReports: 0, sundayReports: 0, caringEvents: 0, oldNames: [] }
  // 0) Caring events (Baptism / Dedication / Marriage) — matched by id, not name.
  const caringEvents = await renamePersonInCaringEvents({ visitorId, pcsEntryId, personId, newName: toName })
  const toKey = nameNorm(toName)

  // The person's cell roster rows → { rowId, cellId }.
  const rows = []
  if (visitorId) {
    const docs = await getCellMembersByVisitorId(visitorId)
    docs.forEach((d) => { if (d.ref.parent.parent) rows.push({ rowId: d.id, cellId: d.ref.parent.parent.id, name: d.name }) })
  }
  // Roster rows the caller already knows (e.g. a member with no visitor record).
  extraRows.forEach((r) => { if (r?.rowId && r?.cellId && !rows.some((x) => x.rowId === r.rowId)) rows.push(r) })
  const rowIds = new Set([...rows.map((r) => r.rowId), ...cellRowIds.filter(Boolean)])
  const cellIds = [...new Set(rows.map((r) => r.cellId))]

  const fromNorms = new Set(oldNames.map(nameNorm).filter((k) => k && k !== toKey))

  // 1) Cell meeting attendance. A cell this user can't read (e.g. D Light) is skipped
  //    so the Sunday part still runs; the error is re-thrown at the end.
  let cellReports = 0
  let cellError = null
  for (const cellId of cellIds) try {
    const roster = await getDocs(collection(db, CELL_GROUPS_COLLECTION, cellId, 'members'))
    const otherRosterNames = new Set(roster.docs.filter((d) => !rowIds.has(d.id)).map((d) => nameNorm(d.data().name)))
    const reports = await getDocs(query(collection(db, CELL_REPORTS_COLLECTION), where('cellId', '==', cellId)))
    // First pass: learn old names from rows linked to this person by memberId.
    const perReport = []
    for (const r of reports.docs) {
      const att = await getDocs(cellReportAttendeesRef(r.id))
      perReport.push({ r, att })
      att.docs.forEach((a) => {
        const { memberId, name } = a.data()
        const k = nameNorm(name)
        if (rowIds.has(memberId) && k && k !== toKey && !otherRosterNames.has(k)) fromNorms.add(k)
      })
    }
    for (const { r, att } of perReport) {
      let touched = false
      for (const a of att.docs) {
        const { memberId, name } = a.data()
        const k = nameNorm(name)
        if (k === toKey) continue
        const mine = rowIds.has(memberId) || (!memberId && fromNorms.has(k) && !otherRosterNames.has(k))
        if (!mine) continue
        await updateDoc(a.ref, { name: toName })
        touched = true
      }
      const away = r.data().awayNames
      if (Array.isArray(away)) {
        const safe = new Set([...fromNorms].filter((k) => !otherRosterNames.has(k)))
        const next = safe.size ? renameInList(away, safe, toName) : null
        if (next) { await updateDoc(r.ref, { awayNames: next }); touched = true }
      }
      if (touched) cellReports++
    }
  } catch (err) { cellError = cellError || err }

  // 2) Sunday reports.
  let sundayReports = 0
  if (fromNorms.size) {
    const usedElsewhere = await namesUsedByOthers(visitorId, rowIds)
    const globalNorms = new Set(usedElsewhere ? [...fromNorms].filter((k) => !usedElsewhere.has(k)) : [])
    // Per-cell lists are scoped to the person's own cell, so only a same-cell
    // namesake blocks them.
    const cellSafe = {}
    for (const cellId of cellIds) {
      const roster = await getDocs(collection(db, CELL_GROUPS_COLLECTION, cellId, 'members')).catch(() => null)
      if (!roster) continue
      const others = new Set(roster.docs.filter((d) => !rowIds.has(d.id)).map((d) => nameNorm(d.data().name)))
      cellSafe[cellId] = new Set([...fromNorms].filter((k) => !others.has(k)))
    }
    const snap = await getDocs(collection(db, SUNDAY_REPORTS_COLLECTION))
    for (const d of snap.docs) {
      const data = d.data()
      const patch = {}
      if (globalNorms.size) {
        ATTENDANCE_NAME_SUNDAY_LISTS.forEach((f) => { const next = renameInList(data[f], globalNorms, toName); if (next) patch[f] = next })
      }
      SUNDAY_NAME_MAP_FIELDS.forEach((f) => {
        cellIds.forEach((cellId) => {
          if (!cellSafe[cellId]?.size) return
          const next = renameInList(data[f]?.[cellId], cellSafe[cellId], toName)
          if (next) patch[`${f}.${cellId}`] = next
        })
      })
      if (Object.keys(patch).length) { await updateDoc(d.ref, patch); sundayReports++ }
    }
  }

  if (cellError) throw cellError
  return { cellReports, sundayReports, caringEvents, oldNames: [...fromNorms] }
}

/**
 * Merge duplicate directory entries into `master`. `renameNames` = alias names whose
 * Sunday attendance should be credited to the master (the caller leaves out names
 * another, unrelated person also uses). `onProgress(text)` reports each step.
 */
export async function mergeDirectoryProfiles({ master, duplicates, cellGroups = [], renameNames = [], by = '', onProgress = () => {} }) {
  if (!db || !master || !duplicates?.length) throw new Error('Nothing to merge')
  // The kept profile's visitor record — its own, else one a duplicate brings. Long-time
  // members often predate Visitor Entry and have none at all; merging existing records
  // adds no new name, so that's allowed (MV stays '' and nothing is keyed on it).
  const MV = directoryEntryVisitorId(master) || duplicates.map(directoryEntryVisitorId).find(Boolean) || ''
  const name = String(master.name || '').trim()
  // Only rows that are really this person's are renamed / re-linked / folded. A roster,
  // team or PCS row that reached an entry through a shared family phone ("Sarah Nag"
  // on "Blessy Ng"'s profile) is left alone — renaming it is what made ticking Blessy
  // on Sunday also tick Sarah.
  const own = (owner) => (r) => !r || namesCompatible(r.name, owner.name) || namesCompatible(r.name, name)
  const ownRowsOnly = (e) => ({
    ...e,
    cells: (e.cells || []).filter(own(e)),
    deptTeams: (e.deptTeams || []).filter(own(e)),
    worshipTeams: (e.worshipTeams || []).filter(own(e)),
    pcs: own(e)(e.pcs) ? e.pcs : null,
  })
  master = ownRowsOnly(master)
  duplicates = duplicates.map(ownRowsOnly)
  const stamp = { mergedAt: Timestamp.now(), mergedBy: by || 'unknown' }
  const blank = (v) => v === undefined || v === null || String(v).trim() === ''
  const result = { people: 0, visitors: 0, pcs: 0, cellRows: 0, teamRows: 0, cellReports: 0, sundayReports: 0, sundayRecords: 0 }

  // 1. One People record for the master. Every blank field is filled from the
  //    duplicates (their own People docs first, then what the directory shows),
  //    ministries are combined, and each old spelling is kept in `aliases`.
  onProgress('Master profile…')
  let MP = master.personId || ''
  const adopted = !MP ? duplicates.find((d) => d.personId) : null
  if (adopted) MP = adopted.personId
  const masterDoc = MP ? (await getPerson(MP)) || {} : {}
  const dupDocs = (await Promise.all(duplicates.filter((d) => d.personId && d.personId !== MP).map((d) => getPerson(d.personId)))).filter(Boolean)
  const ENTRY_TO_PERSON = { phone: 'phone', email: 'email', dob: 'dob', nativity: 'nativity', currentPlace: 'currentPlace',
    attendedDate: 'firstVisitDate', serviceAttended: 'serviceAttended', howKnown: 'howKnown', baptised: 'baptised',
    maritalStatus: 'maritalStatus', membershipStatus: 'membershipStatus', membershipNumber: 'membershipNumber', leadershipPosition: 'leadershipPosition' }
  const sources = [
    ...dupDocs,
    ...duplicates.map((d) => Object.fromEntries(Object.entries(ENTRY_TO_PERSON).map(([from, to]) => [to, d[from]]))),
  ]
  const masterHas = { ...Object.fromEntries(Object.entries(ENTRY_TO_PERSON).map(([from, to]) => [to, master[from]])), ...masterDoc }
  const fill = {}
  PERSON_FIELDS.forEach((k) => {
    if (['name', 'stage', 'visitorId', 'ministries'].includes(k)) return
    if (!blank(masterHas[k])) return
    const src = sources.find((x) => !blank(x?.[k]))
    if (src) fill[k] = src[k]
  })
  const ministries = [...(masterDoc.ministries || master.ministries || [])]
  sources.forEach((x) => (Array.isArray(x?.ministries) ? x.ministries : []).forEach((m) => {
    const key = String(m?.ministry || m || '').toLowerCase()
    if (key && !ministries.some((y) => String(y?.ministry || y || '').toLowerCase() === key)) ministries.push(m)
  }))
  if (ministries.length) fill.ministries = ministries
  const aliases = [...new Set([
    ...(masterDoc.aliases || []),
    master.pcs?.name, ...(master.cells || []).map((c) => c.name),
    ...duplicates.flatMap((d) => [d.name, d.pcs?.name, ...(d.cells || []).map((c) => c.name), ...(d.deptTeams || []).map((t) => t.name), ...(d.worshipTeams || []).map((t) => t.name)]),
    ...dupDocs.flatMap((x) => x.aliases || []),
  ].map((n) => String(n || '').trim()).filter((n) => n && nameNorm(n) !== nameNorm(name)))]
  const withVid = (o) => (MV ? { ...o, visitorId: MV } : o) // never blank out an existing link
  if (MP) {
    await updateDoc(doc(db, PEOPLE_COLLECTION, MP), withVid({
      ...plain(fill), name, aliases, mergedInto: deleteField(), mergedIntoVisitorId: deleteField(),
      lastUpdatedAt: serverTimestamp(), lastUpdatedBy: by,
    }))
  } else if (MV) {
    MP = await addPerson({
      name, phone: master.phone || '', email: master.email || '', dob: master.dob || '', nativity: master.nativity || '',
      currentPlace: master.currentPlace || '', firstVisitDate: master.attendedDate || '', serviceAttended: master.serviceAttended || '',
      howKnown: master.howKnown || '', ...plain(fill), visitorId: MV, createdSource: 'merge',
    }, by)
    await updateDoc(doc(db, PEOPLE_COLLECTION, MP), { aliases })
  }

  const masterRows = new Map((master.cells || []).filter((c) => c.status !== 'inactive').map((c) => [c.cellId, c]))
  let masterPcsId = master.pcs?.id || ''
  const dupIds = new Set()
  for (const d of duplicates) {
    onProgress(`Merging ${d.name || 'record'}…`)
    if (d.personId) dupIds.add(d.personId)
    ;(d._visitorIds || []).forEach((v) => dupIds.add(v))
    ;(d.cells || []).forEach((c) => dupIds.add(c.id))

    if (d.personId && d.personId !== MP) {
      await updateDoc(doc(db, PEOPLE_COLLECTION, d.personId), { mergedInto: MP, mergedIntoVisitorId: MV, ...stamp })
      result.people++
    }
    for (const vid of d._visitorIds || []) {
      if (vid === MV) continue // MV is set whenever any duplicate has a visitor record
      await updateDoc(doc(db, DELIGHT_VISITORS_COLLECTION, vid), { mergedInto: MV, isArchived: true, ...stamp })
      result.visitors++
    }
    if (d.pcs?.id && d.pcs.id !== masterPcsId) {
      if (masterPcsId) await mergePCSEntries(masterPcsId, [d.pcs.id], by)
      else { await updatePCSEntry(d.pcs.id, withVid({ personId: MP, name })); masterPcsId = d.pcs.id }
      result.pcs++
    }
    for (const c of d.cells || []) {
      const rowRef = doc(db, CELL_GROUPS_COLLECTION, c.cellId, 'members', c.id)
      const keep = masterRows.get(c.cellId)
      if (keep && keep.id !== c.id) {
        const [fromSnap, keepSnap] = await Promise.all([getDoc(rowRef), getDoc(doc(db, CELL_GROUPS_COLLECTION, c.cellId, 'members', keep.id))])
        const from = fromSnap.data() || {}, kept = keepSnap.data() || {}
        const rowFill = {}
        ;['phone', 'email', 'birthday', 'anniversary', 'locality', 'address', 'occupation', 'role', 'notes'].forEach((k) => {
          if (blank(kept[k]) && !blank(from[k])) rowFill[k] = from[k]
        })
        if (!blank(from.since) && (blank(kept.since) || String(from.since) < String(kept.since))) rowFill.since = from.since // earliest join date
        if (Object.keys(rowFill).length) await updateDoc(keepSnap.ref, rowFill)
        await updateDoc(rowRef, { status: 'inactive', mergedInto: keep.id, ...stamp })
        result.cellReports += await moveCellRowAttendance(c.cellId, c.id, keep.id, name)
      } else {
        await updateDoc(rowRef, withVid({ name }))
        result.cellReports += await moveCellRowAttendance(c.cellId, c.id, c.id, name)
        if (!keep && c.status !== 'inactive') masterRows.set(c.cellId, c)
      }
      result.cellRows++
    }
    for (const t of d.deptTeams || []) {
      await updateDoc(doc(db, 'department_team_members', t.id), withVid({ name, ...(MP ? { personId: MP } : {}) }))
      result.teamRows++
    }
    for (const t of d.worshipTeams || []) {
      await updateDoc(doc(db, 'worship_team_members', t.id), withVid({ name, ...(MP ? { personId: MP } : {}) }))
      result.teamRows++
    }
  }
  onProgress('Profile details…')
  const dupVisitorIds = [...new Set(duplicates.flatMap((d) => [...(d._visitorIds || []), d.pcs?.visitorId]).filter((v) => v && v !== MV))]
  if (MV && dupVisitorIds.length) {
    const masterProfile = (await getMemberProfile(MV).catch(() => null)) || {}
    const profFill = {}
    for (const vid of dupVisitorIds) {
      const prof = await getMemberProfile(vid).catch(() => null)
      if (!prof) continue
      ;[...MEMBER_PROFILE_FILL_FIELDS, 'fatherName', 'motherName', 'ministryNotes', 'isFirstChurch'].forEach((k) => {
        if (blank(profFill[k] ?? masterProfile[k]) && !blank(prof[k])) profFill[k] = prof[k]
      })
      ;['children', 'parents', 'ministryHistory', 'membershipDocs'].forEach((k) => {
        if (!(masterProfile[k] || []).length && (prof[k] || []).length && !profFill[k]) profFill[k] = prof[k]
      })
    }
    if (Object.keys(profFill).length) await upsertMemberProfile(MV, profFill, by)
  }

  // Master's own roster/team rows: make sure they carry the master's name + ids.
  for (const c of master.cells || []) {
    if (c.name !== name || (MV && c.visitorId !== MV)) await updateDoc(doc(db, CELL_GROUPS_COLLECTION, c.cellId, 'members', c.id), withVid({ name }))
  }
  // PCS matches Sunday / cell attendance by its own name, the roster name and the
  // visitorId — all three now point at the kept profile.
  if (masterPcsId) await updatePCSEntry(masterPcsId, withVid({ name, ...(MP ? { personId: MP } : {}) }))

  // Cell groups led by a duplicate record now name the master as leader.
  for (const g of cellGroups) {
    if (g.leaderPersonId && dupIds.has(g.leaderPersonId)) {
      await updateDoc(doc(db, CELL_GROUPS_COLLECTION, g.id), { leader: name, leaderPersonId: MP || MV || g.leaderPersonId })
    }
  }

  // 2. Sunday history.
  onProgress('Sunday reports…')
  const fromNorms = new Set(renameNames.map(nameNorm).filter((k) => k && k !== nameNorm(name)))
  result.sundayReports = await rewriteSundayReportNames(fromNorms, name)
  for (const id of dupIds) {
    for (const field of ['personId', 'visitorId']) {
      const snap = await getDocs(query(collection(db, PERSON_SUNDAY_ATTENDANCE_COLLECTION), where(field, '==', id))).catch(() => null)
      for (const d of snap?.docs || []) {
        await updateDoc(d.ref, withVid({ name, ...(MP ? { personId: MP } : {}) }))
        result.sundayRecords++
      }
    }
  }
  return result
}

/** PCS entries archived by a merge (mergedInto set) — the Former panel's "Merged" list. */
export async function getMergedPCSEntries() {
  if (!db) return []
  const snap = await getDocs(query(collection(db, CARING_PCS_COLLECTION), where('status', '==', 'inactive')))
  return snap.docs.map(mapPCSDoc).filter(e => e.mergedInto)
}

/**
 * Undo a mistaken merge of two different people: bring the archived PCS entry `dupId`
 * back as its own profile. Reverses what mergePCSEntries / mergeDirectoryProfiles
 * stamped on that person's own records (PCS, People, D-Light visitor, an archived
 * cell row) and takes their visitor link back off the kept profile when it only had
 * it through the merge. Names rewritten in Sunday reports and rows renamed to the kept
 * person can't be told apart automatically; they're returned for a manual check.
 */
export async function unmergePCSEntry(dupId, by = '') {
  if (!db || !dupId) throw new Error('Nothing to undo')
  const dupSnap = await getDoc(doc(db, CARING_PCS_COLLECTION, dupId))
  if (!dupSnap.exists()) throw new Error('Profile not found')
  const dup = { id: dupSnap.id, ...dupSnap.data() }
  const masterId = dup.mergedInto
  if (!masterId) throw new Error('This profile was not merged')
  const masterSnap = await getDoc(doc(db, CARING_PCS_COLLECTION, masterId))
  const master = masterSnap.exists() ? { id: masterSnap.id, ...masterSnap.data() } : null
  const vid = dup.visitorId || ''
  const dupName = nameNorm(dup.name)
  const unstamp = { mergedInto: deleteField(), mergedAt: deleteField(), mergedBy: deleteField() }
  const result = { pcs: 0, people: 0, visitors: 0, cellRows: 0, unlinked: 0, toCheck: [] }

  // 1. The PCS entry itself
  await updateDoc(doc(db, CARING_PCS_COLLECTION, dupId), {
    status: 'active', mergedInto: deleteField(), removedAt: deleteField(), removedBy: deleteField(),
    unmergedAt: Timestamp.now(), unmergedBy: by || 'unknown',
  })
  await setDoc(doc(db, PCS_LOOKUP_COLLECTION, dupId), { visitorId: vid, name: dup.name || '', phone: dup.phone || '' }, { merge: true }).catch(() => {})
  if (master?.mergedVisitorIds?.includes(vid)) {
    await updateDoc(masterSnap.ref, { mergedVisitorIds: master.mergedVisitorIds.filter((v) => v !== vid) })
  }
  result.pcs++

  // 2. D-Light visitor record
  if (vid) {
    const vSnap = await getDoc(doc(db, DELIGHT_VISITORS_COLLECTION, vid))
    if (vSnap.exists() && vSnap.data().mergedInto) {
      await updateDoc(vSnap.ref, { ...unstamp, isArchived: false })
      result.visitors++
    }
  }

  // 3. People records: theirs (stamped mergedInto) back on, their name off the kept one's aliases
  const peopleSnap = await getDocs(collection(db, PEOPLE_COLLECTION))
  const people = peopleSnap.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }))
  const masterPerson = people.find((p) => !p.mergedInto && ((master?.personId && p.id === master.personId) || (master?.visitorId && p.visitorId === master.visitorId)))
  let dupPersonId = dup.personId && dup.personId !== master?.personId ? dup.personId : ''
  for (const p of people) {
    if (!p.mergedInto && !p.mergedIntoVisitorId) continue
    const mine = (dupPersonId && p.id === dupPersonId) || (vid && p.visitorId === vid) || nameNorm(p.name) === dupName
    const intoMaster = !masterPerson || p.mergedInto === masterPerson.id
    if (!mine || !intoMaster) continue
    await updateDoc(p.ref, { ...unstamp, mergedIntoVisitorId: deleteField(), ...(vid ? { visitorId: vid } : {}) })
    dupPersonId = dupPersonId || p.id
    result.people++
  }
  if (dupPersonId && dup.personId !== dupPersonId) await updateDoc(dupSnap.ref, { personId: dupPersonId })
  if (masterPerson) {
    const patch = {}
    const aliases = (masterPerson.aliases || []).filter((a) => nameNorm(a) !== dupName)
    if (aliases.length !== (masterPerson.aliases || []).length) patch.aliases = aliases
    // The kept profile only carries this visitorId because the merge gave it theirs.
    if (vid && masterPerson.visitorId === vid) { patch.visitorId = ''; result.unlinked++ }
    if (Object.keys(patch).length) await updateDoc(masterPerson.ref, patch)
  }
  if (vid && master?.visitorId === vid) { await updateDoc(masterSnap.ref, { visitorId: '' }); result.unlinked++ }

  // 4. Cell roster rows: an archived row of theirs comes back; rows now carrying the
  //    kept person's name but this visitorId were theirs before the merge renamed them.
  const groups = await getDocs(collection(db, CELL_GROUPS_COLLECTION))
  for (const g of groups.docs) {
    const rows = await getDocs(collection(db, CELL_GROUPS_COLLECTION, g.id, 'members'))
    for (const r of rows.docs) {
      const m = r.data()
      if (m.mergedInto && m.mergedAt && (nameNorm(m.name) === dupName || (vid && m.visitorId === vid))) {
        await updateDoc(r.ref, { ...unstamp, status: 'active' })
        result.cellRows++
      } else if (vid && m.visitorId === vid && master && nameNorm(m.name) === nameNorm(master.name)) {
        result.toCheck.push(`Cell "${g.data().cellName || g.id}" roster row named ${m.name}`)
      }
    }
  }
  return result
}

/**
 * Delete a directory entry that is only an empty duplicate: its People and/or visitor
 * records, when nothing else (PCS, cell roster, teams) hangs off it.
 */
export async function deleteDirectoryProfile(entry) {
  if (!db || !entry) return
  if (entry.pcs || entry.cells?.length || entry.deptTeams?.length || entry.worshipTeams?.length) {
    throw new Error('This profile has PCS, cell or team records — merge it instead of deleting.')
  }
  if (entry.personId) await deleteDoc(doc(db, PEOPLE_COLLECTION, entry.personId))
  for (const vid of entry._visitorIds || []) await deleteDoc(doc(db, DELIGHT_VISITORS_COLLECTION, vid))
}

/**
 * On approval, copy what the applicant gave onto their PCS profile. Now the safe,
 * category-based sync (syncVerifiedApplicationToPcs): only blank PCS fields are
 * filled, e.g. gender and parents' names, which the Certificate of Baptism prints.
 * Kept for the existing callers; running it again changes nothing.
 */
// Fields an edited Baptism application carries to the PCS profile (member_profiles;
// dob / email also onto the PCS entry). Phone and Cell Group are left to PCS itself:
// phone keys People lookups, and a cell is a roster move (one-cell rule).
const BAPTISM_EDIT_PCS_FIELDS = ['fatherName', 'motherName', 'dob', 'gender', 'maritalStatus', 'spouseName', 'email']

/**
 * Caring edits a submitted Baptism application (typos / missing details).
 * `values` = the full edited set (BAPTISM_FIELDS keys incl. first/middle/last name);
 * only fields that differ from what the application showed are written, onto
 * applicant.* (a cleared field also clears its PCS pre-fill copy). `officeNotes` too.
 * Changed identity fields then go to PCS, overwriting a PCS value only when it is
 * blank or still the application's old value — anything PCS recorded on its own is
 * kept and reported in `kept`. Official Name: PCS legalName follows only when it was
 * this application's old name. Returns { changed, synced, kept }.
 */
export async function saveBaptismApplicationEdits(app, { values = {}, officeNotes, photoDataUrl } = {}, by = '') {
  if (!db || !app?.id) throw new Error('Application not found')
  const s = (v) => String(v ?? '').trim()
  const old = (k) => (s(app.applicant?.[k]) ? s(app.applicant[k]) : s(app.prefill?.[k]))
  const changed = Object.keys(values).filter((k) => s(values[k]) !== old(k))
  const upd = {}
  for (const k of changed) {
    upd[`applicant.${k}`] = s(values[k])
    if (!s(values[k]) && s(app.prefill?.[k])) upd[`prefill.${k}`] = ''
  }
  const nameKeys = ['firstName', 'middleName', 'lastName']
  const oldOfficial = s(app.applicant?.legalFullName) || nameKeys.map(old).filter(Boolean).join(' ')
  const newOfficial = nameKeys.map((k) => (k in values ? s(values[k]) : old(k))).filter(Boolean).join(' ')
  if (changed.some((k) => nameKeys.includes(k))) upd['applicant.legalFullName'] = newOfficial
  if (officeNotes !== undefined && s(officeNotes) !== s(app.officeNotes)) upd.officeNotes = String(officeNotes)
  // Retake / Upload Photo: a JPEG data URL, like the public form stores.
  const newPhoto = typeof photoDataUrl === 'string' && /^data:image\//.test(photoDataUrl) && photoDataUrl !== app.photoDataUrl ? photoDataUrl : ''
  if (newPhoto) { upd.photoDataUrl = newPhoto; changed.push('photo') }
  if (!Object.keys(upd).length) return { changed: [], synced: [], kept: [] }
  upd.lastEditedAt = Timestamp.now()
  upd.lastEditedBy = by || ''
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), upd)

  // PCS sync of the changed identity fields.
  const synced = []; const kept = []
  if (!app.pcsEntryId) return { changed, synced, kept }
  const pcsRef = doc(db, CARING_PCS_COLLECTION, app.pcsEntryId)
  const pcsSnap = await getDoc(pcsRef)
  if (!pcsSnap.exists()) return { changed, synced, kept }
  const pcs = pcsSnap.data()
  const visitorId = pcs.visitorId || app.visitorId || ''
  const profile = visitorId ? await getDoc(doc(db, MEMBER_PROFILES_COLLECTION, visitorId)).then((d) => (d.exists() ? d.data() : {})).catch(() => ({})) : {}
  const current = (f) => s(profile[f]) || (PCS_ENTRY_CONTACT_FIELDS.includes(f) ? s(pcs[f]) : '')
  const profilePatch = {}; const pcsPatch = {}
  for (const f of BAPTISM_EDIT_PCS_FIELDS.filter((k) => changed.includes(k))) {
    const now = current(f)
    if (now && now.toLowerCase() !== old(f).toLowerCase()) { kept.push(f); continue }
    profilePatch[f] = s(values[f])
    if (['dob', 'email'].includes(f) && s(values[f])) pcsPatch[f] = f === 'dob' ? s(values[f]).slice(0, 10) : s(values[f])
    synced.push(f)
  }
  if (Object.keys(profilePatch).length && visitorId) {
    await setDoc(doc(db, MEMBER_PROFILES_COLLECTION, visitorId), { ...profilePatch, updatedAt: Timestamp.now(), updatedBy: by || 'Baptism application' }, { merge: true })
  }
  // New photo → PCS profile photo (Storage member_photos, as PcsTab saves it) and the
  // person's shared document vault, whose copy then reaches their other open applications.
  let photoError = ''
  if (newPhoto) {
    try {
      if (visitorId) {
        const blob = await (await fetch(newPhoto)).blob()
        const url = await uploadMemberPhoto(visitorId, new File([blob], 'photo.jpg', { type: blob.type || 'image/jpeg' }))
        if (url) {
          await setDoc(doc(db, MEMBER_PROFILES_COLLECTION, visitorId), { photoUrl: url, updatedAt: Timestamp.now(), updatedBy: by || 'Baptism application' }, { merge: true })
          if (pcs.personId) await updateDoc(doc(db, PEOPLE_COLLECTION, pcs.personId), { photoUrl: url, updatedAt: Timestamp.now() }).catch(() => {})
        }
      }
      const vault = (await readPersonDocuments(app.pcsEntryId).catch(() => null))?.documents || {}
      const documents = { ...vault, photo: { url: newPhoto, source: { type: 'baptism', label: sharedDocTypeLabel('baptism') }, at: nowIso() } }
      await setDoc(doc(db, PERSON_DOCUMENTS, app.pcsEntryId), { pcsEntryId: app.pcsEntryId, documents, updatedAt: nowIso() }, { merge: true })
      await linkSharedDocumentsToApplications(app.pcsEntryId, documents).catch((e) => console.warn('link photo', e))
      synced.push('photoUrl')
    } catch (e) {
      console.error('Baptism application photo → PCS', e)
      photoError = 'The photo was saved on the application, but could not be copied to PCS.'
    }
  }
  if (newOfficial && newOfficial !== oldOfficial && s(pcs.legalName).toLowerCase() === oldOfficial.toLowerCase() && oldOfficial) {
    const parts = { firstName: k0(values, 'firstName', old), middleName: k0(values, 'middleName', old), lastName: k0(values, 'lastName', old) }
    Object.assign(pcsPatch, { legalName: newOfficial, legalNameParts: parts, legalNameSource: 'Baptism application (edited by Caring)' })
    synced.push('legalName')
  }
  if (synced.length) {
    pcsPatch.changeHistory = arrayUnion({
      at: new Date().toISOString(), kind: 'verified', ref: `baptism:${app.id}:edit:${Date.now()}`, by: by || '',
      label: 'Baptism Application edited', summary: describeSyncedFields(synced),
    })
  }
  if (Object.keys(pcsPatch).length) await updateDoc(pcsRef, { ...pcsPatch, updatedAt: Timestamp.now() })
  return { changed, synced, kept, photoError }
}
const k0 = (values, k, old) => (k in values ? String(values[k] ?? '').trim() : old(k))

export async function syncApplicationToProfile(type, app, by = '') {
  if (!app?.id) return
  await syncVerifiedApplicationToPcs(type, app.id, { stage: 'approved', by })
}

// ─── Membership interview requests → Deacon workspace ribbon ─────────────────
// Stage 6 of the Membership Onboarding Pipeline: Caring / First Lady assign an
// active Deacon (a PCS person with deaconOffice.status 'Active') to interview a
// candidate. The request lives in two places:
//   • caring_pcs/<candidate>.membershipPipeline.interview — what the stepper shows;
//   • workspace_notifications/<id> — what puts the ribbon on the Deacon's My
//     Workspace, addressed to their app account (user_directory by email, then name).
// The Deacon answers from the ribbon; firestore.rules let only them change the
// status fields of both. Everything is onSnapshot-driven, so all workspaces update live.
const WORKSPACE_NOTIFICATIONS = 'workspace_notifications'

/** App account for a PCS person: user_directory by email, else exact name. */
export async function findAccountForPerson({ email, name } = {}) {
  if (!db) return null
  const em = String(email || '').trim().toLowerCase()
  if (em) {
    const byEmail = await firstDirectoryAccount('email', em).catch((e) => { console.error('account by email:', e); return null })
    if (byEmail && byEmail.status !== 'inactive') return byEmail
  }
  const nm = String(name || '').trim()
  if (nm) return getUserByName(nm).catch(() => null)
  return null
}

/**
 * Assign a Deacon to interview a candidate. Cancels any earlier pending request
 * for this candidate. Returns { interview, account } (account null = no app login).
 */
export async function requestMembershipInterview({ candidate, deacon, scheduledAt, notes = '', by = '', candidateCell = '' }) {
  if (!db || !candidate?.id || !deacon?.id) throw new Error('Missing candidate or deacon')
  const account = await findAccountForPerson({ email: deacon.email, name: deacon.name })
  const prev = candidate.membershipPipeline?.interview
  if (prev?.notificationId && prev.status === 'Requested') {
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, prev.notificationId), { status: 'cancelled', respondedAt: nowIso() }).catch(() => {})
  }
  const notifRef = doc(collection(db, WORKSPACE_NOTIFICATIONS))
  const interview = {
    status: 'Requested',
    deaconPcsId: deacon.id,
    deaconName: deacon.name || '',
    recipientUid: account?.id || '',
    recipientEmail: String(account?.email || deacon.email || '').trim().toLowerCase(),
    scheduledAt: scheduledAt || '',
    notes: String(notes || '').trim(),
    candidateCell: candidateCell || '',
    requestedBy: by || 'unknown',
    requestedAt: nowIso(),
    notificationId: notifRef.id,
    respondedAt: '', respondedBy: '', responseNote: '',
  }
  await setDoc(notifRef, {
    type: 'membership_interview',
    status: 'pending',
    candidatePcsId: candidate.id,
    candidateName: candidate.name || '',
    candidateCell: candidateCell || '',
    deaconPcsId: deacon.id,
    deaconName: deacon.name || '',
    recipientUid: interview.recipientUid,
    recipientEmail: interview.recipientEmail,
    scheduledAt: interview.scheduledAt,
    notes: interview.notes,
    createdBy: interview.requestedBy,
    createdAt: Timestamp.now(),
    respondedAt: '', respondedBy: '', responseNote: '',
  })
  await updateDoc(doc(db, CARING_PCS_COLLECTION, candidate.id), {
    'membershipPipeline.interview': interview,
    // Flat copies for reports / queries
    'membershipPipeline.interviewScheduledAt': interview.scheduledAt,
    'membershipPipeline.assignedDeaconId': deacon.id,
  })
  return { interview, account }
}

/** The signed-in Deacon's interview invitations (by uid and by email), live —
 *  pending ones, plus accepted ones (their schedule) unless `statuses` says otherwise. */
export function subscribeMyInterviewRequests({ uid, email, statuses = ['pending', 'accepted'], type = 'membership_interview' }, onChange) {
  if (!db || (!uid && !email)) { onChange([]); return () => {} }
  const lists = { uid: [], email: [] }
  const emit = () => {
    const seen = new Set()
    onChange([...lists.uid, ...lists.email].filter((n) => !seen.has(n.id) && seen.add(n.id))
      .sort((a, b) => String(a.scheduledAt || '').localeCompare(String(b.scheduledAt || ''))))
  }
  const map = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: toDate(d.data().createdAt) }))
  const base = [where('type', '==', type), where('status', 'in', statuses)]
  const unsubs = []
  if (uid) unsubs.push(onSnapshot(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientUid', '==', uid), ...base),
    (s) => { lists.uid = map(s); emit() }, (e) => console.error('subscribeMyInterviewRequests(uid):', e)))
  const em = String(email || '').trim().toLowerCase()
  if (em) unsubs.push(onSnapshot(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientEmail', '==', em), ...base),
    (s) => { lists.email = map(s); emit() }, (e) => console.error('subscribeMyInterviewRequests(email):', e)))
  return () => unsubs.forEach((u) => u())
}

// ─── Stage 5: Cell Leader Approval request ───────────────────────────────────
// Caring presses "Notify Cell Leader" on stage 5: the cell's leader gets a blue
// ribbon on My Workspace (type 'cell_leader_approval'), calls the applicant, ticks
// the 3-question checklist and submits — which completes stage 5 on the candidate
// (membershipPipeline.stages.cellLeaderApproval) so the pipeline moves to stage 6.

// Name tokens for loose matching: lowercase letters only, single-letter initials
// dropped — "A. Joyson Jebadurai" → ['joyson', 'jebadurai'].
const nameTokens = (s) => String(s || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((t) => t.length > 1)
// Same token, allowing one typo in longer words (Jebadurai / Jeibadurai).
const tokenMatches = (a, b) => {
  if (a === b) return true
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false
  let i = 0, j = 0, edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue }
    if (++edits > 1) return false
    if (a.length > b.length) i++
    else if (b.length > a.length) j++
    else { i++; j++ }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}
// Every token of the shorter name appears in the longer one.
const namesMatch = (x, y) => {
  const a = nameTokens(x), b = nameTokens(y)
  if (!a.length || !b.length) return false
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  return short.every((t) => long.some((u) => tokenMatches(t, u)))
}
const looksLikeCellLeader = (u) => /cell/i.test(`${u.role || ''} ${u.department || ''} ${(u.departments || []).join(' ')}`)

/**
 * App account for a cell group's leader, tried in order:
 *  1. the leader's People record email → user_directory;
 *  2. a Cell Leader account linked to this cell group (user_directory cell link);
 *  3. exact name;
 *  4. loose name match (case, punctuation, initials, one-letter typos ignored),
 *     preferring Cell accounts — only when it points to exactly one account.
 */
export async function findCellLeaderAccount({ cellGroup = null, cellLeaderName = '', leaderEmail = '' } = {}) {
  if (!db) return null
  const em = String(leaderEmail || '').trim().toLowerCase()
  if (em) {
    const byEmail = await firstDirectoryAccount('email', em).catch((e) => { console.error('account by email:', e); return null })
    if (byEmail && byEmail.status !== 'inactive') return byEmail
  }
  if (cellGroup) {
    const snap = await getDocs(query(collection(db, USER_DIRECTORY), where('isCellLeader', '==', true))).catch(() => null)
    const linked = (snap?.docs || []).map((d) => ({ id: d.id, ...d.data() })).filter((u) => u.status !== 'inactive' && userLinksToCellGroup(u, cellGroup))
    const pick = linked.length === 1 ? linked[0] : linked.find((u) => namesMatch(u.name, cellLeaderName))
    if (pick) return pick
  }
  const nm = String(cellLeaderName || '').trim()
  if (!nm) return null
  const exact = await getUserByName(nm).catch(() => null)
  if (exact && exact.status !== 'inactive') return exact
  const all = await getDocs(collection(db, USER_DIRECTORY)).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch(() => [])
  const hits = all.filter((u) => u.status !== 'inactive' && namesMatch(u.name, nm))
  if (hits.length === 1) return hits[0]
  const cellHits = hits.filter(looksLikeCellLeader)
  return cellHits.length === 1 ? cellHits[0] : null
}

/** Send the request to the cell leader's app account. Returns { request, account }. */
export async function requestCellLeaderApproval({ candidate, cellName, cellGroup = null, cellLeaderName, leaderPersonId = '', phone = '', photoUrl = '', attendingSince = '', by = '' }) {
  if (!db || !candidate?.id) throw new Error('Missing candidate')
  let leaderEmail = ''
  if (leaderPersonId) {
    const p = await getDoc(doc(db, 'people', leaderPersonId)).catch(() => null)
    leaderEmail = p?.exists() ? String(p.data().email || '') : ''
  }
  const account = await findCellLeaderAccount({ cellGroup, cellLeaderName, leaderEmail })
  // A still-valid Cell Leader Interview completes Stage 5 straight away.
  const { interview, types } = await cellLeaderInterviewContext(candidate.id, 'membership', { cellGroup, cellName })
  if (interview) {
    const request = await completeMembershipApprovalFromInterview(candidate, interview, by)
    return { request, account, autoCompleted: interview }
  }
  const prev = candidate.membershipPipeline?.cellLeaderRequest
  if (prev?.notificationId && prev.status === 'Requested') {
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, prev.notificationId), { status: 'cancelled', respondedAt: nowIso() }).catch(() => {})
  }
  const notifRef = doc(collection(db, WORKSPACE_NOTIFICATIONS))
  const request = {
    status: 'Requested',
    cellName: cellName || '',
    cellLeaderName: cellLeaderName || '',
    recipientName: account?.name || '',
    recipientUid: account?.id || '',
    recipientEmail: String(account?.email || leaderEmail || '').trim().toLowerCase(),
    notificationId: notifRef.id,
    requestedBy: by || 'unknown',
    requestedAt: nowIso(),
    respondedAt: '',
  }
  await setDoc(notifRef, {
    type: 'cell_leader_approval',
    status: 'pending',
    candidatePcsId: candidate.id,
    cellGroupId: cellGroup?.id || '',
    interviewTypes: types,
    candidateName: candidate.name || '',
    candidateCell: cellName || '',
    candidatePhone: phone || candidate.phone || '',
    candidatePhotoUrl: photoUrl || '',
    attendingSince: attendingSince || '',
    cellLeaderName: cellLeaderName || '',
    recipientName: request.recipientName,
    recipientUid: request.recipientUid,
    recipientEmail: request.recipientEmail,
    createdBy: request.requestedBy,
    createdAt: Timestamp.now(),
    respondedAt: '', respondedBy: '', responseNote: '',
  })
  await updateDoc(doc(db, CARING_PCS_COLLECTION, candidate.id), { 'membershipPipeline.cellLeaderRequest': request })
  return { request, account }
}

/** The signed-in cell leader's pending approval requests (by uid and by email), live. */
export function subscribeMyCellLeaderApprovals({ uid, email }, onChange) {
  if (!db || (!uid && !email)) { onChange([]); return () => {} }
  const lists = { uid: [], email: [] }
  const emit = () => {
    const seen = new Set()
    onChange([...lists.uid, ...lists.email].filter((n) => !seen.has(n.id) && seen.add(n.id)))
  }
  const map = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: toDate(d.data().createdAt) }))
  const base = [where('type', '==', 'cell_leader_approval'), where('status', '==', 'pending')]
  const unsubs = []
  if (uid) unsubs.push(onSnapshot(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientUid', '==', uid), ...base),
    (s) => { lists.uid = map(s); emit() }, (e) => console.error('subscribeMyCellLeaderApprovals(uid):', e)))
  const em = String(email || '').trim().toLowerCase()
  if (em) unsubs.push(onSnapshot(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientEmail', '==', em), ...base),
    (s) => { lists.email = map(s); emit() }, (e) => console.error('subscribeMyCellLeaderApprovals(email):', e)))
  return () => unsubs.forEach((u) => u())
}

/** Cell leader's submission: 3 answers (+ notes) → stage 5 complete on the candidate. */
export async function submitCellLeaderApproval(notif, { answers, questions = null, notes = '', by = '', uid = '', interviewId = '' }) {
  if (!db || !notif?.id || !notif.candidatePcsId) throw new Error('Missing request')
  const at = nowIso()
  const cleanNotes = String(notes || '').trim()
  // Validate against the candidate's live Stage 5 state, not the ribbon's
  // notification: a request Caring re-sent while this window was open is still
  // the same approval (the newest notification is the one to close).
  const pcsSnap = await getDoc(doc(db, CARING_PCS_COLLECTION, notif.candidatePcsId))
  const mp = pcsSnap.exists() ? (pcsSnap.data().membershipPipeline || {}) : {}
  if (mp.stages?.cellLeaderApproval?.status === 'completed' || mp.cellLeaderRequest?.status === 'Completed') {
    // Already recorded (e.g. Caring entered a paper sign-off): just close this ribbon.
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, notif.id), { status: 'completed', respondedAt: at, respondedBy: by || '', responseNote: '' }).catch(() => {})
    const err = new Error('Stage 5 is already approved'); err.code = 'already-approved'; throw err
  }
  // Close every still-open ribbon for this candidate: this one and the current request's.
  const notifIds = [...new Set([notif.id, mp.cellLeaderRequest?.notificationId].filter(Boolean))]
  const open = (await Promise.all(notifIds.map((id) => getDoc(doc(db, WORKSPACE_NOTIFICATIONS, id)).catch(() => null))))
    .filter((s) => s?.exists() && s.data().status === 'pending')
  // One atomic batch: the stage and the ribbon close together, so a failed save
  // never leaves stage 5 done with the ribbon still open (or the reverse).
  const batch = writeBatch(db)
  batch.update(doc(db, CARING_PCS_COLLECTION, notif.candidatePcsId), {
    'membershipPipeline.stages.cellLeaderApproval': {
      status: 'completed', completedAt: at, by: by || 'Cell Leader', approvedBy: by || notif.cellLeaderName || 'Cell Leader',
      // MCQ answers are option labels: a flag is true when "Yes …" was picked.
      enjoyingCellGroup: isYesAnswer(answers?.enjoyingCellGroup),
      acceptedJesus: isYesAnswer(answers?.acceptedJesus),
      desireToGrowAtROL: isYesAnswer(answers?.desireToGrowAtROL),
      // Every answer + the questions as worded then (Application Questions settings);
      // the three flags above stay for older readers.
      answers: answers || {},
      ...(questions ? { questions } : {}),
      cellLeaderId: uid || '',
      ...(cleanNotes ? { notes: cleanNotes } : {}),
      ...(interviewId ? { interviewId } : {}),
    },
    'membershipPipeline.cellLeaderRequest.status': 'Completed',
    'membershipPipeline.cellLeaderRequest.respondedAt': at,
  })
  for (const s of open) {
    batch.update(s.ref, { status: 'completed', respondedAt: at, respondedBy: by || '', responseNote: cleanNotes })
  }
  await batch.commit()
}

// ─── Unified Cell Leader Interview (Dec 2026, user's call) ────────────────────
// Baptism (Stage 2), Membership (Stage 5) and Marriage (Stage 6) each needed the
// Cell Leader to meet / call the applicant. Now the leader does it ONCE: their
// My Workspace shows one Cell Leader Interview per person, with the questions of
// every application that person has open (constants/applicationReviewTemplates.js
// → unifyInterviewQuestions). Submitting saves a cell_leader_interviews record and
// completes each requested stage. The record stays valid for 3 months while the
// person stays in the same cell: a Baptism / Membership request in that time is
// completed from it automatically; Marriage still asks for the leader's signature,
// but without the questions.
const CELL_LEADER_INTERVIEWS = 'cell_leader_interviews'
const INTERVIEW_VALID_MONTHS = 3
const INTERVIEW_NOTIF_TYPES = ['baptism_cell_signoff', 'cell_leader_approval', 'marriage_cell_signoff']
export const interviewTypeOfNotification = (n) => ({ baptism_cell_signoff: 'baptism', cell_leader_approval: 'membership', marriage_cell_signoff: 'marriage' })[n?.type] || ''

const interviewDay = (iso) => {
  const d = iso ? new Date(iso) : null
  return d && !isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}
const interviewSameCell = (iv, cellGroup, cellName) => (iv.cellGroupId && cellGroup?.id
  ? iv.cellGroupId === cellGroup.id
  : !!cellName && nameNorm(iv.cellName) === nameNorm(cellName))

/** The person's newest interview still valid for this cell (< 3 months, same cell), or null. */
export async function findValidCellLeaderInterview(pcsEntryId, { cellGroup = null, cellName = '' } = {}) {
  if (!db || !pcsEntryId) return null
  const snap = await getDocs(query(collection(db, CELL_LEADER_INTERVIEWS), where('pcsEntryId', '==', pcsEntryId)))
    .catch((e) => { console.warn('findValidCellLeaderInterview:', e?.code || e); return null })
  const now = nowIso()
  return (snap?.docs || []).map((d) => ({ id: d.id, ...d.data() }))
    .filter((iv) => iv.status !== 'void' && String(iv.validUntil || '') > now && interviewSameCell(iv, cellGroup, cellName))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0] || null
}

/** The person's applications still waiting on a Cell Leader step: ['baptism', 'membership', 'marriage']. */
export async function openInterviewTypesFor(pcsEntryId) {
  if (!db || !pcsEntryId) return []
  const list = (coll) => getDocs(query(collection(db, coll), where('pcsEntryId', '==', pcsEntryId)))
    .then((s) => s.docs.map((d) => d.data())).catch(() => [])
  const [bap, mem, mar, pcs] = await Promise.all([
    list(BAPTISM_APPLICATIONS), list(MEMBERSHIP_APPLICATIONS), list(MARRIAGE_APPLICATIONS),
    getDoc(doc(db, CARING_PCS_COLLECTION, pcsEntryId)).catch(() => null),
  ])
  const open = (a) => !a.withheld && !a.closedAt && a.status !== 'rejected'
  const types = []
  if (bap.some((a) => open(a) && a.cellLeaderSignoff?.status !== 'completed'
    && (['pending', 'submitted', 'info_requested'].includes(a.status) || (a.status === 'approved' && !a.linkedEventId)))) types.push('baptism')
  const stage5Done = pcs?.exists?.() && pcs.data().membershipPipeline?.stages?.cellLeaderApproval?.status === 'completed'
  if (!stage5Done && mem.some((a) => open(a) && a.status !== 'approved')) types.push('membership')
  if (mar.some((a) => open(a) && a.cellLeaderEndorsement?.status !== 'endorsed')) types.push('marriage')
  return types
}

async function cellLeaderInterviewContext(pcsEntryId, type, cell) {
  const [interview, open] = await Promise.all([
    findValidCellLeaderInterview(pcsEntryId, cell),
    openInterviewTypesFor(pcsEntryId),
  ])
  return { interview, types: [...new Set([type, ...open])] }
}

const coveredNote = (iv) => `Covered by the Cell Leader Interview${iv.leaderName ? ` with ${iv.leaderName}` : ''}${interviewDay(iv.at) ? ` on ${interviewDay(iv.at)}` : ''}`

/** Baptism Stage 2 completed from a valid interview (Caring's "Notify Cell Leader"). */
async function completeBaptismSignoffFromInterview(app, iv, by = '') {
  const at = nowIso()
  const req = app.cellLeaderRequest || {}
  await updateDoc(doc(db, BAPTISM_APPLICATIONS, app.id), {
    cellLeaderSignoff: {
      status: 'completed', at, by: iv.leaderName || 'Cell Leader', uid: iv.leaderUid || '',
      checks: iv.answers?.baptism || {}, ...(iv.questions?.baptism ? { questions: iv.questions.baptism } : {}),
      notes: coveredNote(iv), interviewId: iv.id, recordedBy: by || '',
    },
    cellLeaderRequest: {
      status: 'Completed', cellName: iv.cellName || '', cellLeaderName: iv.leaderName || '', recipientName: iv.leaderName || '',
      requestedBy: by || 'unknown', requestedAt: at, respondedAt: at, viaInterviewId: iv.id,
    },
  })
  if (req.notificationId && req.status === 'Requested') {
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, req.notificationId), { status: 'completed', respondedAt: at, respondedBy: by || '', responseNote: coveredNote(iv) }).catch(() => {})
  }
}

/** Membership Stage 5 completed from a valid interview. Returns the request record. */
async function completeMembershipApprovalFromInterview(candidate, iv, by = '') {
  const at = nowIso()
  const answers = iv.answers?.membership || {}
  const prev = candidate.membershipPipeline?.cellLeaderRequest
  const request = {
    status: 'Completed', cellName: iv.cellName || '', cellLeaderName: iv.leaderName || '', recipientName: iv.leaderName || '',
    requestedBy: by || 'unknown', requestedAt: at, respondedAt: at, viaInterviewId: iv.id,
  }
  await updateDoc(doc(db, CARING_PCS_COLLECTION, candidate.id), {
    'membershipPipeline.stages.cellLeaderApproval': {
      status: 'completed', completedAt: at, by: by || 'Caring', approvedBy: iv.leaderName || 'Cell Leader',
      ...(Object.keys(answers).length ? {
        enjoyingCellGroup: isYesAnswer(answers.enjoyingCellGroup), acceptedJesus: isYesAnswer(answers.acceptedJesus),
        desireToGrowAtROL: isYesAnswer(answers.desireToGrowAtROL),
      } : {}),
      answers, ...(iv.questions?.membership ? { questions: iv.questions.membership } : {}),
      cellLeaderId: iv.leaderUid || '', notes: coveredNote(iv), interviewId: iv.id,
    },
    'membershipPipeline.cellLeaderRequest': request,
  })
  if (prev?.notificationId && prev.status === 'Requested') {
    await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, prev.notificationId), { status: 'completed', respondedAt: at, respondedBy: by || '', responseNote: coveredNote(iv) }).catch(() => {})
  }
  return request
}

/** The signed-in cell leader's other pending interview requests for one person. */
export async function getMyPendingInterviewRequests({ uid, email }, pcsEntryId) {
  if (!db || !pcsEntryId || (!uid && !email)) return []
  const base = [where('candidatePcsId', '==', pcsEntryId), where('status', '==', 'pending')]
  const em = String(email || '').trim().toLowerCase()
  const snaps = await Promise.all([
    uid ? getDocs(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientUid', '==', uid), ...base)).catch(() => null) : null,
    em ? getDocs(query(collection(db, WORKSPACE_NOTIFICATIONS), where('recipientEmail', '==', em), ...base)).catch(() => null) : null,
  ])
  const seen = new Set()
  return snaps.flatMap((s) => s?.docs || [])
    .map((d) => ({ id: d.id, ...d.data(), createdAt: toDate(d.data().createdAt) }))
    .filter((n) => INTERVIEW_NOTIF_TYPES.includes(n.type) && !seen.has(n.id) && seen.add(n.id))
}

/**
 * The cell leader submits ONE interview for a person: saves the interview record
 * (unless only a Marriage signature was asked and a valid interview covers it),
 * then completes every request in `notifs` with its own answers.
 * `perType` = { type: { answers, questions } } (splitInterviewAnswers).
 * Returns { interviewId, failed: [{ type, error }] }.
 */
export async function submitCellLeaderInterview({ notifs = [], pcsEntryId = '', candidateName = '', types = [], perType = {}, notes = '', signatureDataUrl = '', by = '', uid = '', email = '' }) {
  if (!db || !notifs.length) throw new Error('Missing request')
  const first = notifs[0]
  const reused = notifs.every((n) => n.type === 'marriage_cell_signoff' && n.interview?.id) ? notifs[0].interview.id : ''
  let interviewId = reused
  if (!reused) {
    const at = new Date()
    const until = new Date(at); until.setMonth(until.getMonth() + INTERVIEW_VALID_MONTHS)
    const ref = await addDoc(collection(db, CELL_LEADER_INTERVIEWS), {
      pcsEntryId: pcsEntryId || first.candidatePcsId || '',
      candidateName: candidateName || first.candidateName || first.coupleName || '',
      cellGroupId: notifs.find((n) => n.cellGroupId)?.cellGroupId || '',
      cellName: first.candidateCell || '',
      leaderName: by || first.cellLeaderName || 'Cell Leader', leaderUid: uid || '', leaderEmail: String(email || '').trim().toLowerCase(),
      at: at.toISOString(), validUntil: until.toISOString(),
      covers: types,
      answers: Object.fromEntries(types.map((t) => [t, perType[t]?.answers || {}])),
      questions: Object.fromEntries(types.map((t) => [t, perType[t]?.questions || []])),
      notes: String(notes || '').trim(),
      requestIds: notifs.map((n) => n.id),
      createdAt: Timestamp.now(),
    })
    interviewId = ref.id
  }
  const failed = []
  for (const n of notifs) {
    const type = interviewTypeOfNotification(n)
    const mine = perType[type] || {}
    try {
      if (type === 'baptism') await submitBaptismCellSignoff(n, { ready: true, checks: mine.answers || {}, questions: mine.questions || null, notes, by, uid, interviewId })
      else if (type === 'membership') await submitCellLeaderApproval(n, { answers: mine.answers || {}, questions: mine.questions || null, notes, by, uid, interviewId })
      else if (type === 'marriage') await submitMarriageCellSignoff(n, { signatureDataUrl, notes, by, uid, interviewId, answers: mine.answers || null, questions: mine.questions || null })
    } catch (error) {
      if (error?.code !== 'already-approved') { console.error('submitCellLeaderInterview', type, error); failed.push({ type, error }) }
    }
  }
  return { interviewId, failed }
}

/** Caring-side message for a request a valid interview completed automatically. */
export const interviewCoveredMessage = (iv) => `✔ ${coveredNote(iv)} (valid until ${interviewDay(iv.validUntil)}). Completed automatically, no new meeting needed.`

/**
 * Stage 5: the cell leader accepts the request and schedules the call (phone or
 * face-to-face). Saved on the candidate (membershipPipeline.cellLeaderVerification
 * .scheduledCall) and on the request, so the ribbon shows it. Rules: only the
 * cell leader the pending request was sent to.
 */
export async function scheduleCellLeaderCall(notif, schedule, by = '') {
  if (!db || !notif?.id || !notif.candidatePcsId) throw new Error('Missing request')
  const rec = { ...schedule, scheduledBy: by || notif.cellLeaderName || 'Cell Leader', updatedAt: nowIso() }
  await updateDoc(doc(db, CARING_PCS_COLLECTION, notif.candidatePcsId), { 'membershipPipeline.cellLeaderVerification.scheduledCall': rec })
  await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, notif.id), { schedule: rec })
  return rec
}

/**
 * Stage 6: the deacon schedules / reschedules the interview (phone or face-to-face).
 * Saved on the candidate (membershipPipeline.deaconInterview.scheduledInterview,
 * and interview.scheduledAt so the stepper shows the new time) and on the
 * request (scheduledAt drives the ribbon). Rules: only that deacon.
 */
export async function scheduleDeaconInterview(notif, schedule, by = '') {
  if (!db || !notif?.id || !notif.candidatePcsId) throw new Error('Missing request')
  const rec = { ...schedule, scheduledBy: by || notif.deaconName || 'Deacon', updatedAt: nowIso() }
  await updateDoc(doc(db, CARING_PCS_COLLECTION, notif.candidatePcsId), {
    'membershipPipeline.deaconInterview.scheduledInterview': rec,
    'membershipPipeline.interview.scheduledAt': rec.at,
  })
  await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, notif.id), { schedule: rec, scheduledAt: rec.at })
  return rec
}

/** Recipient closes a workspace notification that needs no pipeline update
 *  (e.g. their baptism self-declaration has been signed). */
export async function markWorkspaceNotificationDone(notifId, by = '') {
  if (!db || !notifId) return
  await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, notifId), { status: 'accepted', respondedAt: nowIso(), respondedBy: by })
}

/** Deacon's answer from the ribbon: accept / decline (+ optional note). */
/** Deacon: the candidate's PCS entry (+ photo from member_profiles) for the interview form. */
export async function getInterviewCandidate(pcsEntryId) {
  if (!db || !pcsEntryId) return null
  const snap = await getDoc(doc(db, CARING_PCS_COLLECTION, pcsEntryId))
  if (!snap.exists()) return null
  const entry = mapPCSDoc(snap)
  const profile = entry.visitorId ? await getMemberProfile(entry.visitorId).catch(() => null) : null
  return { ...entry, photoUrl: profile?.photoUrl || '' }
}

/**
 * Deacon submits the Stage 6 interview record (after accepting the request):
 * writes the evaluation onto membershipPipeline.interview, completes Stage 6 when
 * the interview is Completed and recommends membership (→ Stage 7 Pastoral
 * Approval), and closes the workspace request. Rules allow only these fields,
 * and only for the deacon the accepted request was sent to.
 */
export async function submitMembershipInterviewRecord(notif, record, { advance, by = '' }) {
  if (!db || !notif?.candidatePcsId) throw new Error('Missing candidate')
  const at = nowIso()
  const patch = {
    'membershipPipeline.interview.status': record.status,
    'membershipPipeline.interview.conductedByDeaconId': record.conductedByDeaconId || '',
    'membershipPipeline.interview.conductedByDeaconName': record.conductedByDeaconName || '',
    'membershipPipeline.interview.completedAt': at,
    'membershipPipeline.interview.part1Answers': record.part1Answers || {},
    'membershipPipeline.interview.connectionLevel': record.connectionLevel || '',
    'membershipPipeline.interview.deaconRemarks': String(record.deaconRemarks || '').trim(),
    'membershipPipeline.interview.recommendation': record.recommendation,
  }
  if (advance) {
    patch['membershipPipeline.stages.membershipInterview'] = {
      status: 'completed', completedAt: at, by: by || record.conductedByDeaconName || 'Deacon',
      interviewDate: at.slice(0, 10), interviewer: record.conductedByDeaconName || '',
      recommendation: record.recommendation, connectionLevel: record.connectionLevel || '',
    }
  }
  await updateDoc(doc(db, CARING_PCS_COLLECTION, notif.candidatePcsId), patch)
  if (!notif.id) return // recorded from the pipeline with no workspace request
  await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, notif.id), {
    status: 'completed', respondedAt: at, respondedBy: by, responseNote: record.status,
  }).catch((e) => console.error('close interview request:', e))
}

export async function respondToInterviewRequest(notif, accepted, { by = '', note = '' } = {}) {
  if (!db || !notif?.id) return
  const status = accepted ? 'Accepted' : 'Declined'
  const at = nowIso()
  await updateDoc(doc(db, WORKSPACE_NOTIFICATIONS, notif.id), {
    status: accepted ? 'accepted' : 'declined', respondedAt: at, respondedBy: by, responseNote: String(note || '').trim(),
  })
  if (notif.candidatePcsId) {
    await updateDoc(doc(db, CARING_PCS_COLLECTION, notif.candidatePcsId), {
      'membershipPipeline.interview.status': status,
      'membershipPipeline.interview.respondedAt': at,
      'membershipPipeline.interview.respondedBy': by,
      'membershipPipeline.interview.responseNote': String(note || '').trim(),
    })
  }
}

// ── Accounts: bills still waiting for their department's approval ───────────
// status 'pending' with no Finance Assistant confirmation step (deptConfirmation
// unset) — the same "Expense to approve" set useDepartmentAlerts builds per
// department, read across all departments for the Accounts team's ribbon.
export function subscribePendingFinanceExpenses(onChange) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, 'finance_expense'), where('status', '==', 'pending'))
  return onSnapshot(q, (snap) => {
    onChange(snap.docs.map((d) => {
      const data = d.data()
      return { id: d.id, ...data, date: toDate(data.date), createdAt: toDate(data.createdAt) }
    }))
  }, () => onChange([]))
}

// ── Ribbon state per user (user_ribbon_state/{uid}) ─────────────────────────
// "Remind me later" snoozes and "Got it" acknowledgements for the notification
// ribbons, kept in Firestore so they hold across refreshes, devices and the
// installed app. Shape: { snoozedUntil: { [key]: ms }, seenAt: { [key]: ms } }.
const USER_RIBBON_STATE = 'user_ribbon_state'

export function subscribeUserRibbonState(uid, onChange) {
  if (!db || !uid) { onChange({}); return () => {} }
  return onSnapshot(doc(db, USER_RIBBON_STATE, uid), (snap) => onChange(snap.exists() ? snap.data() : {}), () => onChange({}))
}

export async function setUserRibbonState(uid, field, key, value) {
  if (!db || !uid || !key) return
  await setDoc(doc(db, USER_RIBBON_STATE, uid), { uid, [field]: { [key]: value }, updatedAt: serverTimestamp() }, { merge: true })
}

// ─── Sunday cash counts (offering_cash_counts/{yyyy-MM-dd}) ───────────────────
// The Sunday Cash Counter's note-by-note count of the English / Tamil service
// offerings. Accounts confirms a count in the Offering popup, which posts it as
// English / Tamil Offering income; a confirmed count is read-only for the counter.
const OFFERING_CASH_COUNTS = 'offering_cash_counts'

function cashCountFromDoc(d) {
  const data = d.data()
  const ts = (v) => (v?.toDate ? v.toDate() : v || null)
  return { id: d.id, ...data, submittedAt: ts(data.submittedAt), updatedAt: ts(data.updatedAt), confirmedAt: ts(data.confirmedAt) }
}

/** Live counts for one month ('yyyy-MM'). */
export function subscribeOfferingCashCounts(monthKey, onChange, onError) {
  if (!db || !monthKey) return () => {}
  const q = query(collection(db, OFFERING_CASH_COUNTS), where('month', '==', monthKey))
  return onSnapshot(q, (snap) => onChange(snap.docs.map(cashCountFromDoc)), (err) => { console.error('subscribeOfferingCashCounts', err); onError?.(err) })
}

/** Live single Sunday's count (null when none yet). */
export function subscribeOfferingCashCount(iso, onChange, onError) {
  if (!db || !iso) return () => {}
  return onSnapshot(doc(db, OFFERING_CASH_COUNTS, iso), (d) => onChange(d.exists() ? cashCountFromDoc(d) : null), (err) => { console.error('subscribeOfferingCashCount', err); onError?.(err) })
}

/** Submit / update a count. data: { english, tamil, countedBy, witnessedBy, remarks, submittedBy, submittedByUid } */
export async function saveOfferingCashCount(iso, data) {
  if (!db || !iso) return
  const ref = doc(db, OFFERING_CASH_COUNTS, iso)
  const prev = await getDoc(ref)
  await setDoc(ref, {
    ...data,
    date: iso,
    month: iso.slice(0, 7),
    status: 'submitted',
    ...(prev.exists() ? {} : { submittedAt: serverTimestamp() }),
    updatedAt: serverTimestamp(),
  }, { merge: true })
}

/** Accounts: mark a count as posted to income. */
export async function confirmOfferingCashCount(iso, by) {
  if (!db || !iso) return
  await updateDoc(doc(db, OFFERING_CASH_COUNTS, iso), { status: 'confirmed', confirmedBy: by || '', confirmedAt: serverTimestamp(), updatedAt: serverTimestamp() })
}

/**
 * Accounts: post a count's "Set aside from offering" amounts as Savings deposits
 * (finance_savings). One doc per Sunday + fund (`cashcount_{iso}_{fund}`), so
 * confirming again after a correction updates it, and a ₹0 amount removes it.
 */
export async function syncCashCountSetAside(iso, setAside, by) {
  if (!db || !iso) return
  const [y, m, d] = iso.split('-').map(Number)
  const date = Timestamp.fromDate(new Date(y, m - 1, d))
  const reference = `Sunday cash count ${d.toString().padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`
  await Promise.all(Object.entries(setAside || {}).map(([fund, raw]) => {
    const ref = doc(db, 'finance_savings', `cashcount_${iso}_${fund.replace(/\W+/g, '_')}`)
    const amount = Number(raw) || 0
    if (amount <= 0) return deleteDoc(ref)
    return setDoc(ref, {
      date, fund, type: 'deposit', amount,
      item: 'Set aside from Sunday offering', reference,
      cashCountDate: iso, createdBy: by || '', updatedAt: Timestamp.now(),
    }, { merge: true })
  }))
}

/** Accounts: send a confirmed count back to the counter for correction. */
export async function reopenOfferingCashCount(iso) {
  if (!db || !iso) return
  await updateDoc(doc(db, OFFERING_CASH_COUNTS, iso), { status: 'submitted', confirmedBy: '', confirmedAt: null, updatedAt: serverTimestamp() })
}

// ─── Media live control link (public, no login) ──────────────────────────────
// One permanent link per Media team: media_live_links/media holds the token, and
// media_live/{token} holds a snapshot of the upcoming Sunday (programme, Media's
// cues, Worship's songs + lyrics) that signed-in Media members re-publish from
// Upcoming Sunday. Holders of the link may read that one doc and change only the
// operator fields (checks / progress / opsAt). See firestore.rules → media_live.

const MEDIA_LIVE_LINKS = 'media_live_links'
const MEDIA_LIVE = 'media_live'

export async function getMediaLiveToken() {
  if (!db) return ''
  const snap = await getDoc(doc(db, MEDIA_LIVE_LINKS, 'media'))
  return snap.exists() ? snap.data().token || '' : ''
}

/** The team's permanent token, created on first use. */
export async function ensureMediaLiveToken(by) {
  const existing = await getMediaLiveToken()
  if (existing) return existing
  const token = randomToken()
  await setDoc(doc(db, MEDIA_LIVE_LINKS, 'media'), { token, createdAt: serverTimestamp(), createdBy: by || '' })
  return token
}

/** Replace the link (the old one stops working). Returns the new token. */
export async function rotateMediaLiveToken(by) {
  const old = await getMediaLiveToken()
  const token = randomToken()
  await setDoc(doc(db, MEDIA_LIVE_LINKS, 'media'), { token, createdAt: serverTimestamp(), createdBy: by || '' })
  if (old) await deleteDoc(doc(db, MEDIA_LIVE, old)).catch(() => {})
  return token
}

/**
 * Publish the upcoming Sunday's content to the public doc. A new Sunday starts
 * with a clean checklist and timings; the same Sunday only rewrites content when
 * it changed (contentHash), leaving the operators' ticks alone.
 */
export async function publishMediaLiveContent(token, content, by) {
  if (!db || !token) return
  const ref = doc(db, MEDIA_LIVE, token)
  const snap = await getDoc(ref)
  const data = snap.exists() ? snap.data() : null
  const payload = { ...stripUndefinedDeep(content), publishedAt: serverTimestamp(), publishedBy: by || '' }
  if (!data || data.sundayDate !== content.sundayDate) {
    await setDoc(ref, { ...payload, checks: {}, progress: {}, opsAt: serverTimestamp() })
  } else if (data.contentHash !== content.contentHash) {
    await updateDoc(ref, payload)
  }
}

export function subscribeMediaLive(token, onChange, onError) {
  if (!db || !token) return () => {}
  return onSnapshot(doc(db, MEDIA_LIVE, token), (snap) => {
    onChange(snap.exists() ? { id: snap.id, ...snap.data() } : null)
  }, (err) => onError?.(err))
}

// Keys are built from [A-Za-z0-9_] only (see utils/mediaLive.js), so a dotted
// field path is safe here.
export async function setMediaLiveCheck(token, key, done, by) {
  await updateDoc(doc(db, MEDIA_LIVE, token), {
    [`checks.${key}`]: done ? { at: Date.now(), by: String(by || '').slice(0, 60) } : deleteField(),
    opsAt: serverTimestamp(),
  })
}

/**
 * One write for any number of timing changes: { [progressKey]: { start?, end? } },
 * where a value of null clears that field.
 */
export async function updateMediaLiveProgress(token, changes) {
  const upd = { opsAt: serverTimestamp() }
  for (const [k, fields] of Object.entries(changes)) {
    for (const [f, ms] of Object.entries(fields)) upd[`progress.${k}.${f}`] = ms == null ? deleteField() : ms
  }
  await updateDoc(doc(db, MEDIA_LIVE, token), upd)
}

/**
 * A Saturday rehearsal checkpoint (utils/mediaLive.js → verifyKey): status is
 * 'good' | 'attention' | 'fixed', or '' to clear it.
 */
export async function setMediaLiveVerify(token, key, status, note, by) {
  await updateDoc(doc(db, MEDIA_LIVE, token), {
    [`verify.${key}`]: status
      ? { status, note: String(note || '').slice(0, 300), at: Date.now(), by: String(by || '').slice(0, 60) }
      : deleteField(),
    opsAt: serverTimestamp(),
  })
}

/** Several rehearsal checkpoints in one write (Mark all good / auto-verify): keys → status. */
export async function setMediaLiveVerifyMany(token, keys, status, by) {
  if (!keys?.length) return
  const at = Date.now()
  const upd = { opsAt: serverTimestamp() }
  for (const key of keys) upd[`verify.${key}`] = { status, note: '', at, by: String(by || '').slice(0, 60) }
  await updateDoc(doc(db, MEDIA_LIVE, token), upd)
}

/**
 * Media Director's rehearsal sign-off (signed-in Media only — see firestore.rules).
 * `signature` is rehearsalSummary().signature at the moment of signing.
 */
export async function signOffMediaRehearsal(token, { signature, counts, name, by, note }) {
  await updateDoc(doc(db, MEDIA_LIVE, token), {
    signoff: { signature, counts, name: String(name || ''), by: String(by || ''), note: String(note || '').slice(0, 500), at: Date.now() },
  })
}

export async function clearMediaRehearsalSignoff(token) {
  await updateDoc(doc(db, MEDIA_LIVE, token), { signoff: deleteField() })
}

/** Clear every check, timing and rehearsal checkpoint whose key starts with `prefix` (e.g. 'reh__'). */
export async function resetMediaLiveOps(token, { checks = {}, progress = {}, verify = {} }, prefix) {
  const upd = { opsAt: serverTimestamp() }
  for (const k of Object.keys(checks)) if (k.startsWith(prefix)) upd[`checks.${k}`] = deleteField()
  for (const k of Object.keys(progress)) if (k.startsWith(prefix)) upd[`progress.${k}`] = deleteField()
  for (const k of Object.keys(verify)) if (k.startsWith(prefix)) upd[`verify.${k}`] = deleteField()
  await updateDoc(doc(db, MEDIA_LIVE, token), upd)
}

// ─── Sunday programme: person in charge per item, per Sunday ─────────────────
// sunday_program/people_{date}: { date, people: { [programName]: { name, names, role } } }.
// `name` may hold several people ("A, B" — worship co-leads); `names` is that list.
// Names the Sunday Ministry Director sets in Program Design; items left blank fall
// back to the department rosters (see utils/programPeople.js). Lives in the
// sunday_program collection so it shares that collection's rules.

export async function getSundayProgramPeople(date) {
  if (!db || !date) return {}
  const snap = await getDoc(doc(db, SUNDAY_PROGRAM_COLLECTION, `people_${date}`))
  return snap.exists() ? snap.data().people || {} : {}
}

export async function setSundayProgramPeople(date, people, updatedBy) {
  if (!db || !date) return
  const clean = {}
  for (const [k, v] of Object.entries(people || {})) {
    const names = splitNames(v?.name)
    if (names.length) clean[k] = { name: names.join(', '), names, role: String(v?.role || '').trim() }
  }
  await setDoc(doc(db, SUNDAY_PROGRAM_COLLECTION, `people_${date}`), {
    date, people: clean, updatedBy: updatedBy || '', updatedAt: serverTimestamp(),
  })
}

// ── Worship Control Center ────────────────────────────────────────────────────
// Same model as the Media Control Center above: worship_live_links/worship holds
// the team's permanent token; worship_live/{token} holds the upcoming Sunday's
// songs (lyrics, chords, per-instrument parts), the programme and the serving team
// (role + name only), re-published by signed-in Worship members from the Worship
// → Control Center tab. Link holders may read it and change only check-ins /
// song readiness (checks, opsAt); `now` (the song + section on screen) is written
// by signed-in leaders. See firestore.rules → worship_live.

const WORSHIP_LIVE_LINKS = 'worship_live_links'
const WORSHIP_LIVE = 'worship_live'

export async function getWorshipLiveToken() {
  if (!db) return ''
  const snap = await getDoc(doc(db, WORSHIP_LIVE_LINKS, 'worship'))
  return snap.exists() ? snap.data().token || '' : ''
}

export async function ensureWorshipLiveToken(by) {
  const existing = await getWorshipLiveToken()
  if (existing) return existing
  const token = randomToken()
  await setDoc(doc(db, WORSHIP_LIVE_LINKS, 'worship'), { token, createdAt: serverTimestamp(), createdBy: by || '' })
  return token
}

export async function rotateWorshipLiveToken(by) {
  const old = await getWorshipLiveToken()
  const token = randomToken()
  await setDoc(doc(db, WORSHIP_LIVE_LINKS, 'worship'), { token, createdAt: serverTimestamp(), createdBy: by || '' })
  if (old) await deleteDoc(doc(db, WORSHIP_LIVE, old)).catch(() => {})
  return token
}

/** A new Sunday starts with clean check-ins; the same Sunday only rewrites content when it changed. */
export async function publishWorshipLiveContent(token, content, by) {
  if (!db || !token) return
  const ref = doc(db, WORSHIP_LIVE, token)
  const snap = await getDoc(ref)
  const data = snap.exists() ? snap.data() : null
  const payload = { ...stripUndefinedDeep(content), publishedAt: serverTimestamp(), publishedBy: by || '' }
  if (!data || data.sundayDate !== content.sundayDate) {
    await setDoc(ref, { ...payload, checks: {}, now: null, opsAt: serverTimestamp() })
  } else if (data.contentHash !== content.contentHash) {
    await updateDoc(ref, payload)
  }
}

export function subscribeWorshipLive(token, onChange, onError) {
  if (!db || !token) return () => {}
  return onSnapshot(doc(db, WORSHIP_LIVE, token), (snap) => {
    onChange(snap.exists() ? { id: snap.id, ...snap.data() } : null)
  }, (err) => onError?.(err))
}

// Keys are [A-Za-z0-9_] only (utils/worshipLive.js), so a dotted field path is safe.
export async function setWorshipLiveCheck(token, key, done, by) {
  await updateDoc(doc(db, WORSHIP_LIVE, token), {
    [`checks.${key}`]: done ? { at: Date.now(), by: String(by || '').slice(0, 60) } : deleteField(),
    opsAt: serverTimestamp(),
  })
}

/** Leader control: the song + section everyone's screen follows (null clears). */
export async function setWorshipLiveNow(token, now, by) {
  await updateDoc(doc(db, WORSHIP_LIVE, token), {
    now: now ? { songKey: String(now.songKey), section: Number(now.section) || 0, at: Date.now(), by: String(by || '').slice(0, 60) } : null,
    opsAt: serverTimestamp(),
  })
}

/** Clear one phase's check-ins / readiness (keys starting with `${phase}__`). */
export async function resetWorshipLiveChecks(token, checks, phase) {
  const upd = { opsAt: serverTimestamp() }
  for (const k of Object.keys(checks || {})) if (k.startsWith(`${phase}__`)) upd[`checks.${k}`] = deleteField()
  await updateDoc(doc(db, WORSHIP_LIVE, token), upd)
}

// ─── Mission trips (SP Office → Mission Trips) ─────────────────────────────────
// A visiting mission team's plan: day-by-day programs (confirmed / tentative / "your
// suggestion wanted"), stay, local travel and questions (e.g. food preference). The
// doc id is a 128-bit random token that is also the public link
// /mission-trip?token=… — each team member opens it, adds themselves under guests/
// and answers. Managed by SP Office, Administration and the Founder.
const MISSION_TRIPS = 'mission_trips'
// Fields a team member may write through the public link (mirrored in firestore.rules).
export const MISSION_GUEST_PUBLIC_FIELDS = [
  'name', 'email', 'phone', 'arrivalFlight', 'arrivalAt', 'arrivalAirport',
  'departureFlight', 'departureAt', 'dietary', 'notes', 'answers',
]

const mapMissionDoc = (d) => ({ id: d.id, ...d.data() })
// Guest entries are written by anyone holding the public link, so coerce every field
// to the shape the screens expect — odd data must never crash Responses.
const missionStr = (v) => (typeof v === 'string' ? v : v == null ? '' : typeof v === 'object' ? '' : String(v))
function mapMissionGuest(d) {
  const raw = d.data() || {}
  const answers = {}
  if (raw.answers && typeof raw.answers === 'object' && !Array.isArray(raw.answers)) {
    for (const [k, a] of Object.entries(raw.answers)) {
      if (!a || typeof a !== 'object') continue
      answers[k] = {
        choices: Array.isArray(a.choices) ? a.choices.filter((c) => typeof c === 'string') : [],
        other: missionStr(a.other),
      }
    }
  }
  // Food ratings: { [itemId]: { stars 1–5, comment } }
  const ratings = {}
  if (raw.ratings && typeof raw.ratings === 'object' && !Array.isArray(raw.ratings)) {
    for (const [k, r] of Object.entries(raw.ratings)) {
      const stars = Math.round(Number(r?.stars))
      if (stars >= 1 && stars <= 5) ratings[k] = { stars, comment: missionStr(r?.comment).slice(0, 300) }
    }
  }
  // Photos: { [itemId]: [{ id, url, path }] } — only Firebase Storage URLs.
  const photos = {}
  if (raw.photos && typeof raw.photos === 'object' && !Array.isArray(raw.photos)) {
    for (const [k, arr] of Object.entries(raw.photos)) {
      if (!Array.isArray(arr)) continue
      const ok = arr.filter((ph) => ph && typeof ph.id === 'string' && typeof ph.path === 'string'
        && typeof ph.url === 'string' && ph.url.startsWith('https://firebasestorage.googleapis.com/'))
      if (ok.length) photos[k] = ok.map((ph) => ({ id: ph.id, url: ph.url, path: ph.path }))
    }
  }
  const out = { ...raw, id: d.id, answers, ratings, photos }
  for (const k of [...MISSION_GUEST_PUBLIC_FIELDS.filter((f) => f !== 'answers'), 'room', 'pickupNote']) out[k] = missionStr(raw[k])
  return out
}
const pickMissionGuest = (g) => {
  const out = {}
  for (const k of MISSION_GUEST_PUBLIC_FIELDS) {
    if (k === 'answers') out.answers = g?.answers && typeof g.answers === 'object' ? g.answers : {}
    else out[k] = String(g?.[k] ?? '').trim().slice(0, k === 'notes' || k === 'dietary' ? 2000 : 200)
  }
  return out
}

export function subscribeToMissionTrips(onData, onError) {
  if (!db) { onData([]); return () => {} }
  return onSnapshot(
    collection(db, MISSION_TRIPS),
    (snap) => onData(snap.docs.map(mapMissionDoc).sort((a, b) => String(b.startDate || '').localeCompare(String(a.startDate || '')))),
    (err) => { console.error('subscribeToMissionTrips:', err); onError?.(err) },
  )
}

export async function createMissionTrip(data, createdBy = '') {
  if (!db) throw new Error('No database')
  const token = randomToken()
  const payload = { ...data, linkActive: true, createdBy, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }
  await setDoc(doc(db, MISSION_TRIPS, token), payload)
  return token
}

export async function updateMissionTrip(tripId, patch) {
  await updateDoc(doc(db, MISSION_TRIPS, tripId), { ...patch, updatedAt: serverTimestamp() })
}

export async function deleteMissionTrip(tripId) {
  // Free Storage first: every schedule photo of this trip goes with it.
  const tripSnap = await getDoc(doc(db, MISSION_TRIPS, tripId))
  const guests = await getDocs(collection(db, MISSION_TRIPS, tripId, 'guests'))
  const paths = [
    ...(tripSnap.data()?.items || []).flatMap((it) => (it.photos || []).map((ph) => ph.path)),
    ...guests.docs.flatMap((g) => guestPhotoPaths(g.data())),
  ]
  await Promise.all(paths.map(deleteMissionPhotoFile))
  const batch = writeBatch(db)
  guests.docs.forEach((g) => batch.delete(g.ref))
  batch.delete(doc(db, MISSION_TRIPS, tripId))
  await batch.commit()
}

// ── Schedule photos (max MISSION_PHOTO_LIMIT per item) ──
// Files live at mission_trips/{tripId}/… in Storage (storage.rules); the item keeps
// photos: [{ id, url, path }]. Removing a photo / item / trip deletes the file too,
// so nothing lingers in Storage after the office downloads the Travel Diary.
export const MISSION_PHOTO_LIMIT = 2

async function deleteMissionPhotoFile(path) {
  if (!storage || !path) return
  try { await deleteObject(ref(storage, path)) } catch (e) { if (e?.code !== 'storage/object-not-found') console.error('deleteMissionPhotoFile:', e) }
}

/** Patch one item inside trip.items atomically (avoids clobbering a concurrent edit). */
async function patchMissionItem(tripId, itemId, fn) {
  const tripRef = doc(db, MISSION_TRIPS, tripId)
  let result
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(tripRef)
    const items = snap.data()?.items || []
    const idx = items.findIndex((i) => i.id === itemId)
    if (idx < 0) throw new Error('This schedule item no longer exists.')
    const next = [...items]
    result = fn(next[idx])
    next[idx] = result.item
    tx.update(tripRef, { items: next, updatedAt: serverTimestamp() })
  })
  return result
}

/**
 * Post-schedule check: { outcome: 'as_planned' | 'changed', note, by } marks the item
 * Completed (view-only); null reopens it.
 */
export async function setMissionItemCompletion(tripId, itemId, completion) {
  await patchMissionItem(tripId, itemId, (item) => {
    const { completion: _old, ...rest } = item
    if (!completion) return { item: rest }
    return {
      item: {
        ...rest,
        completion: {
          outcome: completion.outcome === 'changed' ? 'changed' : 'as_planned',
          note: String(completion.note || '').trim().slice(0, 500),
          by: String(completion.by || '').slice(0, 120),
          at: Date.now(),
        },
      },
    }
  })
}

/** Upload one (already compressed) image blob to a schedule item. */
export async function addMissionItemPhoto(tripId, itemId, blob) {
  if (!storage) throw new Error('Storage unavailable')
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const path = `mission_trips/${tripId}/${itemId}_${id}.jpg`
  const snap = await uploadBytes(ref(storage, path), blob, { contentType: 'image/jpeg' })
  const url = await getDownloadURL(snap.ref)
  try {
    await patchMissionItem(tripId, itemId, (item) => {
      const photos = item.photos || []
      if (photos.length >= MISSION_PHOTO_LIMIT) throw new Error(`Only ${MISSION_PHOTO_LIMIT} photos per item.`)
      return { item: { ...item, photos: [...photos, { id, url, path }] } }
    })
  } catch (e) {
    await deleteMissionPhotoFile(path) // don't leave an orphan file behind
    throw e
  }
}

export async function removeMissionItemPhoto(tripId, itemId, photo) {
  await patchMissionItem(tripId, itemId, (item) => ({ item: { ...item, photos: (item.photos || []).filter((ph) => ph.id !== photo.id) } }))
  await deleteMissionPhotoFile(photo.path)
}

/** Delete the Storage files of the given photos (used when an item is removed). */
export async function deleteMissionPhotoFiles(photos) {
  await Promise.all((photos || []).map((ph) => deleteMissionPhotoFile(ph.path)))
}

/** "Free up space": delete every photo of the trip from Storage and from the plan. */
export async function clearMissionTripPhotos(tripId) {
  const tripRef = doc(db, MISSION_TRIPS, tripId)
  const snap = await getDoc(tripRef)
  const items = snap.data()?.items || []
  const guests = await getDocs(collection(db, MISSION_TRIPS, tripId, 'guests'))
  const paths = [
    ...items.flatMap((it) => (it.photos || []).map((ph) => ph.path)),
    ...guests.docs.flatMap((g) => guestPhotoPaths(g.data())),
  ]
  await Promise.all(paths.map(deleteMissionPhotoFile))
  await runTransaction(db, async (tx) => {
    const cur = await tx.get(tripRef)
    const next = (cur.data()?.items || []).map((it) => { const { photos: _p, ...rest } = it; return rest })
    tx.update(tripRef, { items: next, updatedAt: serverTimestamp() })
  })
  const withPhotos = guests.docs.filter((g) => guestPhotoPaths(g.data()).length)
  if (withPhotos.length) {
    const batch = writeBatch(db)
    withPhotos.forEach((g) => batch.update(g.ref, { photos: deleteField() }))
    await batch.commit()
  }
  return paths.length
}

// ── Guest photos (team members, through the public link) ──
// Stored on the guest's own entry: photos: { [itemId]: [{ id, url, path }] }, files at
// mission_trips/{tripId}/guests/{guestId}/… (storage.rules allows this only while the
// link is open). MISSION_PHOTO_LIMIT applies per guest per item.
function guestPhotoPaths(data) {
  const p = data?.photos
  if (!p || typeof p !== 'object') return []
  return Object.values(p).flatMap((arr) => (Array.isArray(arr) ? arr.map((ph) => ph?.path).filter((x) => typeof x === 'string') : []))
}

export async function addMissionGuestPhoto(tripId, guestId, itemId, blob) {
  if (!storage) throw new Error('Storage unavailable')
  const gRef = doc(db, MISSION_TRIPS, tripId, 'guests', guestId)
  const cur = (await getDoc(gRef)).data()?.photos?.[itemId] || []
  if (cur.length >= MISSION_PHOTO_LIMIT) throw new Error(`Only ${MISSION_PHOTO_LIMIT} photos per item.`)
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const path = `mission_trips/${tripId}/guests/${guestId}/${itemId}_${id}.jpg`
  const snap = await uploadBytes(ref(storage, path), blob, { contentType: 'image/jpeg' })
  const url = await getDownloadURL(snap.ref)
  const photo = { id, url, path }
  try {
    await updateDoc(gRef, { [`photos.${itemId}`]: [...cur, photo], updatedAt: serverTimestamp() })
  } catch (e) {
    await deleteMissionPhotoFile(path)
    throw e
  }
  return photo
}

/** Guest removes their own photo, or the office removes any guest's photo. */
export async function removeMissionGuestPhoto(tripId, guestId, itemId, photo) {
  const gRef = doc(db, MISSION_TRIPS, tripId, 'guests', guestId)
  const cur = (await getDoc(gRef)).data()?.photos?.[itemId] || []
  await updateDoc(gRef, { [`photos.${itemId}`]: cur.filter((ph) => ph?.id !== photo.id), updatedAt: serverTimestamp() })
  await deleteMissionPhotoFile(photo.path)
}

export function subscribeToMissionTripGuests(tripId, onData, onError) {
  if (!db || !tripId) { onData([]); return () => {} }
  return onSnapshot(
    collection(db, MISSION_TRIPS, tripId, 'guests'),
    (snap) => onData(snap.docs.map(mapMissionGuest).sort((a, b) => a.name.localeCompare(b.name))),
    (err) => { console.error('subscribeToMissionTripGuests:', err); onError?.(err) },
  )
}

/** Manager-side edit of a team member (room, pickup note, or any answer). */
export async function updateMissionTripGuest(tripId, guestId, patch) {
  await updateDoc(doc(db, MISSION_TRIPS, tripId, 'guests', guestId), { ...patch, updatedAt: serverTimestamp() })
}

export async function deleteMissionTripGuest(tripId, guestId) {
  const gRef = doc(db, MISSION_TRIPS, tripId, 'guests', guestId)
  const paths = guestPhotoPaths((await getDoc(gRef)).data())
  await deleteDoc(gRef)
  await Promise.all(paths.map(deleteMissionPhotoFile))
}

/** Public (signed-out) read of the plan by its link token; null when closed / missing. */
export async function getMissionTripByToken(token) {
  if (!db || !token) return null
  const snap = await getDoc(doc(db, MISSION_TRIPS, token))
  return snap.exists() ? mapMissionDoc(snap) : null
}

export async function getMissionTripGuestPublic(token, guestId) {
  if (!db || !token || !guestId) return null
  const snap = await getDoc(doc(db, MISSION_TRIPS, token, 'guests', guestId))
  return snap.exists() ? mapMissionGuest(snap) : null
}

/** A team member adds themselves through the link. Returns the new guest id. */
export async function addMissionTripGuestPublic(token, guest) {
  const ref = await addDoc(collection(db, MISSION_TRIPS, token, 'guests'), {
    ...pickMissionGuest(guest), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  })
  return ref.id
}

/** A team member rates a meal (stored on their own entry: ratings.{itemId}). */
export async function rateMissionTripItemPublic(token, guestId, itemId, { stars, comment }) {
  const s = Math.round(Number(stars))
  if (!(s >= 1 && s <= 5)) throw new Error('Pick 1 to 5 stars.')
  await updateDoc(doc(db, MISSION_TRIPS, token, 'guests', guestId), {
    [`ratings.${itemId}`]: { stars: s, comment: String(comment || '').trim().slice(0, 300), at: Date.now() },
    updatedAt: serverTimestamp(),
  })
}

export async function updateMissionTripGuestPublic(token, guestId, guest) {
  await updateDoc(doc(db, MISSION_TRIPS, token, 'guests', guestId), { ...pickMissionGuest(guest), updatedAt: serverTimestamp() })
}

// ─── Time-bounded page access (SP Office secretary) ──────────────────────────
// See utils/tempAccess.js for the model. Grants are written only by the Founder
// (firestore.rules → temp_access_grants); every change is logged to temp_access_log.

/** Live grant doc for one user (the grantee reads his own). cb(docData | null). */
export function subscribeTempAccessGrant(uid, cb, onError) {
  if (!db || !uid) { cb(null); return () => {} }
  return onSnapshot(
    doc(db, TEMP_ACCESS_COLLECTION, uid),
    (snap) => cb(snap.exists() ? { id: snap.id, ...snap.data() } : null),
    (e) => { cb(null); if (onError) onError(e) }
  )
}

/** Founder: every grant doc, live. cb(array). */
export function subscribeAllTempAccessGrants(cb, onError) {
  if (!db) { cb([]); return () => {} }
  return onSnapshot(
    collection(db, TEMP_ACCESS_COLLECTION),
    (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    (e) => { cb([]); if (onError) onError(e) }
  )
}

/** Founder: accounts that can receive a grant (anyone holding an SP Office position). */
export async function listTempAccessGrantees() {
  if (!db) return []
  const snap = await getDocs(query(collection(db, 'users'), where('departments', 'array-contains', TEMP_ACCESS_GRANTEE_DEPARTMENT)))
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((u) => u.status !== 'inactive' && u.globalRole !== 'FOUNDER')
    .map((u) => ({ uid: u.id, name: u.name || u.email || 'SP Office', email: u.email || '' }))
}

/**
 * Founder: grant (or extend / re-level) `grantee` access to `department` for `hours`
 * from now. Grant + audit entry are written in one batch.
 */
export async function grantTempAccess({ grantee, department, hours, level, grantedBy }) {
  if (!db) throw new Error('Database unavailable')
  if (!grantee?.uid) throw new Error('Choose who gets access')
  if (!isGrantableDepartment(department)) throw new Error(`${department || 'This page'} can't be shared`)
  const h = Number(hours)
  if (!(h > 0) || h > MAX_TEMP_ACCESS_HOURS) throw new Error(`Access can last at most ${MAX_TEMP_ACCESS_HOURS / 24} days`)
  const lvl = level === 'COORDINATOR' ? 'COORDINATOR' : 'DIRECTOR'
  const expiresAt = Timestamp.fromMillis(Date.now() + h * 3600 * 1000)
  const batch = writeBatch(db)
  batch.set(doc(db, TEMP_ACCESS_COLLECTION, grantee.uid), {
    uid: grantee.uid,
    name: grantee.name || '',
    grants: {
      [department]: {
        level: lvl,
        expiresAt,
        grantedAt: serverTimestamp(),
        grantedBy: grantedBy?.uid || '',
        grantedByName: grantedBy?.name || '',
      },
    },
    updatedAt: serverTimestamp(),
  }, { merge: true })
  batch.set(doc(collection(db, TEMP_ACCESS_LOG_COLLECTION)), {
    action: 'grant',
    uid: grantee.uid,
    name: grantee.name || '',
    department,
    level: lvl,
    hours: h,
    expiresAt,
    by: grantedBy?.uid || '',
    byName: grantedBy?.name || '',
    at: serverTimestamp(),
  })
  await batch.commit()
  return expiresAt.toMillis()
}

/** Founder: end a grant now. */
export async function revokeTempAccess({ grantee, department, revokedBy }) {
  if (!db || !grantee?.uid || !department) return
  const batch = writeBatch(db)
  batch.update(
    doc(db, TEMP_ACCESS_COLLECTION, grantee.uid),
    new FieldPath('grants', department), deleteField(),
    'updatedAt', serverTimestamp()
  )
  batch.set(doc(collection(db, TEMP_ACCESS_LOG_COLLECTION)), {
    action: 'revoke',
    uid: grantee.uid,
    name: grantee.name || '',
    department,
    by: revokedBy?.uid || '',
    byName: revokedBy?.name || '',
    at: serverTimestamp(),
  })
  await batch.commit()
}

/** Founder: recent grant/revoke history (newest first). */
export async function getTempAccessLog(max = 30) {
  if (!db) return []
  const snap = await getDocs(query(collection(db, TEMP_ACCESS_LOG_COLLECTION), orderBy('at', 'desc'), limit(max)))
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
}

// ── Building Project ──────────────────────────────────────────────────────────
// A standalone project (not a department) for the church building: its own
// expenses, donations and pledges, kept apart from the regular Accounts
// (finance_income / finance_expense never see these). Access: the Founder plus
// the people the Founder lists in building_project/settings.memberUids
// (mirrored by isBuildingMember() in firestore.rules).

const BUILDING_SETTINGS_REF = () => doc(db, 'building_project', 'settings')

/** Live settings doc ({ name, budget, memberUids, members }); null if unset or not allowed. */
export function subscribeBuildingSettings(onData, onError) {
  if (!db) { onData(null); return () => {} }
  return onSnapshot(
    BUILDING_SETTINGS_REF(),
    (snap) => onData(snap.exists() ? snap.data() : {}),
    (err) => { onData(null); onError?.(err) },
  )
}

export async function saveBuildingSettings(patch) {
  if (!db) throw new Error('Database unavailable')
  await setDoc(BUILDING_SETTINGS_REF(), {
    ...patch,
    updatedAt: serverTimestamp(),
    updatedBy: auth?.currentUser?.uid || '',
  }, { merge: true })
}

const BUILDING_COLLECTIONS = {
  expense: 'building_expenses',
  donation: 'building_donations',
  pledge: 'building_pledges',
}

function buildingCol(kind) {
  const name = BUILDING_COLLECTIONS[kind]
  if (!name) throw new Error(`Unknown building entry kind: ${kind}`)
  return collection(db, name)
}

/** Live list of one kind ('expense' | 'donation' | 'pledge'), newest date first. */
export function subscribeBuildingEntries(kind, onData, onError) {
  if (!db) { onData([]); return () => {} }
  return onSnapshot(
    buildingCol(kind),
    (snap) => {
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      rows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      onData(rows)
    },
    (err) => onError?.(err),
  )
}

function cleanBuildingEntry(data) {
  const out = {}
  Object.entries(data || {}).forEach(([k, v]) => {
    if (v === undefined) return
    out[k] = typeof v === 'string' ? v.trim() : v
  })
  if ('amount' in out) out.amount = Number(out.amount) || 0
  return out
}

export async function addBuildingEntry(kind, data, byName = '') {
  if (!db) throw new Error('Database unavailable')
  const ref = await addDoc(buildingCol(kind), {
    ...cleanBuildingEntry(data),
    createdAt: serverTimestamp(),
    createdBy: auth?.currentUser?.uid || '',
    createdByName: byName,
  })
  return ref.id
}

export async function updateBuildingEntry(kind, id, data, byName = '') {
  if (!db) throw new Error('Database unavailable')
  await updateDoc(doc(buildingCol(kind), id), {
    ...cleanBuildingEntry(data),
    updatedAt: serverTimestamp(),
    updatedBy: auth?.currentUser?.uid || '',
    updatedByName: byName,
  })
}

export async function deleteBuildingEntry(kind, id, billPath) {
  if (!db) throw new Error('Database unavailable')
  await deleteDoc(doc(buildingCol(kind), id))
  if (billPath) await deleteBuildingBillFile(billPath)
}

/** Upload a bill photo (already compressed Blob) or PDF File; returns { url, path, name, type }. */
export async function uploadBuildingBill(fileOrBlob, originalName = '') {
  if (!storage) throw new Error('Storage unavailable')
  const isPdf = (fileOrBlob.type || '') === 'application/pdf'
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const path = `building_bills/${id}.${isPdf ? 'pdf' : 'jpg'}`
  const contentType = isPdf ? 'application/pdf' : 'image/jpeg'
  const snap = await uploadBytes(ref(storage, path), fileOrBlob, { contentType })
  const url = await getDownloadURL(snap.ref)
  return { url, path, name: originalName || (isPdf ? 'bill.pdf' : 'bill.jpg'), type: contentType }
}

export async function deleteBuildingBillFile(path) {
  if (!storage || !path) return
  try { await deleteObject(ref(storage, path)) } catch { /* already gone */ }
}

// ─── Event Live Control share link (public, no login) ─────────────────────────
// Event Management → Live Control → Share Live Link. event_live_links/{eventId}
// (staff only) holds the event's current token; event_live/{token} is the public
// doc the link /live/{eventId}?token=… opens: a snapshot of only what volunteers
// need (program names + timings, cell names + member names, attendance, the
// permissions and expiry). Never budget, team, PCS data or internal ids on screen.
// Staff writes to the event mirror here (opsBy 'staff', see updateDepartmentEvent);
// volunteer writes (opsBy 'volunteer') are merged back into the event by the admin
// Live Control screen (useEventLiveSync). See firestore.rules → event_live.
const EVENT_LIVE_LINKS = 'event_live_links'
const EVENT_LIVE = 'event_live'

/** Only the program fields volunteers see / change. */
function livePrograms(programs) {
  return (Array.isArray(programs) ? programs : []).map((p) => ({
    id: String(p?.id || ''),
    programNo: p?.programNo ?? null,
    programName: String(p?.programName || ''),
    programBy: String(p?.programBy || ''),
    duration: p?.duration ?? '',
    realtime: {
      startAtMs: p?.realtime?.startAtMs ?? null,
      time: p?.realtime?.time ?? null,
      durationMinutes: p?.realtime?.durationMinutes ?? null,
    },
  }))
}

/** The live fields of an event, as the public doc stores them. */
function liveFieldsFromEvent(ev) {
  const out = {}
  if (ev.name !== undefined) out.eventName = String(ev.name || '')
  if (ev.date !== undefined) out.eventDate = String(ev.date || '')
  if (ev.programScheduleStartTime !== undefined) out.programScheduleStartTime = String(ev.programScheduleStartTime || '')
  if (ev.programs !== undefined) out.programs = livePrograms(ev.programs)
  if (ev.liveCellAttendance !== undefined) out.liveCellAttendance = ev.liveCellAttendance && typeof ev.liveCellAttendance === 'object' ? ev.liveCellAttendance : {}
  if (ev.liveNonCellAttendees !== undefined) out.liveNonCellAttendees = (Array.isArray(ev.liveNonCellAttendees) ? ev.liveNonCellAttendees : [])
    .map((a) => ({ id: String(a?.id || ''), name: String(a?.name || '').trim(), eventId: String(a?.eventId || '') }))
    .filter((a) => a.id && a.name)
  return out
}

/** Active cell groups with member names only (the volunteer attendance roster). */
async function liveCellRoster() {
  const groups = (await getCellGroups('Cell')).filter((g) => g.status !== 'inactive')
  const cells = await Promise.all(groups.map(async (g) => {
    const members = (await getCellGroupMembers(g.id).catch(() => []))
      .filter((m) => m.status !== 'inactive' && String(m.name || '').trim())
      // key = the name admin attendance stores; label = what volunteers see.
      .map((m) => ({ key: String(m.name).trim(), label: String(m.displayName || m.name).trim() }))
      .sort((a, b) => a.label.localeCompare(b.label))
    return { id: g.id, name: g.cellName || 'Cell', members }
  }))
  return cells.sort((a, b) => a.name.localeCompare(b.name))
}

async function hashLivePin(token, pin) {
  const p = String(pin || '').trim()
  if (!p) return ''
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${token}:${p}`))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
export const checkEventLivePin = async (token, pin, pinHash) => (await hashLivePin(token, pin)) === pinHash

/** End of the expiry day ('YYYY-MM-DD'), local time; '' → no expiry. */
function liveExpiry(expiresOn) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiresOn || ''))
  return m ? Timestamp.fromDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59)) : null
}

export async function getEventLiveLink(eventId) {
  if (!db || !eventId) return null
  const snap = await getDoc(doc(db, EVENT_LIVE_LINKS, eventId))
  return snap.exists() ? { id: snap.id, ...snap.data() } : null
}

export function subscribeEventLiveLink(eventId, onChange) {
  if (!db || !eventId) return () => {}
  return onSnapshot(doc(db, EVENT_LIVE_LINKS, eventId),
    (snap) => onChange(snap.exists() ? { id: snap.id, ...snap.data() } : null),
    () => onChange(null))
}

/** Public doc by token (volunteer page + admin sync). */
export function subscribeEventLive(token, onChange, onError) {
  if (!db || !token) return () => {}
  return onSnapshot(doc(db, EVENT_LIVE, token),
    (snap) => onChange(snap.exists() ? { id: snap.id, ...snap.data() } : null),
    (err) => onError?.(err))
}

/**
 * Create (or replace) the event's share link. `event` is the full event record;
 * settings: { timer, attendance, pin, expiresOn 'YYYY-MM-DD' | '' }. A replaced
 * link stops working at once. Returns the new token.
 */
export async function createEventLiveLink(event, settings, by) {
  if (!db || !event?.id) throw new Error('No event')
  const old = await getEventLiveLink(event.id)
  const token = randomToken()
  const cells = await liveCellRoster()
  await setDoc(doc(db, EVENT_LIVE, token), {
    eventId: event.id,
    department: event.department || '',
    ...liveFieldsFromEvent({ ...event, liveNonCellAttendees: event.liveNonCellAttendees || [] }),
    cells,
    perms: { timer: settings.timer !== false, attendance: settings.attendance !== false },
    pinHash: await hashLivePin(token, settings.pin),
    expiresAt: liveExpiry(settings.expiresOn),
    expiresOn: String(settings.expiresOn || ''),
    opsAt: serverTimestamp(),
    opsBy: 'staff',
    createdAt: serverTimestamp(),
    createdBy: by || '',
  })
  await setDoc(doc(db, EVENT_LIVE_LINKS, event.id), {
    token, eventId: event.id, department: event.department || '',
    createdAt: serverTimestamp(), createdBy: by || '',
  })
  if (old?.token && old.token !== token) await deleteDoc(doc(db, EVENT_LIVE, old.token)).catch(() => {})
  return token
}

/** Change permissions / PIN / expiry on the current link (token unchanged). */
export async function updateEventLiveSettings(token, settings) {
  if (!db || !token) return
  const upd = {}
  if (settings.timer !== undefined || settings.attendance !== undefined) {
    upd.perms = { timer: settings.timer !== false, attendance: settings.attendance !== false }
  }
  if (settings.pin !== undefined) upd.pinHash = await hashLivePin(token, settings.pin)
  if (settings.expiresOn !== undefined) {
    upd.expiresOn = String(settings.expiresOn || '')
    upd.expiresAt = liveExpiry(settings.expiresOn)
  }
  await updateDoc(doc(db, EVENT_LIVE, token), upd)
}

/** Re-read the cell rosters into the link (new members since it was made). */
export async function refreshEventLiveRoster(token) {
  if (!db || !token) return
  await updateDoc(doc(db, EVENT_LIVE, token), { cells: await liveCellRoster() })
}

/** Turn the link off: the public doc is deleted, so the URL stops working. */
export async function revokeEventLiveLink(eventId) {
  const link = await getEventLiveLink(eventId)
  if (link?.token) await deleteDoc(doc(db, EVENT_LIVE, link.token)).catch(() => {})
  await deleteDoc(doc(db, EVENT_LIVE_LINKS, eventId))
}

/** Staff → volunteers: copy changed live fields of an event to its open link. */
async function mirrorEventToLive(eventId, data) {
  const fields = liveFieldsFromEvent(data)
  if (!Object.keys(fields).length) return
  const link = await getEventLiveLink(eventId).catch(() => null)
  if (!link?.token) return
  await updateDoc(doc(db, EVENT_LIVE, link.token), { ...fields, opsAt: serverTimestamp(), opsBy: 'staff' }).catch(() => {})
}

/**
 * Volunteer edits from the public doc, merged onto the event's own data: only the
 * recorded timings (by program id, else number) and attendance are taken — never
 * names or durations, so the public doc can't rename the program.
 */
export function mergeEventLiveIntoEvent(ev, live) {
  const byKey = new Map()
  for (const p of Array.isArray(live?.programs) ? live.programs : []) byKey.set(p.id ? `id:${p.id}` : `no:${p.programNo}`, p)
  const programs = (ev.programs || []).map((p) => {
    const lp = byKey.get(p.id ? `id:${p.id}` : `no:${p.programNo}`)
    if (!lp) return p
    const rt = lp.realtime || {}
    return { ...p, realtime: { startAtMs: rt.startAtMs ?? null, time: rt.time ?? null, durationMinutes: rt.durationMinutes ?? null } }
  })
  const att = {}
  for (const [k, v] of Object.entries(live?.liveCellAttendance || {})) if (Array.isArray(v)) att[k] = v.filter((n) => typeof n === 'string')
  return {
    programs,
    liveCellAttendance: att,
    liveNonCellAttendees: Array.isArray(live?.liveNonCellAttendees) ? live.liveNonCellAttendees : (ev.liveNonCellAttendees || []),
  }
}

// ── Volunteer writes (signed out) ── Each touches only its own field so two
// phones marking at once don't overwrite each other.
export async function volunteerSetLivePrograms(token, mutate) {
  const ref = doc(db, EVENT_LIVE, token)
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists()) throw new Error('This live link is no longer active.')
    const next = mutate(livePrograms(snap.data().programs))
    if (!next) return
    tx.update(ref, { programs: livePrograms(next), opsAt: serverTimestamp(), opsBy: 'volunteer' })
  })
}

export async function volunteerMarkCellAttendance(token, cellId, name, present) {
  await updateDoc(doc(db, EVENT_LIVE, token),
    new FieldPath('liveCellAttendance', String(cellId)), present ? arrayUnion(name) : arrayRemove(name),
    'opsAt', serverTimestamp(),
    'opsBy', 'volunteer')
}

export async function volunteerSetNonCellAttendees(token, list) {
  await updateDoc(doc(db, EVENT_LIVE, token), {
    liveNonCellAttendees: liveFieldsFromEvent({ liveNonCellAttendees: list }).liveNonCellAttendees,
    opsAt: serverTimestamp(),
    opsBy: 'volunteer',
  })
}

// ─── Christmas app theme (snow + Santa for every signed-in user) ──────────────
// settings/app_theme.christmas = { active, eventId, eventName, until 'YYYY-MM-DD' }.
// Event Management writes it when an event is published with the Christmas theme
// on (on by default when the name says Christmas / Xmas); every signed-in user
// reads it (MainLayout → ChristmasTheme), and it ends by itself after `until`.
// See firestore.rules → settings/app_theme.
const APP_THEME_DOC = ['settings', 'app_theme']
const CHRISTMAS_NAME = /christmas|x-?mas/i

/** Is the Christmas theme switched on for this event (explicitly, or by its name)? */
export const eventChristmasThemeOn = (ev) =>
  !isNewYearEvent(ev) && (typeof ev?.christmasTheme === 'boolean' ? ev.christmasTheme : CHRISTMAS_NAME.test(String(ev?.name || '')))

const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The theme always runs until 25 December of the event's year (user's call, Dec 2026). */
const christmasThemeEnd = (iso) => `${String(iso || todayIso()).slice(0, 4)}-12-25`

/** Is a theme record live today? (Older records stored the event date; read as 25 Dec.) */
export const christmasThemeLive = (c) => !!c?.active && christmasThemeEnd(c.until) >= todayIso()

export function subscribeAppTheme(onChange) {
  if (!db) return () => {}
  return onSnapshot(doc(db, ...APP_THEME_DOC),
    (snap) => onChange(snap.exists() ? snap.data() : null),
    () => onChange(null))
}

/**
 * After an event's Publish / theme switch changes: turn its app theme on, or off if
 * it was the event driving it. New Year events drive settings/app_theme.newYear
 * = { active, eventId, eventName, year, until }, all others .christmas; an event
 * never holds both.
 */
export async function syncEventAppTheme(ev, by) {
  if (!db || !ev?.id) return
  const ref = doc(db, ...APP_THEME_DOC)
  const snap = await getDoc(ref)
  const saved = snap.exists() ? snap.data() : {}
  const base = { active: true, eventId: ev.id, eventName: String(ev.name || '') }
  const year = newYearOf(ev)
  const want = {
    christmas: ev.isPublished === true && eventChristmasThemeOn(ev) && christmasThemeEnd(ev.date) >= todayIso()
      ? { ...base, until: christmasThemeEnd(ev.date) } : null,
    newYear: ev.isPublished === true && eventNewYearThemeOn(ev) && newYearThemeLive({ active: true, year })
      ? { ...base, year, until: newYearThemeEnd(year) } : null,
  }
  const patch = {}
  for (const [key, next] of Object.entries(want)) {
    const cur = saved[key]
    if (next) {
      if (Object.keys(next).some((k) => cur?.[k] !== next[k])) patch[key] = next
    } else if (cur?.eventId === ev.id && cur.active) patch[key] = { ...cur, active: false }
  }
  if (!Object.keys(patch).length) return
  await setDoc(ref, { ...patch, updatedAt: serverTimestamp(), updatedBy: by || '' }, { merge: true })
}

// ─── Published events, app-wide (Dec 2026) ───────────────────────────────────
// Event Management → Publish Event sets isPublished / publishedAt / publishedBy
// (display name, never an id). Every signed-in user then sees the event's Run of
// Show live (MainLayout → PublishedEventsBanner). See firestore.rules →
// department_events (published events are readable by everyone signed in).

/** Publish / unpublish one event; also switches the Christmas / New Year app theme with it. */
export async function setDepartmentEventPublished(ev, publish, by = '') {
  if (!db || !ev?.id) return
  await updateDepartmentEvent(ev.id, { isPublished: !!publish, publishedBy: by })
  syncEventAppTheme({ ...ev, isPublished: !!publish }, by).catch(() => {})
}

/** Every published event, live (read-only view for all departments). */
export function subscribePublishedDepartmentEvents(onChange, onError) {
  if (!db) { onChange([]); return () => {} }
  const q = query(collection(db, DEPARTMENT_EVENTS_COLLECTION), where('isPublished', '==', true))
  return onSnapshot(q, (snap) => onChange(snap.docs.map((d) => {
    const x = d.data()
    return {
      id: d.id,
      department: x.department || '',
      name: x.name || '',
      date: x.date || '',
      time: x.time || '',
      venue: x.venue || '',
      programs: Array.isArray(x.programs) ? x.programs : [],
      programScheduleStartTime: x.programScheduleStartTime || '',
      publishedAt: toDate(x.publishedAt),
      publishedBy: x.publishedBy || '',
    }
  })), (err) => { if (err?.code !== 'permission-denied') console.error('subscribePublishedDepartmentEvents:', err); onError?.(err); onChange([]) })
}
