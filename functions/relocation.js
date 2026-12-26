/**
 * PCS "Relocated / Moved Out" (Dec 2026).
 *
 * Relocating makes the person former everywhere in ONE transaction: PCS entry, cell
 * roster, cell leadership, department + Worship teams, Deacon Office, Director Board,
 * Sunday Leader pool and app roles. What each record held before is kept in
 * pcs_relocations/{pcsEntryId} (server-only: no firestore.rules match, so clients can't
 * read it), and bringing the person back restores from it. A record someone else has
 * changed in the meantime is left alone and reported instead of being overwritten.
 *
 * Runs on the server because Caring's own login may not write cells, user roles or the
 * Director Board. `isFounderUid` is injected so this file needs only a Firestore handle.
 */
const { FieldValue } = require('firebase-admin/firestore')

const SNAPSHOTS = 'pcs_relocations'
const REASON = 'relocated'
const DEFAULT_STANDING = 'In Good Standing / Very Good'
const TEAM_COLLECTIONS = ['department_team_members', 'worship_team_members']
const USER_ACCESS_FIELDS = ['positions', 'departments', 'department', 'role', 'cellId', 'cellGroupId', 'cellGroup', 'sundaySection', 'permissions']

const iso = (v) => String(v || '').slice(0, 10)
const isIso = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v)
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
const phone10 = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : '' }
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const uniq = (docs) => [...new Map(docs.map((d) => [d.ref.path, d])).values()]

class RelocationError extends Error {}

const isFormerRow = (d) => d.isFormer === true || d.status === 'former'
const isCellLeaderPosition = (p) => norm(p?.department) === 'cell'
  && (norm(p?.role) === 'leader' || norm(p?.role) === 'cell leader' || norm(p?.position).split(' - ')[0] === 'cell leader')
const departmentsOf = (positions) => [...new Set((positions || [])
  .filter((p) => norm(p?.position) !== 'sunday cash counter').map((p) => p?.department).filter(Boolean))]

/** users/{uid} → its public user_directory row (shared with syncUserDirectory). */
function userDirectoryRow(uid, data) {
  const positions = Array.isArray(data.positions) ? data.positions : []
  return {
    uid,
    name: data.name || '',
    email: String(data.email || '').toLowerCase(),
    role: data.role || '',
    department: data.department || '',
    departments: Array.isArray(data.departments) ? data.departments : [],
    status: data.status || 'active',
    cellId: data.cellGroupId || data.cellId || '',
    cellGroup: data.cellGroup || '',
    isCellLeader: positions.some((p) =>
      String(p?.department || '').trim().toLowerCase() === 'cell' &&
      (String(p?.role || '').toUpperCase() === 'LEADER' || p?.position === 'Cell Leader' || String(p?.role || '').toLowerCase() === 'cell leader')),
    // Departments this user is Director/Coordinator of (Cell Leaders excluded) —
    // mirrors deptHeadDepartments() in src/utils/access.js.
    deptHeadOf: [...new Set(positions.filter((p) => {
      if (!String(p?.department || '').trim()) return false
      const role = String(p?.role || '').trim().toUpperCase()
      const raw = String(p?.position || '').trim()
      const pos = (raw.includes(' - ') ? raw.slice(0, raw.indexOf(' - ')) : raw).trim().toLowerCase()
      return role === 'DIRECTOR' || role === 'COORDINATOR' || pos === 'director' || pos === 'coordinator'
    }).map((p) => String(p.department).trim()))],
    updatedAt: FieldValue.serverTimestamp(),
  }
}

/** May this account relocate / bring back? Founder, Senior Pastor, or a Caring Director /
 *  Coordinator. Mirrors canManageDepartment('Caring') + canMakeCaringDecisions. */
function canRelocate(user, tokenGlobalRole) {
  const u = user || {}
  if (tokenGlobalRole === 'FOUNDER' || u.globalRole === 'FOUNDER' || norm(u.role) === 'founder' || norm(u.role) === 'senior pastor') return true
  const caring = (Array.isArray(u.positions) ? u.positions : []).filter((p) => norm(p?.department) === 'caring' && (p.role || p.position))
  const heads = ['director', 'coordinator']
  if (caring.length) return caring.some((p) => heads.includes(norm(p.role)) || heads.includes(norm(p.position).split(' - ')[0]))
  return [u.department, ...(Array.isArray(u.departments) ? u.departments : [])].some((d) => norm(d) === 'caring') && heads.includes(norm(u.role))
}

