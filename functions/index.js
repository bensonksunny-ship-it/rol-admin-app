const { onCall, HttpsError } = require('firebase-functions/v2/https')
const { onSchedule } = require('firebase-functions/v2/scheduler')
const admin = require('firebase-admin')
const { relocatePerson, restorePerson, applyPendingRelocations, canRelocate, userDirectoryRow, RelocationError } = require('./relocation')

if (!admin.apps.length) {
  admin.initializeApp()
}

// Debug helper: confirms callable receives auth context
exports.whoAmI = onCall(async (request) => {
  const uid = request.auth?.uid || null
  return { uid }
})

/**
 * Admin-only user creation.
 * - Creates Firebase Auth user (email + password=membershipNumber)
 * - Creates matching Firestore profile at users/{uid}
 */
exports.adminCreateUser = onCall(async (request) => {
  const callerUid = request.auth && request.auth.uid
  if (!callerUid) {
    throw new HttpsError('unauthenticated', 'Must be signed in')
  }

  const db = admin.firestore()
  const callerSnap = await db.collection('users').doc(callerUid).get()
  const caller = callerSnap.exists ? callerSnap.data() : null
  const callerRole = caller && caller.role
  const callerGlobalRole = caller && caller.globalRole

  // Only FOUNDER may create users (backward compatible with legacy role Founder)
  if (callerGlobalRole !== 'FOUNDER' && callerRole !== 'Founder' && request.auth?.token?.globalRole !== 'FOUNDER') {
    throw new HttpsError('permission-denied', 'Only Founder can create users')
  }

  const {
    name,
    email,
    phone,
    membershipNumber, // used as password
    personId,
    role,
    globalRole,
    department,
    departments,
    positions,
    cellGroup,
    cellId,
    status,
    linkUid, // an existing login with no profile (pending sign-in): give it this profile
  } = request.data || {}

  const cleanEmail = String(email || '').trim().toLowerCase()
  const cleanMembershipNumber = String(membershipNumber || '').trim()
  const cleanLinkUid = String(linkUid || '').trim()

  if (!cleanEmail || (!cleanMembershipNumber && !cleanLinkUid)) {
    throw new HttpsError('invalid-argument', 'Email and Membership Number are required')
  }

  // Derive role/departments from positions if provided
  let finalRole = role || ''
  let finalDepartments = Array.isArray(departments) ? departments : (department ? [department] : [])
  let finalDepartment = finalDepartments[0] || department || ''
  const finalPositions = Array.isArray(positions) && positions.length
    ? positions.filter((p) => p && (p.department || p.position || p.role)).slice(0, 4)
    : []

  if (finalPositions.length) {
    const deptSet = new Set(finalPositions.map((p) => p.department).filter(Boolean))
    finalDepartments = Array.from(deptSet)
    finalDepartment = finalDepartments[0] || ''
    const hasDirector = finalPositions.some((p) => p.position === 'Director')
    const hasCoordinator = finalPositions.some((p) => p.position === 'Coordinator' || p.position === 'Cell Leader')
    if (hasDirector) finalRole = 'Director'
    else if (hasCoordinator) finalRole = 'Coordinator'
    else finalRole = 'Viewer'
  }

  // Ensure email + membershipNumber uniqueness at Firestore level
  const emailSnap = await db
    .collection('users')
    .where('email', '==', cleanEmail)
    .limit(1)
    .get()
  if (!emailSnap.empty) {
    throw new HttpsError('already-exists', 'Email already exists')
  }

  if (cleanMembershipNumber) {
    const memSnap = await db
      .collection('users')
      .where('membershipNumber', '==', cleanMembershipNumber)
      .limit(1)
      .get()
    if (!memSnap.empty) {
      throw new HttpsError('already-exists', 'Membership Number already exists')
    }
  }

  // 1) Create the Auth user — or adopt a login that already exists without a profile
  //    (a pending sign-in, or someone who signed up before the Founder added them).
  let uid
  const adopt = async (record) => {
    if ((await db.collection('users').doc(record.uid).get()).exists) {
      throw new HttpsError('already-exists', 'This login already has a profile')
    }
    return record.uid
  }
  if (cleanLinkUid) {
    let record
    try { record = await admin.auth().getUser(cleanLinkUid) } catch { throw new HttpsError('not-found', 'Login not found') }
    uid = await adopt(record)
  } else {
    try {
      const userRecord = await admin.auth().createUser({
        email: cleanEmail,
        password: cleanMembershipNumber,
        displayName: name || '',
        disabled: status === 'inactive',
      })
      uid = userRecord.uid
    } catch (e) {
      if (e?.code !== 'auth/email-already-exists') throw e
      uid = await adopt(await admin.auth().getUserByEmail(cleanEmail))
    }
  }

  // 2) Create Firestore profile under users/{uid}
  await db.collection('users').doc(uid).set({
    name: name || '',
    email: cleanEmail,
    phone: phone || '',
    membershipNumber: cleanMembershipNumber,
    personId: personId || '',
    role: finalRole,
    globalRole: globalRole === 'FOUNDER' ? 'FOUNDER' : null,
    department: finalDepartment,
    departments: finalDepartments,
    positions: finalPositions,
    cellGroup: cellGroup || '',
    cellId: cellId || '',
    status: status || 'active',
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    createdBy: callerUid,
  })
  await db.collection('pending_logins').doc(uid).delete()

  // Keep Auth custom claims in sync for Founder users
  if (globalRole === 'FOUNDER') {
    await admin.auth().setCustomUserClaims(uid, { globalRole: 'FOUNDER' })
  }

  // Best-effort audit log (must not fail user creation)
  try {
    await db.collection('audit_logs').add({
      action: 'CREATE_USER',
      performedBy: callerUid,
      performedByName: caller?.name || caller?.displayName || caller?.email || '',
      targetId: uid,
      targetType: 'USER',
      department: finalDepartment || null,
      details: {
        email: cleanEmail,
        departments: finalDepartments,
        role: finalRole,
        globalRole: globalRole === 'FOUNDER' ? 'FOUNDER' : null,
      },
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    })
  } catch (err) {
    console.warn('Audit log failed (CREATE_USER):', err)
  }

  return { uid }
})

/**
 * Admin-only user update.
 * - Syncs Firebase Auth (password, email, displayName, disabled) when relevant fields change
 * - Updates matching Firestore profile at users/{uid}
 */
