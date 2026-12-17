import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
} from 'firebase/auth'
import { doc, getDoc, getDocFromServer, onSnapshot, updateDoc } from 'firebase/firestore'
import { auth, db, functions, httpsCallable } from '../lib/firebase'
import { ROLES, ROLE_PERMISSIONS, deriveRoleFromPositions, deriveDepartmentsFromPositions } from '../constants/roles'
import { getDepartmentBySlug } from '../constants/departments'
import { GLOBAL_ROLES, hasAccess, getDepartmentRole, isFounder as isFounderGlobal, deptHeadDepartments } from '../utils/access'
import { upsertUserDirectoryEntry, syncAllUsersToDirectory, subscribeTempAccessGrant } from '../services/firestore'
import { activeGrantsFromDoc, applyTempGrants } from '../utils/tempAccess'
import { isCellLeaderInPositions } from '../utils/cellReportPermissions'

const AuthContext = createContext(null)

// users/{uid} doc → the enriched profile the app reads. Shared by the login-time
// read and the live profile listener so both derive departments/role identically.
function mergeUserProfile(data, tokenGlobalRole) {
  // A `positions` field that exists (even as `[]`, e.g. an admin removed someone's
  // last remaining position) means this account is managed through the positions
  // system, and positions[] is the single source of truth for departments[] —
  // AdminUserManagement's deriveDepartmentsFromPositions already treats it that way
  // on every admin edit. Only a genuinely legacy account with no positions field at
  // all falls back to whatever's already stored in departments[]/department, since
  // there's nothing to reconcile against there.
  const hasPositionsField = Array.isArray(data.positions)
  const derivedFromPositions = deriveDepartmentsFromPositions(hasPositionsField ? data.positions : [])

  // Reconciled both ways — newly granted departments AND revoked ones dropped.
  // Previously this only ever unioned in new departments and never removed one a
  // position was taken off of (or all positions removed), so a department a user
  // was reassigned away from kept leaking its tasks/notifications into their To-Do
  // list indefinitely (see ToDoListCard.jsx's department-scoped task subscription).
  const legacyDepartments = Array.isArray(data.departments) && data.departments.length
    ? data.departments
    : (data.department ? [data.department] : [])
  const reconciledDepartments = hasPositionsField ? derivedFromPositions : legacyDepartments

  const merged = {
    ...data,
    departments: reconciledDepartments,
    department: hasPositionsField ? (reconciledDepartments[0] || '') : data.department,
    // If claim says Founder but Firestore isn't updated yet, treat as Founder in UI immediately.
    globalRole: tokenGlobalRole === 'FOUNDER' ? 'FOUNDER' : (data.globalRole || null),
  }

  // Ensure `role` exists for permission checks (some legacy users may lack it).
  // Derive permissions from positions[] when missing/empty.
  if (!merged.role) {
    merged.role = deriveRoleFromPositions(Array.isArray(merged.positions) ? merged.positions : [])
  }
  return merged
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [userProfile, setUserProfile] = useState(null)
  // Last custom-claim globalRole read at login — reused by the live profile
  // listener so a profile update doesn't drop a claim-only Founder.
  const tokenGlobalRoleRef = useRef(null)
  const [loading, setLoading] = useState(true)
  // Why users/{uid} couldn't be read at login (error code), or null.
  const [profileError, setProfileError] = useState(null)
  // Result of linking a profile set up under this email (functions linkProfileByEmail)
  // when users/{uid} is missing — shown on the "not set up" screen.
  const [profileLinkStatus, setProfileLinkStatus] = useState(null)
  const [bootstrappedFounder, setBootstrappedFounder] = useState(false)
  const [syncedDepartments, setSyncedDepartments] = useState(false)
  const [syncedDirectory, setSyncedDirectory] = useState(false)
  const [syncedFullDirectory, setSyncedFullDirectory] = useState(false)

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser)
      if (firebaseUser) {
        // Read custom claims (preferred for rules/Founder access)
        let tokenGlobalRole = null
        try {
          const tokenRes = await firebaseUser.getIdTokenResult(true)
          tokenGlobalRole = tokenRes?.claims?.globalRole || null
        } catch (e) {
          tokenGlobalRole = null
        }

        const profileRef = doc(db, 'users', firebaseUser.uid)
        // A failed read (offline on a fresh device with no cache, rules denial) used to
        // throw out of this callback and leave the splash spinning forever; record it so
        // ProtectedRoute can say what went wrong instead.
        let data = null
        try {
          const snap = await getDoc(profileRef)
          data = snap.exists() ? { id: snap.id, ...snap.data() } : null
          // "Missing" may only be this device's saved copy (stale offline cache, or a
          // read that fell back to it on a flaky connection) while other devices on the
          // same login work — ask the server itself before saying "not set up".
          if (!data) {
            const fresh = await getDocFromServer(profileRef)
            data = fresh.exists() ? { id: fresh.id, ...fresh.data() } : null
          }
          setProfileError(null)
        } catch (e) {
          console.warn('Failed to load user profile:', e)
          setProfileError(e?.code || e?.message || 'unknown')
        }
        // No users/{uid} yet: a profile may have been set up under this email before
        // this login existed — the server links it over, then we read it again.
        if (!data && functions) {
          try {
            const res = await httpsCallable(functions, 'linkProfileByEmail')({})
            const status = res?.data?.status || 'unknown'
            setProfileLinkStatus(status)
            if (status === 'linked' || status === 'exists') {
              try {
                const snap = await getDocFromServer(profileRef)
                data = snap.exists() ? { id: snap.id, ...snap.data() } : null
              } catch (e) {
                console.warn('Profile re-read failed:', e)
              }
              if (data) setProfileError(null)
              // The server has the profile but this device can't load it: a device
              // problem, not a missing account — say so (ProtectedRoute).
              else setProfileError('device-cache')
            }
          } catch (e) {
            console.warn('linkProfileByEmail failed:', e)
            setProfileLinkStatus(e?.code || 'error')
          }
        } else if (data) {
          setProfileLinkStatus(null)
        }
        if (data) {
          // A `positions` field that exists (even as `[]`, e.g. an admin removed someone's
          // last remaining position) means this account is managed through the positions
          // system, and positions[] is the single source of truth for departments[] —
          // AdminUserManagement's deriveDepartmentsFromPositions already treats it that way
          // on every admin edit. Only a genuinely legacy account with no positions field at
          // all falls back to whatever's already stored in departments[]/department, since
          // there's nothing to reconcile against there.
          const hasPositionsField = Array.isArray(data.positions)
          const derivedFromPositions = deriveDepartmentsFromPositions(hasPositionsField ? data.positions : [])
          tokenGlobalRoleRef.current = tokenGlobalRole
          const merged = mergeUserProfile(data, tokenGlobalRole)
          setUserProfile(merged)

          // Best-effort: reconcile the stored departments[]/department with positions[] —
          // this is critical for multi-department users like Cell Directors whose primary
          // department isn't Cell, and equally for cleaning up a department a position was
          // since removed from. Runs once per session, right after login, so any stale
          // department left over from a past role assignment gets cleaned out of Firestore
          // immediately rather than persisting indefinitely.
          if (!syncedDepartments && hasPositionsField) {
            const existingDepartments = Array.isArray(data.departments) ? data.departments.filter(Boolean) : []
            const departmentsChanged = existingDepartments.length !== derivedFromPositions.length ||
              !derivedFromPositions.every((d) => existingDepartments.includes(d))
            const nextDepartment = derivedFromPositions[0] || ''
            const departmentChanged = (data.department || '') !== nextDepartment
            if (departmentsChanged || departmentChanged) {
              setSyncedDepartments(true)
              try {
                await updateDoc(profileRef, { departments: derivedFromPositions, department: nextDepartment })
              } catch (e) {
                console.warn('Failed to reconcile departments from positions:', e)
              }
            }
          }

          // Best-effort: keep the public user_directory entry (used for the "message a
          // user" picker) fresh, once per session — see services/firestore.js.
          if (!syncedDirectory) {
            setSyncedDirectory(true)
            upsertUserDirectoryEntry(firebaseUser.uid, {
              name: merged.name || '',
              email: merged.email || '',
              role: merged.role || '',
              department: merged.department || '',
              departments: merged.departments || [],
              status: merged.status || 'active',
              cellId: merged.cellGroupId || merged.cellId || '',
              cellGroup: merged.cellGroup || '',
              isCellLeader: isCellLeaderInPositions(merged),
              deptHeadOf: deptHeadDepartments(merged),
            }).catch((e) => console.warn('Failed to sync user_directory entry:', e))
          }

          // Once per session: backfill user_directory from the full `users` collection so
          // every existing user/leader/director is searchable in Messages right away, not
          // just people who happen to log in after this feature shipped. This runs via a
          // Cloud Function (Admin SDK), so it works for any signed-in user — not just
          // Founder — even though a plain client-side `users` list query would be denied
          // for everyone else under firestore.rules. See functions/index.js#syncUserDirectory.
          if (!syncedFullDirectory) {
            setSyncedFullDirectory(true)
            syncAllUsersToDirectory().catch((e) => console.warn('Failed to backfill user_directory:', e))
          }

          // Auto-bootstrap legacy Founder into globalRole+custom claim (best-effort, once per session)
          if (
            !bootstrappedFounder &&
            tokenGlobalRole !== 'FOUNDER' &&
            merged.globalRole !== 'FOUNDER' &&
            merged.role === ROLES.FOUNDER &&
            functions
          ) {
            setBootstrappedFounder(true)
            try {
              const setGlobalRole = httpsCallable(functions, 'setGlobalRole')
              await setGlobalRole({ uid: firebaseUser.uid, globalRole: 'FOUNDER' })
              tokenGlobalRoleRef.current = 'FOUNDER'
              // Refresh token + profile to reflect claim/Firestore changes
              await firebaseUser.getIdToken(true)
              const snap2 = await getDoc(profileRef)
              const data2 = snap2.exists() ? { id: snap2.id, ...snap2.data() } : null
              if (data2) {
                const depts2 = Array.isArray(data2.departments) && data2.departments.length
                  ? data2.departments
                  : (data2.department ? [data2.department] : [])
                setUserProfile({ ...data2, departments: depts2, globalRole: 'FOUNDER' })
              } else {
                setUserProfile({ ...merged, globalRole: 'FOUNDER' })
              }
            } catch (e) {
              // Ignore bootstrap failures; user can still be fixed from User Management when accessible.
              console.warn('Founder bootstrap failed:', e)
            }
          }
        } else {
          setUserProfile(null)
        }
      } else {
        setUserProfile(null)
      }
      setLoading(false)
    })
    return () => unsub()
  }, [bootstrappedFounder, syncedDepartments, syncedDirectory, syncedFullDirectory])

  // Live profile: positions/departments an admin changes mid-session (e.g. a new
  // Pre-Service Leader position) re-hydrate userProfile — and with it the nav,
  // access checks and tabs — without the user having to sign out or reload.
  // The login-time read above stays the source for the one-off sync side effects.
  const uid = user?.uid
  useEffect(() => {
    if (!uid) return
    const unsub = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (!snap.exists()) return
        setProfileError(null)
        setUserProfile(mergeUserProfile({ id: snap.id, ...snap.data() }, tokenGlobalRoleRef.current))
      },
      (e) => console.warn('Live profile listener failed:', e)
    )
    return unsub
  }, [uid])

  // Time-bounded page access the Founder lent this account (utils/tempAccess.js).
  // Read live from temp_access_grants/{uid}; only grants still inside their window
  // are layered onto the profile, and a timer re-evaluates at the next expiry so
  // access disappears on time even if nothing else re-renders. firestore.rules
  // enforces the same window server-side.
  // Keyed by uid so a sign-out / account switch never carries the last user's grants.
  const [tempGrantState, setTempGrantState] = useState({ uid: null, doc: null })
  const [grantClock, setGrantClock] = useState(() => Date.now())
  useEffect(() => {
    if (!uid) return
    return subscribeTempAccessGrant(uid, (d) => { setTempGrantState({ uid, doc: d }); setGrantClock(Date.now()) })
  }, [uid])
  const tempGrantDoc = uid && tempGrantState.uid === uid ? tempGrantState.doc : null
  const activeTempGrants = useMemo(() => activeGrantsFromDoc(tempGrantDoc, grantClock), [tempGrantDoc, grantClock])
  useEffect(() => {
    if (!activeTempGrants.length) return
    // setTimeout caps at ~24.8 days; grants are ≤ 1 week, but clamp anyway.
    const wait = Math.min(Math.max(activeTempGrants[0].expiresAtMs - Date.now() + 250, 250), 2 ** 31 - 1)
    const t = setTimeout(() => setGrantClock(Date.now()), wait)
    // A sleeping laptop/phone can skip the timer — re-check when the tab is shown again.
    const onVisible = () => { if (document.visibilityState === 'visible') setGrantClock(Date.now()) }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', onVisible) }
  }, [activeTempGrants])
  // The founder never needs grants; everyone else gets them layered on. Never write
  // this back to users/{uid} — it carries temporary positions.
  const effectiveProfile = useMemo(
    () => (userProfile?.globalRole === GLOBAL_ROLES.FOUNDER ? userProfile : applyTempGrants(userProfile, activeTempGrants)),
    [userProfile, activeTempGrants]
  )

  const signIn = (email, password) =>
    signInWithEmailAndPassword(auth, email, password)

  const signOut = () => firebaseSignOut(auth)

  const hasPermission = (permission) => {
    // SUPER ADMIN override: all menu permissions
    if (effectiveProfile?.globalRole === GLOBAL_ROLES.FOUNDER) return true
    if (!effectiveProfile?.role) return false
    return ROLE_PERMISSIONS[effectiveProfile.role]?.[permission] ?? false
  }

  const isFounder = isFounderGlobal(effectiveProfile) || effectiveProfile?.role === ROLES.FOUNDER
  const isSeniorPastor = effectiveProfile?.role === ROLES.SENIOR_PASTOR
  const isAdmin = effectiveProfile?.role === ROLES.ADMIN
  const isCellDirector = getDepartmentRole(effectiveProfile, 'Cell') === 'DIRECTOR'

  const isSundayMinistryDirector = isFounder || isSeniorPastor || getDepartmentRole(effectiveProfile, 'Sunday Ministry') === 'DIRECTOR'

  const isDepartmentHead = (departmentName) => {
    if (!departmentName || !effectiveProfile) return false
    if (isFounder || isSeniorPastor) return true
    const deptRole = getDepartmentRole(effectiveProfile, departmentName)
    return deptRole === 'DIRECTOR' || deptRole === 'COORDINATOR'
  }

  const canManageDepartment = (departmentName) => {
    if (!departmentName) return false
    if (isFounder || isSeniorPastor) return true
    // Directors and Coordinators can manage their own department
    const role = getDepartmentRole(effectiveProfile, departmentName)
    return role === 'DIRECTOR' || role === 'COORDINATOR'
  }

  /** True if user may access the department page for this slug (role-based). */
  const canAccessDepartment = (departmentSlug) => {
    if (!departmentSlug || !effectiveProfile) return false
    const dept = getDepartmentBySlug(departmentSlug)
    return !!(dept && hasAccess(effectiveProfile, dept.name))
  }

  /** True if sidebar should show all departments (Super admin only; legacy Founder supported). */
  const canSeeAllDepartments = isFounder

  const canEditSundaySection = (sectionKey) => {
    if (hasPermission('editSundayPlanFull')) return true
    return effectiveProfile?.sundaySection === sectionKey
  }

  const value = {
    user,
    userProfile: effectiveProfile,
    tempAccessGrants: activeTempGrants,
    loading,
    profileError,
    profileLinkStatus,
    signIn,
    signOut,
    hasPermission,
    canEditSundaySection,
    isFounder,
    isSeniorPastor,
    isAdmin,
    isCellDirector,
    isSundayMinistryDirector,
    isDepartmentHead,
    canManageDepartment,
    canAccessDepartment,
    canSeeAllDepartments,
    hasAccess,
  }

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
