import { basePositionName, departmentNameVariants, CARING_ASSISTANT_POSITION, CARING_ASSISTANT_POSITIONS } from '../constants/roles'

export const GLOBAL_ROLES = {
  FOUNDER: 'FOUNDER',
}

export function isFounder(user) {
  return user?.globalRole === GLOBAL_ROLES.FOUNDER
}

export function displayGlobalRole(user) {
  // UI label rule: display Founder as Senior Pastor
  if (isFounder(user)) return 'Senior Pastor'
  return ''
}

// Normalize position objects across legacy/new schemas.
// New schema: { department, role: 'DIRECTOR' | 'MEMBER' | ... }
// Legacy schema: { department, position: 'Director' | 'Coordinator' | 'Cell Leader' | 'Associate' }
export function getDepartmentRole(user, departmentName) {
  const positions = Array.isArray(user?.positions) ? user.positions : []
  const targetDept = String(departmentName || '').trim().toLowerCase().replace(/-/g, ' ')
  const p = positions.find((x) => x && String(x.department || '').trim().toLowerCase().replace(/-/g, ' ') === targetDept)

  if (p) {
    const roleField = p.role != null ? String(p.role).trim() : ''
    const positionField = p.position != null ? String(p.position).trim() : ''

    // New schema: role is stored as uppercase tokens like DIRECTOR/COORDINATOR.
    if (roleField) {
      const upper = roleField.toUpperCase()
      if (upper === 'DIRECTOR') return 'DIRECTOR'
      if (upper === 'COORDINATOR') return 'COORDINATOR'
      if (upper === 'LEADER') return 'COORDINATOR'
    }

    // Legacy schema: position is stored as labels like "Director", "Coordinator", "Cell Leader"
    // (or the display-formatted "Director - {Department}" composite — basePositionName strips it).
    if (positionField) {
      const pos = basePositionName(positionField).toLowerCase()
      if (pos === 'director') return 'DIRECTOR'
      if (pos === 'coordinator' || pos === 'cell leader') return 'COORDINATOR'
      // Caring Assistant works the Caring page like a Coordinator; the Director-only
      // decisions are held back separately (isCaringAssistantOnly below).
      if (pos === CARING_ASSISTANT_POSITION.toLowerCase()) return 'COORDINATOR'
      // An Associate under Caring works like the Caring Assistant (Nov 2026, user's call).
      if (pos === 'associate' && targetDept === 'caring') return 'COORDINATOR'
      // A named non-head position (e.g. "Associate") — not a department head.
      return null
    }
    // p found but both role and position are empty — fall through to top-level legacy check.
  }

  // Legacy fallback: top-level `role` + `department`/`departments` fields.
  // Covers: no positions array, empty positions array, or positions entry with no role/position.
  // `departments[]` is the synced multi-dept array — catches directors whose primary
  // `department` field isn't this dept but who hold a role here.
  const userDeptNorm = String(user?.department || '').trim().toLowerCase().replace(/-/g, ' ')
  const depts = Array.isArray(user?.departments) ? user.departments : []
  const deptsNorm = depts.map((d) => String(d || '').trim().toLowerCase().replace(/-/g, ' '))
  if (userDeptNorm === targetDept || deptsNorm.includes(targetDept)) {
    const r = String(user?.role || '').trim().toLowerCase()
    if (r === 'director') return 'DIRECTOR'
    if (r === 'coordinator') return 'COORDINATOR'
  }
  return null
}

// Strict positions-only department-head check — unlike getDepartmentRole above, this
// never falls back to the legacy top-level user.department/user.role fields. Those
// legacy fields describe a user's *one* primary department and can go stale (e.g.
// user.departments[] still lists a department they were reassigned away from, while
// user.role still says "Director" for whatever department they currently head) — a
// real hazard for a narrow, cross-department gate like "should this specific user see
// a D-Light-only notification", as opposed to hasAccess()'s broader legacy-compatible
// page-access checks where that fallback is intentional. Mirrors the Cell department's
// existing isCellDirectorInPositions (cellReportPermissions.js), which never had this
// gap because it only ever reads positions[].
export function isDepartmentDirectorInPositions(user, departmentName) {
  const positions = Array.isArray(user?.positions) ? user.positions : []
  const targetDept = String(departmentName || '').trim().toLowerCase().replace(/-/g, ' ')
  return positions.some((p) => {
    if (String(p?.department || '').trim().toLowerCase().replace(/-/g, ' ') !== targetDept) return false
    if (String(p?.role || '').trim().toUpperCase() === 'DIRECTOR') return true
    const positionField = p?.position != null ? String(p.position).trim() : ''
    return !!positionField && basePositionName(positionField).toLowerCase() === 'director'
  })
}