exports.adminUpdateUser = onCall(async (request) => {
  const callerUid = request.auth?.uid
  if (!callerUid) throw new HttpsError('unauthenticated', 'Must be signed in')

  const db = admin.firestore()
  const callerSnap = await db.collection('users').doc(callerUid).get()
  const caller = callerSnap.exists ? callerSnap.data() : null
  const callerGlobalRole = caller?.globalRole
  const callerRole = caller?.role

  if (callerGlobalRole !== 'FOUNDER' && callerRole !== 'Founder' && request.auth?.token?.globalRole !== 'FOUNDER') {
    throw new HttpsError('permission-denied', 'Only Founder can update users')
  }

  const {
    uid,
    name,
    email,
    phone,
    membershipNumber,
    personId,
    role,
    department,
    departments,
    positions,
    cellGroup,
    cellId,
    status,
  } = request.data || {}

  const targetUid = String(uid || '').trim()
  if (!targetUid) throw new HttpsError('invalid-argument', 'uid is required')

  const targetSnap = await db.collection('users').doc(targetUid).get()
  if (!targetSnap.exists) throw new HttpsError('not-found', 'User not found')
  const current = targetSnap.data()

  const cleanEmail = email !== undefined ? String(email || '').trim().toLowerCase() : undefined
  const cleanMembershipNumber = membershipNumber !== undefined ? String(membershipNumber || '').trim() : undefined

  // Uniqueness checks (only when values actually change)
  if (cleanEmail !== undefined && cleanEmail !== current.email) {
    const emailSnap = await db.collection('users').where('email', '==', cleanEmail).limit(1).get()
    if (!emailSnap.empty && emailSnap.docs[0].id !== targetUid) {
      throw new HttpsError('already-exists', 'Email already in use by another user')
    }
  }
  if (cleanMembershipNumber !== undefined && cleanMembershipNumber !== String(current.membershipNumber || '')) {
    const memSnap = await db.collection('users').where('membershipNumber', '==', cleanMembershipNumber).limit(1).get()
    if (!memSnap.empty && memSnap.docs[0].id !== targetUid) {
      throw new HttpsError('already-exists', 'Membership Number already in use by another user')
    }
  }

  // Sync Firebase Auth — password, email, displayName, disabled
  const authUpdate = {}
  if (name !== undefined) authUpdate.displayName = String(name || '')
  if (cleanEmail !== undefined && cleanEmail !== current.email) authUpdate.email = cleanEmail
  if (cleanMembershipNumber !== undefined && cleanMembershipNumber !== String(current.membershipNumber || '')) {
    authUpdate.password = cleanMembershipNumber
  }
  if (status !== undefined && status !== current.status) {
    authUpdate.disabled = status === 'inactive'
  }
  if (Object.keys(authUpdate).length) {
    await admin.auth().updateUser(targetUid, authUpdate)
  }

  // Build Firestore payload (only include defined fields)
  const firestorePayload = {}
  if (name !== undefined) firestorePayload.name = String(name || '')
  if (cleanEmail !== undefined) firestorePayload.email = cleanEmail
  if (phone !== undefined) firestorePayload.phone = String(phone || '')
  if (cleanMembershipNumber !== undefined) firestorePayload.membershipNumber = cleanMembershipNumber
  if (personId !== undefined) firestorePayload.personId = String(personId || '')
  if (role !== undefined) firestorePayload.role = String(role)
  if (department !== undefined) firestorePayload.department = department
  if (departments !== undefined) firestorePayload.departments = Array.isArray(departments) ? departments : []
  if (positions !== undefined) {
    firestorePayload.positions = Array.isArray(positions)
      ? positions.filter((p) => p && (p.department || p.position || p.role)).slice(0, 10)
      : []
  }
  if (cellGroup !== undefined) firestorePayload.cellGroup = String(cellGroup || '')
  if (cellId !== undefined) firestorePayload.cellId = String(cellId || '')
  if (status !== undefined) firestorePayload.status = String(status)

  if (Object.keys(firestorePayload).length) {
    await db.collection('users').doc(targetUid).update(firestorePayload)
  }

  try {
    await db.collection('audit_logs').add({
      action: 'UPDATE_USER',
      performedBy: callerUid,
      performedByName: caller?.name || caller?.email || '',
      targetId: targetUid,
      targetType: 'USER',
      department: firestorePayload.department || current.department || null,
      details: firestorePayload,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    })
  } catch (err) {
    console.warn('Audit log failed (UPDATE_USER):', err)
  }

  return { uid: targetUid }
})

// Founder-only: assign/remove globalRole=FOUNDER and set matching Auth custom claim
exports.setGlobalRole = onCall(async (request) => {
  const callerUid = request.auth?.uid
  if (!callerUid) throw new HttpsError('unauthenticated', 'Must be signed in')

  const db = admin.firestore()
  const callerSnap = await db.collection('users').doc(callerUid).get()
  const caller = callerSnap.exists ? callerSnap.data() : null
  const callerIsFounder =
    request.auth?.token?.globalRole === 'FOUNDER' ||
    caller?.globalRole === 'FOUNDER' ||
    caller?.role === 'Founder'

  // Break-glass: if there is no Founder at all, allow legacy Admin to self-promote ONLY (to avoid permanent lockout).
  let breakGlassAllowed = false
  if (!callerIsFounder && caller?.role === 'Admin') {
    const founders = await db.collection('users').where('globalRole', '==', 'FOUNDER').limit(1).get()
    const legacyFounders = await db.collection('users').where('role', '==', 'Founder').limit(1).get()
    breakGlassAllowed = founders.empty && legacyFounders.empty
  }

  if (!callerIsFounder && !breakGlassAllowed) {
    throw new HttpsError('permission-denied', 'Only Founder can set global roles')
  }

  const { uid, globalRole } = request.data || {}
  const targetUid = String(uid || '').trim()
  if (!targetUid) throw new HttpsError('invalid-argument', 'uid is required')

  if (breakGlassAllowed && targetUid !== callerUid) {
    throw new HttpsError('permission-denied', 'Admin may only self-promote when no Founder exists')
  }

  // Prevent self-removal
  if (targetUid === callerUid && globalRole !== 'FOUNDER') {
    throw new HttpsError('failed-precondition', 'Founder cannot remove their own Founder role')
  }

  const next = globalRole === 'FOUNDER' ? 'FOUNDER' : null
  await db.collection('users').doc(targetUid).set({ globalRole: next }, { merge: true })
  await admin.auth().setCustomUserClaims(targetUid, next ? { globalRole: 'FOUNDER' } : {})

  // Best-effort audit log
  try {
    await db.collection('audit_logs').add({
      action: 'ASSIGN_ROLE',
      performedBy: callerUid,
      performedByName: caller?.name || caller?.displayName || caller?.email || '',
      targetId: targetUid,
      targetType: 'USER',
      department: null,
      details: { globalRole: next },
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
    })
  } catch (err) {
    console.warn('Audit log failed (ASSIGN_ROLE):', err)
  }

  return { uid: targetUid, globalRole: next }
})

/**
 * One-time migration: backfill departments[] and positions[] for legacy users.
 * Only Founder (or break-glass Admin when no Founder exists) may run this.
 */
exports.migrateUserDepartmentsAndPositions = onCall(async (request) => {
  const callerUid = request.auth?.uid
  if (!callerUid) throw new HttpsError('unauthenticated', 'Must be signed in')

  const db = admin.firestore()
  const callerSnap = await db.collection('users').doc(callerUid).get()
  const caller = callerSnap.exists ? callerSnap.data() : null

  const callerIsFounder =
    request.auth?.token?.globalRole === 'FOUNDER' ||
    caller?.globalRole === 'FOUNDER' ||
    caller?.role === 'Founder'

  if (!callerIsFounder) {
    throw new HttpsError('permission-denied', 'Only Founder can run migration')
  }

  const updated = []
  let lastDoc = null

  while (true) {
    let q = db.collection('users').orderBy(admin.firestore.FieldPath.documentId()).limit(200)
    if (lastDoc) q = q.startAfter(lastDoc)
    const snap = await q.get()
    if (snap.empty) break
    const batch = db.batch()

    for (const docSnap of snap.docs) {
      const data = docSnap.data() || {}
      const id = docSnap.id

      const positions = Array.isArray(data.positions) ? data.positions.filter(Boolean) : []
      const departments = Array.isArray(data.departments) ? data.departments.filter(Boolean) : []
      const primaryDept = data.department || null
      const role = data.role || ''

      let nextPositions = positions.slice(0, 4)
      let nextDepartments = departments.slice()

      const hasPositions = nextPositions.length > 0
      const hasDepartments = nextDepartments.length > 0

      // Derive departments from positions if missing
      if (!hasDepartments && hasPositions) {
        const set = new Set(nextPositions.map((p) => p.department).filter(Boolean))
        nextDepartments = Array.from(set)
      }

      // Legacy users: have department/role but no positions[]/departments[]
      const isLegacyLike = primaryDept && (!hasPositions || !hasDepartments)
      if (isLegacyLike) {
        if (!hasPositions) {
          // Create a single position based on legacy role
          let position = 'Associate'
          if (role === 'Director' || role === 'FOUNDERR' || role === 'FOUNDER') position = 'Director'
          else if (role === 'Coordinator' || role === 'COORDINATOR') position = 'Coordinator'
          else if (role === 'Cell Leader') position = 'Cell Leader'

          nextPositions.push({
            department: primaryDept,
            position,
          })
        }
        if (!nextDepartments.length) {
          nextDepartments = [primaryDept]
        }
      }

      // Nothing to change
      const samePositions =
        JSON.stringify(positions) === JSON.stringify(nextPositions)
      const sameDepartments =
        JSON.stringify(departments) === JSON.stringify(nextDepartments)
      if (samePositions && sameDepartments) continue

      batch.update(docSnap.ref, {
        positions: nextPositions,
        departments: nextDepartments,
      })
      updated.push(id)
    }

    if (!updated.length) {
      lastDoc = snap.docs[snap.docs.length - 1]
      if (snap.size < 200) break
      continue
    }

    await batch.commit()
    lastDoc = snap.docs[snap.docs.length - 1]
    if (snap.size < 200) break
  }

  return { updatedCount: updated.length }
})