// ── Finding every record of one person ───────────────────────────────────────
// Ids decide. A phone is shared inside families, so it only counts together with the
// same first name on a row not linked to someone else. A name alone never counts: those
// rows are reported (`toCheck`) for a person to look at.
async function findRecords(db, entrySnap, shared = {}) {
  const entry = entrySnap.data()
  const vids = new Set([entry.visitorId, ...(entry.mergedVisitorIds || [])].filter(Boolean))
  const pids = new Set([entry.personId].filter(Boolean))
  const by = async (col, field, value) => (value ? (await db.collection(col).where(field, '==', value).get()).docs : [])

  const people = uniq([
    ...(await Promise.all([...vids].map((v) => by('people', 'visitorId', v)))).flat(),
    ...(await Promise.all([...pids].map((p) => db.collection('people').doc(p).get()))).filter((d) => d.exists),
  ])
  people.forEach((d) => pids.add(d.id))
  const ids = new Set([...vids, ...pids])
  const emails = new Set([entry.email, ...people.map((d) => d.data().email)].map(norm).filter(Boolean))
  const phone = phone10(entry.phone)
  const names = new Set([entry.name, entry.displayName].map(norm).filter(Boolean))
  const firstNames = new Set([...names].map((n) => n.split(' ')[0]))
  const sameFirstName = (n) => firstNames.has(norm(n).split(' ')[0])

  // 'yes' | 'maybe' | ''
  const match = (d) => {
    if (d.visitorId) return vids.has(d.visitorId) ? 'yes' : ''
    if (d.personId) return pids.has(d.personId) ? 'yes' : ''
    if (d.childId) return ''
    if (phone && phone10(d.phone) === phone && sameFirstName(d.name)) return 'yes'
    return names.has(norm(d.name)) ? 'maybe' : ''
  }

  shared.members ||= db.collectionGroup('members').get()
  shared.cells ||= db.collection('cell_groups').get()
  shared.teams ||= Promise.all(TEAM_COLLECTIONS.map((c) => db.collection(c).get()))
  shared.users ||= db.collection('users').get()
  const [memberSnap, cellSnap, teamSnaps, userSnap] = await Promise.all([shared.members, shared.cells, shared.teams, shared.users])

  const toCheck = []
  const cells = new Map(cellSnap.docs.map((d) => [d.id, d.data()]))
  const cellIdOf = (d) => d.ref.parent.parent?.id || ''
  const cellName = (id) => cells.get(id)?.cellName || 'a cell group'
  // Only cell_groups/*/members — the collection group could match others by name.
  const members = memberSnap.docs.filter((d) => cells.has(cellIdOf(d)) && !d.data().mergedInto)

  const rows = members.filter((d) => {
    const m = match(d.data())
    if (m === 'maybe' && d.data().status !== 'inactive') toCheck.push(`Cell ${cellName(cellIdOf(d))}: "${d.data().name}" is not linked to this profile`)
    return m === 'yes'
  })
  // One-cell rule: another active roster row under the same name blocks a restore too.
  const sameNameRows = members.filter((d) => names.has(norm(d.data().name)))

  const teams = teamSnaps.flatMap((s) => s.docs).filter((d) => {
    const m = match(d.data())
    if (m === 'maybe' && !isFormerRow(d.data())) toCheck.push(`${d.data().department || 'Worship'} team: "${d.data().name}" is not linked to this profile`)
    return m === 'yes'
  })

  const rowNames = new Set([...names, ...rows.map((d) => norm(d.data().name))])
  const activeCellIds = new Set(rows.filter((d) => d.data().status !== 'inactive').map(cellIdOf))
  const ledCells = cellSnap.docs.filter((d) => {
    const g = d.data()
    if (g.leaderPersonId) return ids.has(g.leaderPersonId)
    return !!norm(g.leader) && rowNames.has(norm(g.leader)) && activeCellIds.has(d.id)
  })

  const users = userSnap.docs.filter((d) => {
    const u = d.data()
    if (u.migratedTo) return false
    if (u.personId) return ids.has(u.personId)
    return sameFirstName(u.name || u.displayName) && ((u.email && emails.has(norm(u.email))) || (phone && phone10(u.phone) === phone))
  })

  return { ids, pids, names, rows, sameNameRows, teams, ledCells, users, cellIdOf, cellName, toCheck }
}