// Departments the user is Director or Coordinator of (positions[] only — Cell Leaders
// excluded). Written to user_directory.deptHeadOf; functions/index.js
// (syncUserDirectory) mirrors this logic for its backfill.
export function deptHeadDepartments(user) {
  const positions = Array.isArray(user?.positions) ? user.positions : []
  const out = new Set()
  positions.forEach((p) => {
    const dept = String(p?.department || '').trim()
    if (!dept) return
    const role = String(p?.role || '').trim().toUpperCase()
    const pos = basePositionName(p?.position).toLowerCase()
    if (role === 'DIRECTOR' || role === 'COORDINATOR' || pos === 'director' || pos === 'coordinator') out.add(dept)
  })
  return [...out]
}

// Director or Coordinator (positions[] only — Cell Leaders excluded) of the department
// a finance_expense record belongs to, matching every alias of its stored name
// (Cell / Cell Ministry, …). These are the people asked to confirm bills the
// Finance Assistant enters on the department's behalf.
export function isDeptExpenseConfirmer(user, expenseDepartment) {
  const variants = departmentNameVariants(expenseDepartment).map((v) => v.trim().toLowerCase().replace(/-/g, ' '))
  if (!variants.length) return false
  const positions = Array.isArray(user?.positions) ? user.positions : []
  return positions.some((p) => {
    if (!variants.includes(String(p?.department || '').trim().toLowerCase().replace(/-/g, ' '))) return false
    const role = String(p?.role || '').trim().toUpperCase()
    if (role === 'DIRECTOR' || role === 'COORDINATOR') return true
    const pos = basePositionName(p?.position).toLowerCase()
    return pos === 'director' || pos === 'coordinator'
  })
}

// Caring Assistant: does Caring's day-to-day operations (PCS, applications, events,
// moving applications through their stages) but not the Director's decisions —
// approving / rejecting applications, Pastoral Approval, removing people from PCS,
// merging duplicates, deleting events or submitted applications, Caring team and
// Caring finance. True only when Caring Assistant is the person's ONLY Caring role,
// so a Director / Coordinator who also holds it is never restricted.
// firestore.rules mirrors this as isCaringAssistantOnly().
export function isCaringAssistantOnly(user) {
  if (!user || isFounder(user) || user.role === 'Founder' || user.role === 'Senior Pastor') return false
  const positions = Array.isArray(user.positions) ? user.positions : []
  const caring = positions.filter((p) => String(p?.department || '').trim().toLowerCase() === 'caring')
  if (!caring.some((p) => CARING_ASSISTANT_POSITIONS.includes(basePositionName(p?.position)))) return false
  return !caring.some((p) => {
    const role = String(p?.role || '').trim().toUpperCase()
    const pos = basePositionName(p?.position).toLowerCase()
    return role === 'DIRECTOR' || role === 'COORDINATOR' || pos === 'director' || pos === 'coordinator'
  })
}

/** Caring decisions held back from a Caring Assistant (approve/reject, delete, team, finance). */
export function canMakeCaringDecisions(user) {
  return !isCaringAssistantOnly(user)
}

export function hasAccess(user, departmentName, requiredRole) {
  if (!user || !departmentName) return false

  // SUPER ADMIN override
  if (user.globalRole === GLOBAL_ROLES.FOUNDER) {
    return true
  }

  // Backward compatibility: legacy full-access roles
  if (user.role === 'Founder') return true

  // Department-based check
  const deptRole = getDepartmentRole(user, departmentName)
  if (!deptRole) return false

  if (!requiredRole) return true
  return deptRole === requiredRole
}


// The office secretary's account: every position it holds is in SP Office (and it
// isn't the Founder / Senior Pastor). Such an account opens on the SP Office Control
// Center at sign-in instead of My Workspace (see MyWorkspace.jsx).
export function isSpOfficeOnly(user) {
  if (!user || isFounder(user) || user.role === 'Senior Pastor') return false
  // Temporary page grants (utils/tempAccess.js) don't change who he is — the
  // secretary still lands on his Control Center while holding one.
  const positions = (Array.isArray(user.positions) ? user.positions : []).filter((p) => !p?.temporary)
  const depts = positions.length
    ? positions.map((p) => String(p?.department || '').trim())
    : (Array.isArray(user.departments) ? user.departments : []).map((d) => String(d || '').trim())
  return depts.length > 0 && depts.every((d) => d === 'SP Office')
}

// Application Questions & Instructions settings (/settings/application-questions):
// Founder, Senior Pastor, Caring (incl. the Caring Assistant / Associate), First
// Lady and SP Office. Mirrors the settings/application_review_templates rule in firestore.rules.
export function canEditApplicationQuestions(user) {
  if (!user) return false
  if (isFounder(user) || user.role === 'Senior Pastor' || user.role === 'First Lady') return true
  if (getDepartmentRole(user, 'Caring')) return true
  return !!getDepartmentRole(user, 'First Lady') || !!getDepartmentRole(user, 'SP Office')
}