/**
 * Backfills `user_directory` (public name/email/role/department — no phone or
 * membershipNumber) from the full `users` collection, using the Admin SDK so it
 * runs regardless of the caller's own Firestore rule access. Only the `users`
 * read needs elevation; every field written here is already meant to be public
 * per firestore.rules, so any signed-in caller (not just Founder/Admin) may run
 * this. Used by the Messages "new conversation" picker so search results aren't
 * limited to whichever users a Founder session happened to sync.
 */
exports.syncUserDirectory = onCall(async (request) => {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Must be signed in')

  const db = admin.firestore()
  const usersSnap = await db.collection('users').get()
  const docs = usersSnap.docs

  let synced = 0
  for (let i = 0; i < docs.length; i += 400) {
    const chunk = docs.slice(i, i + 400)
    const batch = db.batch()
    chunk.forEach((docSnap) => {
      const data = docSnap.data() || {}
      batch.set(db.collection('user_directory').doc(docSnap.id), userDirectoryRow(docSnap.id, data), { merge: true })
      synced += 1
    })
    await batch.commit()
  }

  return { syncedCount: synced }
})

function toISTDate(now = new Date()) {
  return new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
}

function formatISODateYYYYMMDD(d) {
  const dt = d instanceof Date ? d : new Date(d)
  if (Number.isNaN(dt.getTime())) return ''
  const yyyy = dt.getFullYear()
  const mm = String(dt.getMonth() + 1).padStart(2, '0')
  const dd = String(dt.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function meetingDayToJsDay(meetingDay) {
  const s = String(meetingDay || '')
    .trim()
    .toLowerCase()
  if (!s) return null
  if (s.startsWith('sun')) return 0
  if (s.startsWith('mon')) return 1
  if (s.startsWith('tue') || s.startsWith('tues')) return 2
  if (s.startsWith('wed')) return 3
  if (s.startsWith('thu') || s.startsWith('thur') || s.startsWith('thurs')) return 4
  if (s.startsWith('fri')) return 5
  if (s.startsWith('sat')) return 6
  return null
}

function computeMeetingDateYYYYMMDD(meetingDay, weekStartIST) {
  const jsDay = meetingDayToJsDay(meetingDay)
  if (jsDay == null) return formatISODateYYYYMMDD(weekStartIST)
  // weekStartIST is Sunday 00:00 (cell week = Sun–Sat); JS Sunday=0..Saturday=6 is the offset.
  const dt = new Date(weekStartIST)
  dt.setDate(weekStartIST.getDate() + jsDay)
  return formatISODateYYYYMMDD(dt)
}

function computeWeekRangeYYYYMMDD(now = new Date()) {
  const nowIST = toISTDate(now)
  const day = nowIST.getDay() // Sun=0..Sat=6
  const weekStart = new Date(nowIST) // Sunday that starts the cell week (Sun–Sat)
  weekStart.setDate(nowIST.getDate() - day)
  weekStart.setHours(0, 0, 0, 0)
  const weekEnd = new Date(weekStart)
  weekEnd.setDate(weekStart.getDate() + 6)
  return {
    weekStartISO: formatISODateYYYYMMDD(weekStart),
    weekEndISO: formatISODateYYYYMMDD(weekEnd),
    weekStartIST: weekStart,
  }
}

function formatHHmm(d) {
  const dt = d instanceof Date ? d : new Date(d)
  if (Number.isNaN(dt.getTime())) return ''
  const ist = new Date(dt.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
  const hh = String(ist.getHours()).padStart(2, '0')
  const mm = String(ist.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function computeMeetingDurationMinutes(programDocs) {
  if (!programDocs || programDocs.length < 2) return 0
  const first = programDocs[0]?.startTime?.toDate?.() || null
  const last = programDocs[programDocs.length - 1]?.startTime?.toDate?.() || null
  if (!first || !last) return 0
  return Math.max(0, Math.round((last.getTime() - first.getTime()) / 60000))
}

/**
 * Saturday 11:59 PM IST: archive the current Sun–Sat week's cell reports into `cell_report_history`.
 * Copies meeting-day reports for each cell group into a single weekly history doc.
 */
exports.archiveCurrentWeekCellReportsToHistory = onSchedule(
  { schedule: '59 23 * * 6', timeZone: 'Asia/Kolkata' },
  async () => {
    const db = admin.firestore()
    const { weekStartISO, weekEndISO, weekStartIST } = computeWeekRangeYYYYMMDD(new Date())

    const cellsSnap = await db
      .collection('cell_groups')
      .where('department', '==', 'Cell')
      .get()

    const cellDocs = cellsSnap.docs.map((d) => ({ id: d.id, ...d.data() }))

    // Archive docs keyed by `${weekStartISO}_${cellId}`
    const historyWritePromises = cellDocs.map(async (cellDoc) => {
      const cellId = cellDoc.id
      const cellName = cellDoc.cellName || ''
      const meetingDateISO = computeMeetingDateYYYYMMDD(cellDoc.meetingDay, weekStartIST)

      const reportSnap = await db
        .collection('cell_reports')
        .where('cellId', '==', cellId)
        .where('reportDate', '==', meetingDateISO)
        .limit(1)
        .get()

      // No report doc at all for this cell/week — the leader never submitted
      // one. Don't manufacture a 0/0 history entry that would look like a
      // real (empty) submission; just skip archiving this cell for the week.
      if (reportSnap.empty) return { archived: false, cellId }

      const reportData = reportSnap.docs[0].data()

      const programSnap = await db
        .collection('cell_program_log')
        .where('cellName', '==', cellName)
        .where('reportDate', '==', meetingDateISO)
        .orderBy('startTime', 'asc')
        .get()

      const programDocs = programSnap.docs.map((d) => ({ id: d.id, ...d.data() }))
      const meetingDurationMinutes = computeMeetingDurationMinutes(programDocs)
      const programList = programDocs.map((p) => ({
        programName: p.programName || '',
        startTime: p.startTime ? formatHHmm(p.startTime.toDate()) : '',
      }))

      const membersAttended = Number(reportData.membersAttended) || 0
      const visitors = Number(reportData.visitors) || 0
      const children = Number(reportData.children) || 0
      const totalAttendance = membersAttended + visitors + children

      const docId = `${weekStartISO}_${cellId}`
      await db.collection('cell_report_history').doc(docId).set({
        weekStartISO,
        weekEndISO,
        cellId,
        cellName,
        meetingDay: cellDoc.meetingDay || '',
        meetingDateISO,
        membersAttended,
        visitors,
        children,
        totalAttendance,
        meetingDurationMinutes,
        programList,
        // The leader's formal save — the app counts a week as submitted only with it.
        submittedAt: reportData.submittedAt || reportData.meetingFinalizedAt || null,
        archivedAt: admin.firestore.FieldValue.serverTimestamp(),
      })

      return { archived: true, cellId }
    })

    const historyResults = await Promise.all(historyWritePromises)
    const archivedCells = historyResults.filter((r) => r.archived).length
    return { weekStartISO, weekEndISO, archivedCells, skippedCells: cellDocs.length - archivedCells }
  }
)

// resetCurrentWeekCellReports was removed — it auto-created a blank cell_reports
// doc (createdBy: 'system') for every cell every Monday, which made unsubmitted
// reports look "submitted" everywhere that checks doc existence (Cell Reports
// history, the director's Missing Reports table, attendance charts). The client
// already creates a report doc lazily the moment a leader with edit rights opens
// their own entry page (see CellReport.jsx), so this was pure redundant
// auto-generation with no upside.

/**
 * Daily 2 AM IST: light-touch lifecycle for D-Light visitors flagged "Only Visit"
 * (one-time/rare guests, delight_visitors.onlyVisit) —
 *   - graduates one out of Only Visit entirely (clears onlyVisit/isArchived/
 *     flaggedForReview) once they've attended at least half of the last 8 recorded
 *     Sunday reports — frequent enough that they should be visible again to the
 *     cell-placement/PCS pipelines Only Visit excludes them from;
 *   - otherwise archives one 30+ days past their last-seen date with no return
 *     visit, so they drop out of active follow-up without anyone having to
 *     remember to do it;
 *   - if an already-archived one shows up again (without yet meeting the
 *     graduation bar), un-archives them and sets flaggedForReview instead of
 *     silently re-deciding their status — a person still has to look at them
 *     once they're back.
 * "Last seen"/attendance count cross-reference sunday_reports by name (nonCell +
 * every cell's sundayCellAttendance) — the same name-based join the D-Light
 * Visitor Entry table already uses for its week-count badge — since
 * delight_visitors.attendedDate is only ever the date the record was first
 * entered, not a running "last seen".
 */
exports.archiveStaleOnlyVisitVisitors = onSchedule(
  { schedule: '0 2 * * *', timeZone: 'Asia/Kolkata' },
  async () => {
    const db = admin.firestore()
    const now = toISTDate(new Date())

    const visitorsSnap = await db.collection('delight_visitors').where('onlyVisit', '==', true).get()
    if (visitorsSnap.empty) return { checked: 0, graduated: 0, archived: 0, reviewed: 0 }

    // Last 8 Sunday reports doubles as both the attendance-frequency window (50%
    // of 8 = 4+ Sundays graduates someone out of Only Visit) and enough runway to
    // catch a return visit before the nightly job would've archived them anyway
    // (30 days ≈ 4 Sundays).
    const reportsSnap = await db.collection('sunday_reports').orderBy('date', 'desc').limit(8).get()
    const totalReports = reportsSnap.size
    const lastSeenByName = new Map() // lowercased name -> most recent YYYY-MM-DD seen
    const attendanceCountByName = new Map() // lowercased name -> # of the fetched reports they appear in
    for (const reportDoc of reportsSnap.docs) {
      const data = reportDoc.data()
      const date = reportDoc.id
      const names = [
        ...(Array.isArray(data.nonCell) ? data.nonCell : []),
        ...Object.values(data.sundayCellAttendance || {}).flatMap((l) => (Array.isArray(l) ? l : [])),
      ]
      const seenThisReport = new Set()
      for (const raw of names) {
        const key = String(raw || '').trim().toLowerCase()
        if (!key || seenThisReport.has(key)) continue
        seenThisReport.add(key)
        const prev = lastSeenByName.get(key)
        if (!prev || date > prev) lastSeenByName.set(key, date)
        attendanceCountByName.set(key, (attendanceCountByName.get(key) || 0) + 1)
      }
    }

    const batch = db.batch()
    let graduated = 0
    let archived = 0
    let reviewed = 0

    for (const doc of visitorsSnap.docs) {
      const v = doc.data()
      const nameKey = String(v.name || '').trim().toLowerCase()
      if (!nameKey) continue
      const lastSeenDate = lastSeenByName.get(nameKey) || null
      const attendanceCount = attendanceCountByName.get(nameKey) || 0

      if (totalReports > 0 && attendanceCount / totalReports >= 0.5) {
        batch.update(doc.ref, {
          onlyVisit: false,
          isArchived: false,
          archivedAt: admin.firestore.FieldValue.delete(),
          flaggedForReview: false,
        })
        graduated++
        continue
      }

      if (v.isArchived) {
        const archivedAtDate = v.archivedAt?.toDate ? formatISODateYYYYMMDD(v.archivedAt.toDate()) : null
        if (lastSeenDate && (!archivedAtDate || lastSeenDate > archivedAtDate)) {
          batch.update(doc.ref, {
            isArchived: false,
            archivedAt: admin.firestore.FieldValue.delete(),
            flaggedForReview: true,
            flaggedAt: admin.firestore.FieldValue.serverTimestamp(),
          })
          reviewed++
        }
        continue
      }

      const baselineDate = lastSeenDate && lastSeenDate > String(v.attendedDate || '') ? lastSeenDate : String(v.attendedDate || '')
      if (!baselineDate) continue
      const daysSince = (now.getTime() - new Date(baselineDate).getTime()) / (24 * 60 * 60 * 1000)
      if (daysSince >= 30) {
        batch.update(doc.ref, {
          isArchived: true,
          archivedAt: admin.firestore.FieldValue.serverTimestamp(),
        })
        archived++
      }
    }

    if (graduated > 0 || archived > 0 || reviewed > 0) await batch.commit()
    return { checked: visitorsSnap.size, graduated, archived, reviewed }
  }
)



// ─── Legal name → PCS ─────────────────────────────────────────────────────────
// The public application pages (baptism / membership) run signed-out, so they
// can't write PCS themselves. When an application moves pending → submitted with
// a confirmed legal name, copy it onto the linked caring_pcs entry as `legalName`
// (the day-to-day `name` / `displayName` are left alone).
const { onDocumentUpdated } = require('firebase-functions/v2/firestore')

async function syncLegalNameToPcs(event, source) {
  const before = event.data?.before?.data() || {}
  const after = event.data?.after?.data() || {}
  // Membership: water-baptism answers (incl. a self-declaration) → the pipeline,
  // both on first submission and when a requested declaration comes back.
  if (source === 'Membership application' && after.status === 'submitted'
      && (before.status === 'pending' || before.status === 'declaration_requested') && after.pcsEntryId) {
    const wb = (after.declarationResponse && after.declarationResponse.selfDeclarationSigned)
      ? after.declarationResponse : (after.applicant || {}).waterBaptism
    if (wb) {
      const pcsRef = admin.firestore().collection('caring_pcs').doc(after.pcsEntryId)
      if ((await pcsRef.get()).exists) {
        await pcsRef.set({ membershipPipeline: { waterBaptism: {
          isBaptized: wb.isBaptized !== false,
          hasCertificate: !!wb.hasCertificate,
          selfDeclarationSigned: !!wb.selfDeclarationSigned,
          signedAt: wb.signedAt || '',
          ...(wb.declarationText ? { declarationText: wb.declarationText } : {}),
        } } }, { merge: true })
      }
    }
  }
  if (before.status !== 'pending' || after.status !== 'submitted') return
  const a = after.applicant || {}
  const legalName = String(a.legalFullName || '').trim()
  if (!legalName || a.legalNameConfirmed !== true || !after.pcsEntryId) return
  const ref = admin.firestore().collection('caring_pcs').doc(after.pcsEntryId)
  const snap = await ref.get()
  if (!snap.exists) return
  await ref.update({
    legalName,
    legalNameParts: { firstName: a.firstName || '', middleName: a.middleName || '', lastName: a.lastName || '' },
    legalNameSource: source,
    legalNameVerifiedAt: admin.firestore.FieldValue.serverTimestamp(),
  })
}

exports.syncBaptismLegalName = onDocumentUpdated('baptism_applications/{token}', (event) => syncLegalNameToPcs(event, 'Baptism application'))
exports.syncMembershipLegalName = onDocumentUpdated('membership_applications/{token}', (event) => syncLegalNameToPcs(event, 'Membership application'))

// ─── Baptism self-declaration → membership pipeline ───────────────────────────
// A candidate without a baptism certificate signs a self-declaration on the
// signed-out /baptism-declaration page. When it moves pending → signed, record it
// on their PCS entry for Stage 4 Verification (item 3). set+merge so it works even
// before the pipeline object exists.
exports.syncBaptismSelfDeclaration = onDocumentUpdated('baptism_self_declarations/{token}', async (event) => {
  const before = event.data?.before?.data() || {}
  const after = event.data?.after?.data() || {}
  if (before.status !== 'pending' || after.status !== 'signed' || after.agreed !== true || !after.pcsEntryId) return
  const ref = admin.firestore().collection('caring_pcs').doc(after.pcsEntryId)
  const snap = await ref.get()
  if (!snap.exists) return
  await ref.set({
    membershipPipeline: {
      baptismSelfDeclaration: {
        isDeclared: true,
        declaredAt: after.declaredAt || new Date().toISOString(),
        declarationText: after.declarationText || '',
        signedName: after.signedName || '',
        declarationId: event.params.token,
      },
    },
  }, { merge: true })
})

// ── RFF external app bridge ─────────────────────────────────────────────────
// RFF's real data lives in the standalone RFF app's own Firebase project. ROL
// Admin only *reads* it, and nothing in the RFF project has to change — no
// ownership, users or security rules. The RFF project's service-account key is
// stored here as a secret; this function reads RFF's Firestore server-side with
// it (admin access, so the RFF app's own rules are untouched) and returns the
// student list to signed-in ROL Admin users who have RFF access.
//   firebase functions:secrets:set RFF_SERVICE_ACCOUNT < rff-service-account.json
const { defineSecret } = require('firebase-functions/params')
const RFF_SERVICE_ACCOUNT = defineSecret('RFF_SERVICE_ACCOUNT')

// The RFF app's Firestore (checked against the live data, Oct 2026):
//   students  numeric `id`, name, className, age, course, city, feeOffered,
//             fatherName / motherName / parentId (→ parents)
//   fees      one row per payment/installment: numeric `studentId` (= students.id),
//             amount, status PAID | PARTIAL | PENDING, paidOn. PAID and PARTIAL
//             rows are money received; PENDING rows (no paidOn) are not.
//   expenses  title, category, amount, date — the RFF app has no such
//             collection yet; read anyway so it shows up once it exists.
// There is no `payments` collection — `fees` is the payment ledger.
const RFF_EXT_STUDENTS = 'students'
const RFF_EXT_FEES = 'fees'
const RFF_EXT_PARENTS = 'parents'
const RFF_EXT_EXPENSES = 'expenses'
const RFF_FEE_RECEIVED = new Set(['PAID', 'PARTIAL'])
// Server-only cache in ROL's Firestore (admin SDK; no client rule needed).
// Bump the doc id when the cached shape changes.
const RFF_CACHE_DOC = 'rff_cache/v2'
const RFF_CACHE_TTL_MS = 10 * 60_000
const RFF_FORCE_MIN_MS = 60_000

function rffNorm(v) {
  return String(v || '').trim().toLowerCase().replace(/-/g, ' ')
}

// Server port of src/utils/access.js hasAccess(user, 'RFF') — keep in step.
function userHasRFFAccess(profile, tokenGlobalRole) {
  if (tokenGlobalRole === 'FOUNDER' || profile?.globalRole === 'FOUNDER') return true
  if (String(profile?.role || '').toLowerCase() === 'founder') return true
  const positions = Array.isArray(profile?.positions) ? profile.positions : []
  const p = positions.find((x) => x && rffNorm(x.department) === 'rff')
  if (p) {
    const role = String(p.role || '').trim().toUpperCase()
    if (role === 'DIRECTOR' || role === 'COORDINATOR' || role === 'LEADER') return true
    const pos = String(p.position || '').split(' - ')[0].trim().toLowerCase()
    if (pos === 'director' || pos === 'coordinator' || pos === 'cell leader') return true
    if (pos) return false
  }
  const depts = (Array.isArray(profile?.departments) ? profile.departments : []).map(rffNorm)
  if (rffNorm(profile?.department) === 'rff' || depts.includes('rff')) {
    const r = String(profile?.role || '').trim().toLowerCase()
    return r === 'director' || r === 'coordinator'
  }
  return false
}

// The secret may have been stored as raw JSON, as JSON wrapped in quotes (a
// JSON-encoded string), or base64-encoded JSON. Errors here name the problem
// without echoing any part of the key.
function parseRFFServiceAccount(raw) {
  let value = String(raw || '').trim().replace(/^﻿/, '')
  if (!value) throw new Error('RFF_SERVICE_ACCOUNT is empty or not set')
  for (let i = 0; i < 3 && typeof value === 'string'; i++) {
    try {
      value = JSON.parse(value)
    } catch {
      const decoded = Buffer.from(value, 'base64').toString('utf8').trim()
      if (!decoded.startsWith('{') && !decoded.startsWith('"')) {
        throw new Error('Invalid JSON: RFF_SERVICE_ACCOUNT is neither JSON nor base64-encoded JSON')
      }
      value = decoded
    }
  }
  if (!value || typeof value !== 'object') throw new Error('Invalid JSON: RFF_SERVICE_ACCOUNT is not a JSON object')
  if (!value.private_key) throw new Error('Missing private_key in RFF_SERVICE_ACCOUNT')
  if (!value.client_email) throw new Error('Missing client_email in RFF_SERVICE_ACCOUNT')
  if (!value.project_id) throw new Error('Missing project_id in RFF_SERVICE_ACCOUNT')
  // Keys pasted through some shells keep literal "\n" instead of newlines.
  value.private_key = String(value.private_key).replace(/\\n/g, '\n')
  return value
}

function getRFFAdminApp() {
  const existing = admin.apps.find((a) => a && a.name === 'rff')
  if (existing) return existing
  const serviceAccount = parseRFFServiceAccount(RFF_SERVICE_ACCOUNT.value() || process.env.RFF_SERVICE_ACCOUNT)
  return admin.initializeApp({ credential: admin.credential.cert(serviceAccount) }, 'rff')
}

// The RFF app may store a field as a string or a number — normalise to display
// text. A map (e.g. parent {name, phone}) is joined; a Timestamp becomes a date.
function rffText(v) {
  if (v == null) return ''
  if (typeof v === 'object') {
    if (typeof v.toDate === 'function') return v.toDate().toISOString().slice(0, 10)
    return Object.values(v).filter((x) => x != null && x !== '' && typeof x !== 'object').join(' · ')
  }
  return String(v).trim()
}

function rffNum(v) {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function rffMapStudent(d, parentNames, paidByStudent) {
  const x = d.data()
  const totalFeeOffered = rffNum(x.feeOffered)
  // Students join to fees by their numeric `id` field, not the doc id.
  const totalFeePaid = paidByStudent.get(String(x.id ?? d.id)) || 0
  return {
    id: d.id,
    name: rffText(x.name),
    class: rffText(x.className ?? x.class),
    age: rffText(x.age),
    course: rffText(x.course),
    city: rffText(x.city),
    parent: rffText(x.fatherName) || rffText(x.motherName) || parentNames.get(String(x.parentId)) || rffText(x.parent),
    // No fee offered on record → pending is unknown, not negative.
    totalFeeOffered,
    totalFeePaid,
    feePending: totalFeeOffered == null ? null : totalFeeOffered - totalFeePaid,
  }
}

function rffMapExpense(d) {
  const x = d.data()
  return {
    id: d.id,
    title: rffText(x.title),
    category: rffText(x.category),
    amount: rffNum(x.amount) || 0,
    date: rffText(x.date),
  }
}

async function readRFFData() {
  const db = getRFFAdminApp().firestore()
  const [students, fees, parents, expenses] = await Promise.all(
    [RFF_EXT_STUDENTS, RFF_EXT_FEES, RFF_EXT_PARENTS, RFF_EXT_EXPENSES].map((c) => db.collection(c).get()),
  )
  const parentNames = new Map(parents.docs.map((d) => [String(d.data().id ?? d.id), rffText(d.data().name)]))
  const paidByStudent = new Map()
  let totalCollected = 0
  for (const d of fees.docs) {
    const f = d.data()
    if (!RFF_FEE_RECEIVED.has(String(f.status || '').toUpperCase())) continue
    const amt = rffNum(f.amount) || 0
    totalCollected += amt
    const key = String(f.studentId)
    paidByStudent.set(key, (paidByStudent.get(key) || 0) + amt)
  }
  const studentsList = students.docs
    .map((d) => rffMapStudent(d, parentNames, paidByStudent))
    .sort((a, b) => a.name.localeCompare(b.name))
  const expensesList = expenses.docs.map(rffMapExpense).sort((a, b) => b.date.localeCompare(a.date))
  return {
    totalStudents: studentsList.length,
    studentsList,
    expensesList,
    totals: {
      totalFeeOffered: studentsList.reduce((n, x) => n + (x.totalFeeOffered || 0), 0),
      totalCollected,
      // An overpaid student doesn't offset other students' balances.
      totalPending: studentsList.reduce((n, x) => n + Math.max(0, x.feePending || 0), 0),
      totalExpenses: expensesList.reduce((n, x) => n + x.amount, 0),
    },
    fetchedAt: new Date().toISOString(),
  }
}

exports.getRFFData = onCall({ secrets: [RFF_SERVICE_ACCOUNT] }, async (request) => {
  const uid = request.auth?.uid
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in to ROL Admin first.')
  const snap = await admin.firestore().doc(`users/${uid}`).get()
  if (!userHasRFFAccess(snap.data() || {}, request.auth.token?.globalRole)) {
    throw new HttpsError('permission-denied', 'Your ROL Admin account does not have RFF access.')
  }
  // Every read of the RFF app costs one read per document against the RFF
  // project's quota (Spark plan: 50k/day, shared with the RFF app itself), so
  // the data is cached in ROL's own Firestore and re-read from RFF at most every
  // RFF_CACHE_TTL_MS — however many people have the page open. A manual
  // refresh (force) may re-read sooner, but not more than once a minute.
  const cacheRef = admin.firestore().doc(RFF_CACHE_DOC)
  const cacheSnap = await cacheRef.get()
  const cache = cacheSnap.exists ? cacheSnap.data() : null
  const ageMs = cache?.fetchedAt ? Date.now() - Date.parse(cache.fetchedAt) : Infinity
  const ttl = request.data?.force ? RFF_FORCE_MIN_MS : RFF_CACHE_TTL_MS
  if (cache && ageMs < ttl) return { success: true, ...cache }

  // Connection/key/read failures come back as { success: false, error } rather
  // than an opaque INTERNAL error, so the page can show the real reason.
  let fresh
  try {
    fresh = await readRFFData()
  } catch (err) {
    const code = String(err?.code)
    const reason = code === '7' || /permission/i.test(err?.message || '')
      ? `Permission denied reading the RFF app's Firestore: ${err.message}`
      : code === '8' || /quota|RESOURCE_EXHAUSTED/i.test(err?.message || '')
        ? 'The RFF app has used up its daily Firestore read quota. It resets around 12:30 PM IST.'
        : (err?.message || String(err))
    console.error('getRFFData failed:', reason, err?.message)
    // Last good copy beats an empty page.
    if (cache) return { success: true, stale: true, warning: reason, ...cache }
    return { success: false, error: reason }
  }
  try {
    await cacheRef.set(fresh)
  } catch (err) {
    console.error('getRFFData cache write failed:', err?.message)
  }
  return { success: true, ...fresh }
})

// ─── Rename everywhere (user's rule, Nov 2026) ────────────────────────────────
// A name edited in D-Light Visitors (delight_visitors), PCS (caring_pcs) or the
// People Directory (people) must apply at once to every copy of that person's
// name, whoever made the edit — clients can't write all of these (e.g. only Caring
// may write caring_events), so the server does it. Matched by id (visitorId /
// pcsEntryId / personId), never by name, so a namesake is never touched.
// Copies updated: the other source records + pcs_lookup, cell rosters, department
// and worship team rosters, Caring event participants (incl. marriage partner and
// dedication parents), the PCS-filled name on applications (a legal name the
// applicant typed on the form is left as they signed it), and request ribbons
// (workspace_notifications.candidateName). Past cell / Sunday attendance is name-
// matched and is carried over by the client (cascadeNameChangeToAttendance).
// Each write only happens when the stored name differs, so the triggers below
// settle after one round instead of looping.
const RENAME_APPLICATION_COLLECTIONS = ['baptism_applications', 'membership_applications', 'dedication_applications', 'marriage_applications']
const normName = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ')

async function renamePersonEverywhere({ visitorId = '', pcsEntryId = '', personId = '', oldName = '', newName }) {
  const db = admin.firestore()
  const toName = String(newName || '').trim()
  if (!toName) return
  const toKey = normName(toName)
  const oldKey = normName(oldName)
  const differs = (v) => normName(v) !== toKey
  const writes = []
  const setName = (ref) => writes.push(ref.update({ name: toName }))
  const byField = (col, field, value) => (value ? db.collection(col).where(field, '==', value).get().then((s) => s.docs) : Promise.resolve([]))
  const uniq = (docs) => [...new Map(docs.map((d) => [d.ref.path, d])).values()]

  // Linked ids: every PCS entry / People record / visitor record of this person.
  const pcsDocs = uniq([
    ...(pcsEntryId ? [await db.collection('caring_pcs').doc(pcsEntryId).get()].filter((d) => d.exists) : []),
    ...await byField('caring_pcs', 'visitorId', visitorId),
    ...await byField('caring_pcs', 'personId', personId),
  ])
  const pcsIds = new Set(pcsDocs.map((d) => d.id))
  const vids = new Set([visitorId, ...pcsDocs.map((d) => d.data().visitorId)].filter(Boolean))
  const pids = new Set([personId, ...pcsDocs.map((d) => d.data().personId)].filter(Boolean))

  // 1) Source records + pcs_lookup.
  for (const d of pcsDocs) {
    if (differs(d.data().name)) {
      setName(d.ref)
      writes.push(db.collection('pcs_lookup').doc(d.id).set({ name: toName }, { merge: true }))
    }
  }
  for (const vid of vids) {
    const v = await db.collection('delight_visitors').doc(vid).get()
    if (v.exists && differs(v.data().name)) setName(v.ref)
  }
  const peopleDocs = uniq([
    ...(await Promise.all([...pids].map((id) => db.collection('people').doc(id).get()))).filter((d) => d.exists),
    ...(await Promise.all([...vids].map((vid) => byField('people', 'visitorId', vid)))).flat(),
  ])
  for (const d of peopleDocs) if (!d.data().mergedInto && differs(d.data().name)) setName(d.ref)

  // 2) Cell rosters + department / worship team rosters (linked by visitorId).
  for (const vid of vids) {
    const [members, dept, worship] = await Promise.all([
      db.collectionGroup('members').where('visitorId', '==', vid).get(),
      byField('department_team_members', 'visitorId', vid),
      byField('worship_team_members', 'visitorId', vid),
    ])
    ;[...members.docs, ...dept, ...worship].forEach((d) => { if (differs(d.data().name)) setName(d.ref) })
  }

  // 3) Caring events — participant, marriage partner, dedication parents.
  const isThem = (ref) => !!ref && ((ref.pcsEntryId && pcsIds.has(ref.pcsEntryId))
    || (ref.visitorId && vids.has(ref.visitorId)) || (ref.personId && pids.has(ref.personId)))
  const fix = (ref) => (isThem(ref) && differs(ref.name) ? { ...ref, name: toName } : ref)
  const events = await db.collection('caring_events').get()
  for (const ev of events.docs) {
    const parts = ev.data().participants
    if (!Array.isArray(parts)) continue
    let changed = false
    const next = parts.map((p) => {
      let row = fix(p)
      if (row.spouse) { const s = fix(row.spouse); if (s !== row.spouse) row = { ...row, spouse: s } }
      if (Array.isArray(row.parents)) {
        const parents = row.parents.map(fix)
        if (parents.some((x, i) => x !== row.parents[i])) row = { ...row, parents }
      }
      if (row !== p) changed = true
      return row
    })
    if (changed) writes.push(ev.ref.update({ participants: next }))
  }

  // 4) Applications: the PCS-filled name (prefill) — whole-name fields that held the
  //    old name, and first/last name parts that together spelled it. What the
  //    applicant typed themselves (applicant.*) is their signed legal name — kept.
  const appIds = []
  if (oldKey) {
    const [first, ...rest] = toName.split(/\s+/)
    for (const col of RENAME_APPLICATION_COLLECTIONS) {
      const apps = uniq((await Promise.all([...pcsIds].map((id) => byField(col, 'pcsEntryId', id)))).flat())
      for (const a of apps) {
        appIds.push(a.id)
        const pre = a.data().prefill || {}
        const patch = {}
        Object.entries(pre).forEach(([k, v]) => { if (typeof v === 'string' && normName(v) === oldKey) patch[`prefill.${k}`] = toName })
        const parts = normName([pre.firstName, pre.middleName, pre.lastName].filter(Boolean).join(' '))
        if (parts && parts === oldKey) {
          patch['prefill.firstName'] = first
          patch['prefill.lastName'] = rest.join(' ')
          if (pre.middleName) patch['prefill.middleName'] = ''
        }
        if (Object.keys(patch).length) writes.push(a.ref.update(patch))
      }
    }
  }

  // 5) Request ribbons (Cell Leader / Deacon / Baptism sign-off) naming them.
  if (oldKey) {
    const notifs = uniq([
      ...(await Promise.all([...pcsIds].map((id) => byField('workspace_notifications', 'candidatePcsId', id)))).flat(),
      ...(await Promise.all(appIds.map((id) => byField('workspace_notifications', 'applicationId', id)))).flat(),
    ])
    notifs.forEach((n) => { if (normName(n.data().candidateName) === oldKey) writes.push(n.ref.update({ candidateName: toName })) })
  }

  await Promise.all(writes)
  if (writes.length) console.log(`renamePersonEverywhere: "${oldName}" -> "${toName}": ${writes.length} update(s)`)
}

/**
 * One trigger per source collection. Uses the record's CURRENT name (re-read), not
 * the event's — if a second rename landed before this ran, its own trigger carries
 * the newest name and this one stands down, so an older name never wins.
 */
function renameTrigger(collection, idsOf) {
  return onDocumentUpdated(`${collection}/{id}`, async (event) => {
    const before = event.data?.before?.data() || {}
    const after = event.data?.after?.data() || {}
    if (!String(after.name || '').trim() || normName(before.name) === normName(after.name)) return
    if (after.mergedInto) return
    const current = await event.data.after.ref.get()
    if (!current.exists || normName(current.data().name) !== normName(after.name)) return
    await renamePersonEverywhere({ ...idsOf(event.params.id, after), oldName: before.name, newName: after.name })
  })
}

exports.renameFromPcs = renameTrigger('caring_pcs', (id, d) => ({ pcsEntryId: id, visitorId: d.visitorId || '', personId: d.personId || '' }))
exports.renameFromVisitor = renameTrigger('delight_visitors', (id, d) => ({ visitorId: id, personId: d.personId || '' }))
exports.renameFromPeople = renameTrigger('people', (id, d) => ({ personId: id, visitorId: d.visitorId || '' }))

// ─── Link a pre-provisioned profile on first sign-in (Dec 2026) ───────────────
// A login whose users/{uid} doc is missing — but whose email matches a users doc
// stored under another id (profile set up by email before this login existed, or a
// login that was deleted and recreated) — would hit "Your account is not yet set
// up". The client (AuthContext) calls this when users/{uid} is missing; the server
// copies that profile to users/{uid} and marks the old doc migrated. Done here with
// the Admin SDK rather than by opening firestore.rules, so no client can ever
// write its own role. Founder / full-access profiles are never auto-linked.
const normEmail = (e) => String(e || '').trim().toLowerCase()

// users docs (stored under some other id) that belong to this login: first by an
// explicit uid / linkedUid pointer, then by normalised email. The email fallback scans
// the collection when the exact-match queries miss, so a profile typed in as
// " Name@Gmail.com" still matches name@gmail.com.
async function findProfileCandidates(db, uid, email) {
  const live = (docs) => [...new Map(docs.map((d) => [d.id, d])).values()]
    .filter((d) => d.id !== uid && !d.data().migratedTo)
  const pointer = await Promise.all([
    db.collection('users').where('uid', '==', uid).get(),
    db.collection('users').where('linkedUid', '==', uid).get(),
  ])
  const byPointer = live(pointer.flatMap((s) => s.docs))
  if (byPointer.length) return { via: 'uid', candidates: byPointer }
  if (!email) return { via: 'email', candidates: [] }
  const exact = await db.collection('users').where('email', '==', email).get()
  let byEmail = live(exact.docs)
  if (!byEmail.length) {
    const all = await db.collection('users').select('email', 'migratedTo').get()
    const ids = all.docs.filter((d) => normEmail(d.data().email) === email).map((d) => d.id)
    const full = await Promise.all(ids.map((id) => db.collection('users').doc(id).get()))
    byEmail = live(full.filter((d) => d.exists))
  }
  // A retired duplicate (status 'inactive', left by an old merge or a re-created
  // profile) must not make a single working profile "ambiguous".
  if (byEmail.length > 1) {
    const active = byEmail.filter((d) => d.data().status !== 'inactive')
    if (active.length) byEmail = active
  }
  return { via: 'email', candidates: byEmail }
}

// Docs in `col` whose email field normalises to `email`: exact query first, a
// projected scan only when that misses (emails typed with capitals or spaces).
async function docsByEmail(db, col, email, fields) {
  const exact = await db.collection(col).where('email', '==', email).get()
  if (!exact.empty) return exact.docs
  const all = await db.collection(col).select('email', ...fields).get()
  return all.docs.filter((d) => normEmail(d.data().email) === email)
}

// A cell leader appointed in Cell → Cell Groups (cell_groups.leaderPersonId = their
// People id, or visitor id) whose person record carries this email, but who was never
// given a users profile. Returns { cells, name, personId }: active cells they lead.
async function findCellLeaderAppointment(db, email) {
  const [people, visitors, pcs] = await Promise.all([
    docsByEmail(db, 'people', email, ['name', 'visitorId']),
    docsByEmail(db, 'delight_visitors', email, ['name']),
    docsByEmail(db, 'caring_pcs', email, ['name', 'visitorId', 'personId', 'status']),
  ])
  const ids = new Set()
  let name = ''
  let personId = ''
  people.forEach((d) => { ids.add(d.id); if (d.data().visitorId) ids.add(d.data().visitorId); name = name || d.data().name || ''; personId = personId || d.id })
  visitors.forEach((d) => { ids.add(d.id); name = name || d.data().name || '' })
  pcs.filter((d) => d.data().status !== 'inactive').forEach((d) => {
    const x = d.data()
    if (x.visitorId) ids.add(x.visitorId)
    if (x.personId) { ids.add(x.personId); personId = personId || x.personId }
    name = name || x.name || ''
  })
  const list = [...ids].filter(Boolean)
  if (!list.length) return { cells: [], name, personId }
  const snaps = []
  for (let i = 0; i < list.length; i += 30) {
    snaps.push(db.collection('cell_groups').where('leaderPersonId', 'in', list.slice(i, i + 30)).get())
  }
  const cells = (await Promise.all(snaps)).flatMap((s) => s.docs)
    .filter((d) => d.data().status !== 'inactive')
    .map((d) => ({ id: d.id, cellName: d.data().cellName || '', leader: d.data().leader || '' }))
  return { cells: [...new Map(cells.map((c) => [c.id, c])).values()], name, personId }
}

// Gives a login with no profile the Cell Leader profile its cell appointment implies —
// the same shape adminCreateUser writes for a Cell Leader position.
async function provisionCellLeader(db, { uid, email, displayName, appointment }) {
  const cell = appointment.cells[0]
  const name = cell.leader || appointment.name || displayName || ''
  const now = admin.firestore.FieldValue.serverTimestamp()
  const batch = db.batch()
  batch.set(db.collection('users').doc(uid), {
    uid,
    linkedUid: uid,
    name,
    displayName: displayName || name,
    email,
    phone: '',
    membershipNumber: '',
    personId: appointment.personId || '',
    role: 'Coordinator',
    globalRole: null,
    department: 'Cell',
    departments: ['Cell'],
    positions: [{ department: 'Cell', position: 'Cell Leader' }],
    cellGroup: cell.cellName,
    cellId: cell.id,
    status: 'active',
    createdAt: now,
    createdBy: 'auto:cell-leader-appointment',
    linkedAt: now,
  })
  batch.set(db.collection('user_link_log').doc(), { uid, email, from: `cell_groups/${cell.id}`, at: now, by: 'self' })
  batch.delete(db.collection('pending_logins').doc(uid))
  await batch.commit()
}

// Copies profile doc `old` to users/{uid}, retires the old doc, clears the pending entry.
async function linkProfileDoc(db, { uid, email, displayName, old, by }) {
  const now = admin.firestore.FieldValue.serverTimestamp()
  const { migratedTo, migratedAt, ...profile } = old.data() // eslint-disable-line no-unused-vars
  const batch = db.batch()
  batch.set(db.collection('users').doc(uid), {
    ...profile,
    uid,
    linkedUid: uid,
    email: email || normEmail(profile.email),
    displayName: displayName || profile.displayName || profile.name || '',
    name: profile.name || displayName || '',
    status: profile.status === 'inactive' ? 'inactive' : (profile.status || 'active'),
    linkedAt: now,
    linkedFrom: old.id,
  })
  batch.update(old.ref, { migratedTo: uid, migratedAt: now, status: 'inactive' })
  batch.set(db.collection('user_link_log').doc(), { uid, email, from: old.id, at: now, by: by || 'self' })
  batch.delete(db.collection('pending_logins').doc(uid))
  await batch.commit()
  if (profile.globalRole === 'FOUNDER') await admin.auth().setCustomUserClaims(uid, { globalRole: 'FOUNDER' })
}

exports.linkProfileByEmail = onCall(async (request) => {
  const uid = request.auth?.uid
  const email = normEmail(request.auth?.token?.email)
  const displayName = request.auth?.token?.name || ''
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in first')
  const db = admin.firestore()
  const ref = db.collection('users').doc(uid)
  if ((await ref.get()).exists) return { status: 'exists' }

  // Anything short of a link lands in pending_logins, so User Management can show
  // the Founder who is waiting and offer a one-click link / role assignment.
  const pending = async (status, candidates = [], extra = {}) => {
    await db.collection('pending_logins').doc(uid).set({
      uid,
      email,
      displayName: displayName || extra.personName || '',
      status,
      candidateIds: candidates.map((d) => d.id),
      cellMatches: extra.cellMatches || [],
      lastSeenAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true })
    return { status, ...(candidates.length > 1 ? { count: candidates.length } : {}) }
  }

  const { via, candidates } = await findProfileCandidates(db, uid, email)
  if (!email && via === 'email') return pending('no-email')
  if (!candidates.length) {
    // No profile at all: an appointed cell leader still gets in, as Cell Leader of
    // the one cell they lead. Two or more cells → the Founder picks.
    const appointment = await findCellLeaderAppointment(db, email)
    if (appointment.cells.length === 1) {
      await provisionCellLeader(db, { uid, email, displayName, appointment })
      console.log(`linkProfileByEmail: ${email} -> users/${uid} as Cell Leader of cell_groups/${appointment.cells[0].id}`)
      return { status: 'linked', from: `cell_groups/${appointment.cells[0].id}` }
    }
    if (appointment.cells.length > 1) {
      return pending('several-cells', [], { cellMatches: appointment.cells, personName: appointment.name })
    }
    return pending('not-found', [], { personName: appointment.name })
  }
  if (candidates.length > 1) return pending('ambiguous', candidates)

  const old = candidates[0]
  const data = old.data()
  // Never take over a profile that still belongs to another working login.
  try {
    const other = await admin.auth().getUser(old.id)
    if (other && other.uid !== uid) return pending('owned-by-other-login', candidates)
  } catch (e) {
    if (e?.code !== 'auth/user-not-found') throw e
  }
  const fullAccess = data.globalRole === 'FOUNDER' || ['Founder', 'Super Admin', 'Admin'].includes(data.role)
  if (fullAccess) return pending('needs-admin', candidates)

  await linkProfileDoc(db, { uid, email, displayName, old })
  console.log(`linkProfileByEmail: ${email} users/${old.id} -> users/${uid} (via ${via})`)
  return { status: 'linked', from: old.id }
})

// Founder-only: settle a pending sign-in from User Management.
//   { uid, profileId } — link that existing profile doc to this login (any status;
//                        the Founder has chosen it, so full-access is allowed here).
//   { uid, dismiss: true } — drop it from the pending list.
// Creating a brand-new profile for the login goes through adminCreateUser({ linkUid }).
exports.adminResolvePendingLogin = onCall(async (request) => {
  const callerUid = request.auth?.uid
  if (!callerUid) throw new HttpsError('unauthenticated', 'Must be signed in')
  const db = admin.firestore()
  const caller = (await db.collection('users').doc(callerUid).get()).data() || {}
  if (caller.globalRole !== 'FOUNDER' && caller.role !== 'Founder' && request.auth?.token?.globalRole !== 'FOUNDER') {
    throw new HttpsError('permission-denied', 'Only Founder can link accounts')
  }
  const uid = String(request.data?.uid || '').trim()
  if (!uid) throw new HttpsError('invalid-argument', 'uid is required')
  if (request.data?.dismiss) {
    await db.collection('pending_logins').doc(uid).delete()
    return { status: 'dismissed' }
  }
  const profileId = String(request.data?.profileId || '').trim()
  if (!profileId || profileId === uid) throw new HttpsError('invalid-argument', 'profileId is required')
  if ((await db.collection('users').doc(uid).get()).exists) {
    await db.collection('pending_logins').doc(uid).delete()
    throw new HttpsError('already-exists', 'This login already has a profile')
  }
  const old = await db.collection('users').doc(profileId).get()
  if (!old.exists || old.data().migratedTo) throw new HttpsError('not-found', 'That profile no longer exists')
  try {
    const other = await admin.auth().getUser(profileId)
    if (other) throw new HttpsError('failed-precondition', 'That profile belongs to another working login')
  } catch (e) {
    if (e instanceof HttpsError) throw e
    if (e?.code !== 'auth/user-not-found') throw e
  }
  let authUser
  try { authUser = await admin.auth().getUser(uid) } catch { throw new HttpsError('not-found', 'Login not found') }
  await linkProfileDoc(db, {
    uid,
    email: normEmail(authUser.email),
    displayName: authUser.displayName || '',
    old,
    by: callerUid,
  })
  console.log(`adminResolvePendingLogin: users/${profileId} -> users/${uid} by ${callerUid}`)
  return { status: 'linked', from: profileId }
})

// PCS → Relocated / bring back (functions/relocation.js).
//   { action: 'relocate', entryId, lastDate, tillDate, destination, standing }
//   { action: 'restore', entryId }
//   { action: 'applyPending' } — people marked Relocated before this existed.
exports.pcsRelocation = onCall({ timeoutSeconds: 300, memory: '512MiB' }, async (request) => {
  const callerUid = request.auth?.uid
  if (!callerUid) throw new HttpsError('unauthenticated', 'Must be signed in')
  const db = admin.firestore()
  const caller = (await db.collection('users').doc(callerUid).get()).data() || {}
  if (!canRelocate(caller, request.auth?.token?.globalRole)) {
    throw new HttpsError('permission-denied', 'Only the Caring Director or the Founder can do this')
  }
  const { action, ...data } = request.data || {}
  const entryId = String(data.entryId || '').trim()
  if (action !== 'applyPending' && (!entryId || entryId.includes('/'))) throw new HttpsError('invalid-argument', 'entryId is required')
  const by = caller.displayName || caller.name || caller.email || callerUid
  const isFounderUid = (uid) => admin.auth().getUser(uid)
    .then((u) => u.customClaims?.globalRole === 'FOUNDER')
    .catch((e) => { if (e?.code === 'auth/user-not-found') return false; throw e })
  const opts = { by, callerUid, isFounderUid }

  let result
  try {
    if (action === 'relocate') result = await relocatePerson(db, { ...opts, entryId, details: data })
    else if (action === 'restore') result = await restorePerson(db, { entryId, by })
    else if (action === 'applyPending') result = await applyPendingRelocations(db, opts)
    else throw new HttpsError('invalid-argument', 'Unknown action')
  } catch (err) {
    if (err instanceof RelocationError) throw new HttpsError('failed-precondition', err.message)
    throw err
  }
  await db.collection('audit_logs').add({
    action: `PCS_RELOCATION_${String(action).toUpperCase()}`,
    performedBy: callerUid,
    performedByName: by,
    targetId: entryId || null,
    targetType: 'PCS',
    department: 'Caring',
    details: action === 'applyPending'
      ? { done: result.done.map((d) => d.id), failed: result.failed.map((d) => d.id) }
      : { closed: result.closed || [], restored: result.restored || [], skipped: result.skipped || [] },
    timestamp: admin.firestore.FieldValue.serverTimestamp(),
  }).catch((err) => console.warn('Audit log failed (PCS_RELOCATION):', err))
  return result
})