const boardMatch = (rec) => (m) => (m?.personId ? rec.ids.has(m.personId) : rec.names.has(norm(m?.name)))

// ── Snapshot items: { kind, path, label, before, absent } ────────────────────
function capture(data, fields) {
  const before = {}
  const absent = []
  fields.forEach((f) => { if (data[f] === undefined) absent.push(f); else before[f] = data[f] })
  return { before, absent }
}
const undo = (item) => ({ ...item.before, ...Object.fromEntries((item.absent || []).map((f) => [f, FieldValue.delete()])) })

const teamLabel = (d) => `${d.department || 'Worship'} team${d.rolePosition ? ` (${d.rolePosition})` : ''}`

async function loadEntry(db, entryId) {
  const snap = await db.collection('caring_pcs').doc(entryId).get()
  if (!snap.exists) throw new RelocationError('This PCS profile no longer exists.')
  return snap
}

/**
 * Mark Relocated, or edit the details of someone already relocated (dates move along on
 * every record it closed, and anything still active is closed). Safe to run again.
 */
async function relocatePerson(db, { entryId, details, by, callerUid, isFounderUid, shared }) {
  const entrySnap = await loadEntry(db, entryId)
  const rec = await findRecords(db, entrySnap, shared)
  if (rec.users.some((d) => d.id === callerUid)) {
    throw new RelocationError('You can’t mark your own profile Relocated. Ask the Founder to do it.')
  }
  const users = []
  for (const d of rec.users) {
    const u = d.data()
    if (u.globalRole === 'FOUNDER' || ['founder', 'senior pastor'].includes(norm(u.role)) || await isFounderUid(d.id)) continue
    users.push(d)
  }
  const end = isIso(iso(details.lastDate)) ? iso(details.lastDate) : todayIST()
  const till = isIso(iso(details.tillDate)) ? iso(details.tillDate) : end
  const boardRef = db.collection('sec_core').doc('director_board')
  const poolRef = db.collection('sec_core').doc('sunday_leader_pool')
  const snapRef = db.collection(SNAPSHOTS).doc(entryId)

  return db.runTransaction(async (tx) => {
    const refs = [entrySnap.ref, snapRef, boardRef, poolRef,
      ...rec.rows.map((d) => d.ref), ...rec.teams.map((d) => d.ref), ...rec.ledCells.map((d) => d.ref),
      ...users.map((d) => d.ref), ...users.map((d) => db.collection('temp_access_grants').doc(d.id))]
    const live = new Map((await tx.getAll(...refs)).map((d) => [d.ref.path, d]))
    const get = (ref) => { const d = live.get(ref.path); return d?.exists ? d.data() : null }

    const entry = get(entrySnap.ref)
    if (!entry) throw new RelocationError('This PCS profile no longer exists.')
    if (entry.status === 'inactive') throw new RelocationError('This person was already removed from PCS.')
    if (entry.status === 'pending_discard') throw new RelocationError('This profile is waiting for the Founder’s discard decision.')
    const saved = get(snapRef)
    const old = entry.relocated && saved?.status === 'relocated' ? saved.items || [] : []
    const items = new Map(old.map((i) => [`${i.kind}|${i.path}`, i]))
    const put = (kind, path, label, cap) => items.set(`${kind}|${path}`, { kind, path, label, ...cap })
    const has = (kind, path) => items.has(`${kind}|${path}`)
    const writes = []

    for (const { ref } of rec.rows) {
      const d = get(ref)
      if (!d) continue
      if (d.status !== 'inactive') {
        put('cell', ref.path, `Cell: ${rec.cellName(ref.parent.parent.id)}`, capture(d, ['status', 'memberCategory', 'leftDate']))
        writes.push([ref, { status: 'inactive', memberCategory: 'former', leftDate: end }])
      } else if (has('cell', ref.path)) writes.push([ref, { leftDate: end }])
    }

    for (const { ref } of rec.ledCells) {
      const g = get(ref)
      if (!g?.leader && !g?.leaderPersonId) continue
      put('leader', ref.path, `Leader of ${g.cellName || 'a cell group'}`, capture(g, ['leader', 'leaderPersonId']))
      writes.push([ref, { leader: '', leaderPersonId: '' }])
    }

    for (const { ref } of rec.teams) {
      const d = get(ref)
      if (!d) continue
      const worship = ref.path.startsWith('worship_team_members/')
      const fields = ['isFormer', 'formerDate', 'formerReason', 'formerSetBy', ...(worship ? ['formerSince'] : [])]
      const close = (date) => writes.push([ref, {
        isFormer: true, formerDate: date, formerReason: REASON, formerSetBy: by || 'unknown', ...(worship ? { formerSince: date } : {}),
      }])
      if (!isFormerRow(d)) {
        const existing = iso(d.formerDate)
        put('team', ref.path, teamLabel(d), capture(d, fields))
        close(existing && existing < end ? existing : end)
      } else if (has('team', ref.path)) close(end)
      else if (d.formerReason === REASON) {
        // Closed by the older Relocated (before snapshots): it was active until then.
        put('team', ref.path, teamLabel(d), { before: { isFormer: false, formerDate: '' }, absent: fields.slice(2) })
        close(iso(d.formerDate) || end)
      }
    }

    const mine = boardMatch(rec)
    const board = get(boardRef)
    if (Array.isArray(board?.members)) {
      let touched = false
      const members = board.members.map((m) => {
        if (!mine(m)) return m
        const path = `${boardRef.path}#${m.personId || norm(m.name)}#${m.type || ''}#${m.from || ''}`
        const open = !m.to || iso(m.to) > end
        if (!open && !has('board', path)) return m
        if (!has('board', path)) put('board', path, 'Director Board', { before: { to: m.to || '' }, absent: [] })
        touched = true
        return { ...m, to: end, formerReason: REASON }
      })
      if (touched) writes.push([boardRef, { members }])
    }
    const pool = get(poolRef)
    if (Array.isArray(pool?.members) && pool.members.some(mine)) {
      put('pool', poolRef.path, 'Sunday Leader list', { before: { members: pool.members.filter(mine) }, absent: [] })
      writes.push([poolRef, { members: pool.members.filter((m) => !mine(m)) }])
    }

    for (const { ref, id } of users) {
      const u = get(ref)
      if (!u) continue
      const hasAccess = (u.positions || []).length || (u.departments || []).length || u.department
        || ['director', 'coordinator', 'first lady'].includes(norm(u.role))
      if (hasAccess) {
        put('user', ref.path, 'App roles', capture(u, USER_ACCESS_FIELDS))
        const patch = {
          positions: [], departments: [], department: '', role: 'Viewer', cellId: '', cellGroupId: '', cellGroup: '',
          sundaySection: '', permissions: {}, accessRemovedReason: REASON,
        }
        writes.push([ref, patch])
        writes.push([db.collection('user_directory').doc(id), userDirectoryRow(id, { ...u, ...patch }), 'set'])
      }
      const grant = db.collection('temp_access_grants').doc(id)
      if (get(grant)) writes.push([grant, null, 'delete'])
    }

    const patch = {
      relocated: true,
      relocatedLastDate: end,
      relocatedDestination: String(details.destination || '').trim(),
      relocatedStanding: String(details.standing || '').trim() || DEFAULT_STANDING,
      relocatedOn: entry.relocated && entry.relocatedOn ? entry.relocatedOn : todayIST(),
      churchJourney: { ...(entry.churchJourney || {}), partOfChurchTillDate: till },
      relocationApplied: true,
    }
    if (entry.away) {
      Object.assign(patch, {
        away: false, awayFrom: '', awayUntil: '', awayNote: '',
        awayPeriods: [...(entry.awayPeriods || []), { from: entry.awayFrom || end, to: todayIST(), note: entry.awayNote || '' }],
      })
    }
    if (entry.deaconOffice?.status === 'Active') {
      put('deacon', entrySnap.ref.path, 'Deacon Office', capture(entry, ['deaconOffice']))
      patch.deaconOffice = { ...entry.deaconOffice, status: 'Former', endDate: till, updatedBy: by || '', updatedAt: new Date().toISOString() }
    } else if (has('deacon', entrySnap.ref.path) && entry.deaconOffice?.status === 'Former') {
      patch.deaconOffice = { ...entry.deaconOffice, endDate: till }
    }
    patch.relocationClosed = [...items.values()].map((i) => i.label)

    writes.forEach(([ref, data, mode]) => {
      if (mode === 'delete') tx.delete(ref)
      else if (mode === 'set') tx.set(ref, data, { merge: true })
      else tx.update(ref, data)
    })
    tx.update(entrySnap.ref, { ...patch, awayUpdatedBy: by || 'unknown', awayUpdatedAt: FieldValue.serverTimestamp() })
    tx.delete(db.collection('pcs_lookup').doc(entryId))
    tx.set(snapRef, {
      status: 'relocated', name: entry.name || '', items: [...items.values()],
      relocatedBy: by || 'unknown', updatedAt: FieldValue.serverTimestamp(),
    })
    const toCheck = [...rec.toCheck]
    if (entry.membershipPipeline?.status === 'in_progress') toCheck.push('Membership application is still in progress')
    return { patch, closed: patch.relocationClosed, toCheck }
  })
}

/** Bring a relocated person back: every saved record returns to what it was, except
 *  where someone has changed it since (`skipped` says which and why). */
async function restorePerson(db, { entryId, by }) {
  const entrySnap = await loadEntry(db, entryId)
  const rec = await findRecords(db, entrySnap)
  const snapRef = db.collection(SNAPSHOTS).doc(entryId)
  const otherRows = uniq([...rec.rows, ...rec.sameNameRows]).map((d) => d.ref)

  return db.runTransaction(async (tx) => {
    const [entryDoc, savedDoc] = await tx.getAll(entrySnap.ref, snapRef)
    const entry = entryDoc.data()
    if (!entry?.relocated) throw new RelocationError('This person is not marked Relocated.')
    if (entry.status === 'inactive') throw new RelocationError('This person was removed from PCS.')
    const items = savedDoc.exists && savedDoc.data().status === 'relocated' ? savedDoc.data().items || [] : []
    const refOf = (i) => db.doc(i.path.split('#')[0])
    const itemPaths = new Set(items.map((i) => i.path))
    const refs = [...new Map([...items.map(refOf), ...otherRows, ...rec.teams.map((d) => d.ref),
      ...otherRows.map((r) => r.parent.parent)].map((r) => [r.path, r])).values()]
    const live = new Map((refs.length ? await tx.getAll(...refs) : []).map((d) => [d.ref.path, d]))
    const get = (ref) => { const d = live.get(ref.path); return d?.exists ? d.data() : null }
    const writes = []
    const restored = []
    const skipped = []
    const of = (kind) => items.filter((i) => i.kind === kind)
    const gone = (i) => skipped.push(`${i.label}: the record was deleted`)

    // One-cell rule: already active on a roster we didn't close → that one stands.
    const activeRow = otherRows.find((r) => !itemPaths.has(r.path) && get(r) && get(r).status !== 'inactive'
      && get(r.parent.parent)?.status !== 'inactive')
    const inCell = activeRow ? get(activeRow.parent.parent)?.cellName || 'another cell' : ''
    for (const i of of('cell')) {
      const d = get(refOf(i))
      if (!d) gone(i)
      else if (d.status !== 'inactive') restored.push(i.label)
      else if (inCell) skipped.push(`${i.label}: This person is already added in a cell: ${inCell}`)
      else { writes.push([refOf(i), undo(i)]); restored.push(i.label) }
    }

    const ledAgain = new Set()
    for (const i of of('leader')) {
      const g = get(refOf(i))
      if (!g) gone(i)
      else if (g.leader || g.leaderPersonId) skipped.push(`${i.label}: ${g.leader || 'someone else'} leads it now, so they return as a member`)
      else if (inCell) skipped.push(`${i.label}: they are in ${inCell} now`)
      else { writes.push([refOf(i), undo(i)]); restored.push(i.label); ledAgain.add(i.path) }
    }

    for (const i of of('team')) {
      const d = get(refOf(i))
      const collection = i.path.split('/')[0]
      const readded = d && rec.teams.some(({ ref }) => !itemPaths.has(ref.path) && ref.path.startsWith(`${collection}/`)
        && get(ref) && !isFormerRow(get(ref)) && get(ref).department === d.department)
      if (!d) gone(i)
      else if (!isFormerRow(d)) restored.push(i.label)
      else if (readded) skipped.push(`${i.label}: already added again by the department`)
      else { writes.push([refOf(i), undo(i)]); restored.push(i.label) }
    }

    if (of('board').length) {
      const ref = refOf(of('board')[0])
      const members = [...(get(ref)?.members || [])]
      for (const i of of('board')) {
        const [, who, type, from] = i.path.split('#')
        const at = members.findIndex((m) => (m.personId || norm(m.name)) === who && (m.type || '') === type && (m.from || '') === from)
        if (at < 0) gone(i)
        else {
          if (members[at].formerReason === REASON) {
            const { formerReason, ...rest } = members[at] // eslint-disable-line no-unused-vars
            members[at] = { ...rest, to: i.before.to }
          }
          restored.push(i.label)
        }
      }
      if (get(ref)) writes.push([ref, { members }])
    }
    for (const i of of('pool')) {
      const now = get(refOf(i))?.members || []
      const add = i.before.members.filter((m) => !now.some((x) => (m.personId && x.personId === m.personId) || norm(x.name) === norm(m.name)))
      writes.push([refOf(i), { members: [...now, ...add] }, 'set'])
      restored.push(i.label)
    }

    for (const i of of('user')) {
      const u = get(refOf(i))
      if (!u) { gone(i); continue }
      if (u.accessRemovedReason !== REASON || (u.positions || []).length) { skipped.push(`${i.label}: already changed in User Management`); continue }
      const data = { ...i.before }
      // Someone else leads the cell now: the old login must not get that cell back.
      const lostCell = of('leader').length > 0 && ledAgain.size === 0
      if (lostCell && Array.isArray(data.positions) && data.positions.some(isCellLeaderPosition)) {
        data.positions = data.positions.filter((p) => !isCellLeaderPosition(p))
        data.departments = departmentsOf(data.positions)
        data.department = data.departments[0] || ''
        if (!data.positions.length) data.role = 'Viewer'
        data.cellId = ''; data.cellGroupId = ''; data.cellGroup = ''
        skipped.push('App roles: Cell Leader access not returned')
      }
      const uid = i.path.split('/')[1]
      writes.push([refOf(i), { ...undo({ before: data, absent: (i.absent || []).filter((f) => data[f] === undefined) }), accessRemovedReason: FieldValue.delete() }])
      writes.push([db.collection('user_directory').doc(uid), userDirectoryRow(uid, { ...u, cellGroupId: '', cellId: '', cellGroup: '', ...data }), 'set'])
      restored.push(i.label)
    }

    const patch = {
      relocated: false, relocatedLastDate: '', relocatedDestination: '', relocatedStanding: '', relocatedOn: '',
      churchJourney: { ...(entry.churchJourney || {}), partOfChurchTillDate: '' },
      relocationApplied: false, relocationClosed: [],
    }
    const deacon = of('deacon')[0]
    if (deacon) {
      if (entry.deaconOffice?.status === 'Former') { patch.deaconOffice = deacon.before.deaconOffice; restored.push(deacon.label) }
      else skipped.push(`${deacon.label}: changed since`)
    }
    writes.forEach(([ref, data, mode]) => (mode === 'set' ? tx.set(ref, data, { merge: true }) : tx.update(ref, data)))
    tx.update(entrySnap.ref, { ...patch, awayUpdatedBy: by || 'unknown', awayUpdatedAt: FieldValue.serverTimestamp() })
    tx.set(db.collection('pcs_lookup').doc(entryId), { visitorId: entry.visitorId || '', name: entry.name || '', phone: entry.phone || '' })
    if (savedDoc.exists) tx.update(snapRef, { status: 'restored', restoredBy: by || 'unknown', restoredAt: FieldValue.serverTimestamp() })
    return { patch, restored, skipped }
  })
}

/** People marked Relocated before this existed: close whatever they still have open. */
async function applyPendingRelocations(db, opts) {
  const snap = await db.collection('caring_pcs').where('relocated', '==', true).get()
  const pending = snap.docs.filter((d) => {
    const e = d.data()
    return !e.relocationApplied && !['inactive', 'pending_discard'].includes(e.status)
  })
  const shared = {}
  const done = []
  const failed = []
  for (const d of pending) {
    const e = d.data()
    try {
      const r = await relocatePerson(db, {
        ...opts, shared, entryId: d.id,
        details: {
          lastDate: e.relocatedLastDate, destination: e.relocatedDestination,
          standing: e.relocatedStanding, tillDate: e.churchJourney?.partOfChurchTillDate,
        },
      })
      done.push({ id: d.id, name: e.name || '', ...r })
    } catch (err) {
      console.error(`applyPendingRelocations ${d.id}:`, err)
      failed.push({ id: d.id, name: e.name || '', reason: err instanceof RelocationError ? err.message : 'Could not be updated' })
    }
  }
  return { done, failed }
}

module.exports = { relocatePerson, restorePerson, applyPendingRelocations, canRelocate, userDirectoryRow, RelocationError }
