import {
  LayoutGrid, Users, CalendarDays, Wallet, FileBarChart2, Settings2,
  Palette, UserCircle, Database, Sun, Tv, ListMusic, FolderTree, UserCheck,
  Music, Music2, Mic2, Archive, History, PenSquare, LineChart, UserPlus, ClipboardList,
  CheckSquare, HeartHandshake, PartyPopper, CalendarClock, Sparkles,
  CreditCard, Banknote, Building2, Landmark, Calculator, Plane, ListChecks,
} from 'lucide-react'
import { getDepartmentHubTabs } from '../constants/departmentTabs'
import { DEPARTMENT_LIST, getDepartmentPath } from '../constants/departments'
import { visibleCellTabs } from './cellTabVisibility'
import { getAllowedWorshipTabs, shouldBypassWorshipGrid, hasFullWorshipAccess, hasWorshipRoleAccess, getWorshipLandingTab } from './worshipAccess'
import { hasAccess, isCaringAssistantOnly } from './access'
import { isPreServiceLeaderInPositions } from './sundayMinistryAccess'

const SUNDAY_MINISTRY_PRE_SERVICE_PATH = '/department/sunday-ministry/assign'

function isSundayMinistryName(name) {
  return String(name || '').trim().toLowerCase().replace(/-/g, ' ') === 'sunday ministry'
}

/** Pre-Service Leader with no head-tier Sunday Ministry position: their only
 *  Sunday Ministry destination is the Pre-Service page (SundayCrew.jsx), since
 *  the hub at /department/sunday-ministry is Director-only. */
export function isSundayMinistryPreServiceOnly(userProfile) {
  return isPreServiceLeaderInPositions(userProfile) && !hasAccess(userProfile, 'Sunday Ministry')
}

/** Where a department's nav tile links — getDepartmentPath, except Sunday
 *  Ministry for a Pre-Service-only user, which goes straight to Pre-Service. */
export function getDepartmentNavPath(name, userProfile) {
  if (isSundayMinistryName(name) && isSundayMinistryPreServiceOnly(userProfile)) return SUNDAY_MINISTRY_PRE_SERVICE_PATH
  // Worship Leader/Member have no picker grid (shouldBypassWorshipGrid) — the tile
  // lands them straight on their own home tab.
  if (String(name || '').trim().toLowerCase() === 'worship' && shouldBypassWorshipGrid(userProfile)) {
    return `${getDepartmentPath(name)}?tab=${getWorshipLandingTab(userProfile)}`
  }
  return getDepartmentPath(name)
}

/**
 * Single source of truth for "what are this department's subpages, and where do they
 * link" — used by DepartmentDock's folder modal (the single nav dock at every screen
 * size) in place of the old per-page DepartmentTabBar pill row.
 */

/** The user's own assigned departments — Founder sees every department in the app.
 * Lives here (not in DepartmentDock.jsx) so any nav surface — the dock, a future
 * desktop navbar, dev previews — can share one definition of "what departments does
 * this person see" instead of each re-deriving it. */
export function myDepartmentNames(userProfile, isFounder) {
  if (isFounder) return DEPARTMENT_LIST.map((d) => d.name)
  const fromPositions = Array.isArray(userProfile?.positions)
    ? userProfile.positions.map((p) => p?.department).filter(Boolean)
    : []
  const fromDepartments = Array.isArray(userProfile?.departments)
    ? userProfile.departments.filter(Boolean)
    : []
  const fromPrimary = userProfile?.department ? [userProfile.department] : []
  const candidates = [...new Set([...fromPositions, ...fromDepartments, ...fromPrimary])]
  // A department name merely appearing in positions[]/departments[]/department isn't
  // enough on its own — those can go stale (e.g. departments[] not fully re-synced
  // after a position change) or name a non-head position (e.g. "Associate"). The dock
  // is for departments this person actually runs, so gate on the same Director/
  // Coordinator-tier check (hasAccess → getDepartmentRole) the rest of the app already
  // uses for real access control, not just "was this department ever mentioned".
  return candidates.filter((n) => {
    // Worship: Director - Worship (or a Global/System Admin), plus anyone holding the
    // Worship Leader / Worship Member position — they land on their own personal tab
    // (see getDepartmentNavPath). A Coordinator-tier Worship position alone still
    // gets no icon; the Upcoming Worship workspace widget covers them.
    if (String(n).trim().toLowerCase() === 'worship') return hasFullWorshipAccess(userProfile) || hasWorshipRoleAccess(userProfile)
    // Pre-Service Leader isn't a Director/Coordinator-tier position, so hasAccess
    // alone hid Sunday Ministry from them entirely — even though Pre-Service is
    // theirs to run (tile links straight there; see getDepartmentNavPath).
    if (isSundayMinistryName(n) && isPreServiceLeaderInPositions(userProfile)) return true
    return hasAccess(userProfile, n)
  })
}

function getTabLabel(tab) {
  switch (tab) {
    case 'summary':           return 'Hub'
    case 'team':              return 'The Team'
    case 'planning':          return 'Planning'
    case 'financial':         return 'Budget'
    case 'cellGroups':        return 'Cell Groups'
    case 'reports':           return 'Reports'
    case 'shepherdCare':      return 'Shepherd Care'
    case 'midweek':           return 'Mid-week'
    case 'finance':           return 'Finance'
    case 'operations':        return 'Operations'
    case 'design':            return 'Design'
    case 'members':           return 'Members'
    case 'dataBackup':        return 'Data Backup'
    case 'sunday':            return 'Sunday'
    case 'sundayReport':      return 'Live Control'
    case 'sundayReportsHistory': return 'Reports'
    case 'sundayProgram':     return 'Program'
    case 'subDepartment':     return 'Sub Dept'
    case 'assign':            return 'Assign'
    case 'theTeam':           return 'The Team'
    case 'practiceRehearsal': return 'Practice'
    case 'myWorship':         return 'My Worship'
    case 'songsDirectory':    return 'Songs'
    case 'archives':          return 'Archives'
    case 'budget':            return 'Budget'
    case 'history':           return 'History'
    case 'entry':             return 'Entry'
    case 'income':            return 'Income'
    case 'expense':           return 'Expense'
    case 'tally':             return 'Tally'
    case 'insights':          return 'Insights'
    case 'visitorEntry':      return 'Visitors'
    case 'register':          return 'Kids Register'
    case 'attendance':        return 'Attendance'
    case 'pcs':               return 'PCS'
    case 'events':            return 'Events'
    case 'liveControl':       return 'Live Control'
    case 'upcomingSunday':    return 'Upcoming Sunday'
    case 'controlCenter':     return 'Control Center'
    case 'sundayCrew':        return 'Assign'
    case 'applications':      return 'Applications'
    case 'directorBoard':     return 'Director Board'
    case 'sundayLeader':      return 'Sunday Leader'
    case 'dailySchedule':     return 'Daily Schedule'
    case 'missionTrips':      return 'Mission Trips'
    case 'applicationQuestions': return 'Application Questions'
    default:                  return tab
  }
}

// Icon shown in the folder modal's app-style grid tile for each subpage.
function getTabIcon(tab) {
  switch (tab) {
    case 'summary':           return LayoutGrid
    case 'team':               return Users
    case 'planning':           return CalendarDays
    case 'financial':          return Wallet
    case 'cellGroups':         return Users
    case 'reports':            return FileBarChart2
    case 'shepherdCare':       return HeartHandshake
    case 'midweek':            return CalendarClock
    case 'finance':            return Landmark
    case 'operations':         return Settings2
    case 'design':             return Palette
    case 'members':            return UserCircle
    case 'dataBackup':         return Database
    case 'sunday':             return Sun
    case 'sundayReport':       return Tv
    case 'sundayReportsHistory': return FileBarChart2
    case 'sundayProgram':      return ListMusic
    case 'subDepartment':      return FolderTree
    case 'assign':             return UserCheck
    case 'theTeam':            return Users
    case 'practiceRehearsal':  return Music
    case 'myWorship':          return Mic2
    case 'songsDirectory':     return Music2
    case 'archives':           return Archive
    case 'budget':             return Wallet
    case 'history':            return History
    case 'entry':              return PenSquare
    case 'income':             return Banknote
    case 'expense':            return CreditCard
    case 'tally':              return Calculator
    case 'insights':           return LineChart
    case 'visitorEntry':       return UserPlus
    case 'register':           return ClipboardList
    case 'attendance':         return CheckSquare
    case 'pcs':                return HeartHandshake
    case 'events':             return PartyPopper
    case 'liveControl':        return Tv
    case 'upcomingSunday':     return CalendarClock
    case 'controlCenter':      return Tv
    case 'sundayCrew':         return Users
    case 'applications':       return ClipboardList
    case 'directorBoard':      return Users
    case 'sundayLeader':       return Sun
    case 'dailySchedule':      return CalendarClock
    case 'missionTrips':       return Plane
    case 'applicationQuestions': return ListChecks
    default:                   return Sparkles
  }
}

// Operations sub-views — previously each department rendered its own inline toggle
// strip (CellOperationsToggle, SundayOperationsToggle, DefaultOperationsToggle, etc.)
// at the top of its Operations tab, all with near-identical option sets. Centralized
// here so the folder modal can show them as a nested grid instead: tapping the
// Operations tile opens a second-level grid of these, driven by the `opsSub` query
// param DepartmentHub already reads (replacing the toggle's local/onChange state).
// Expense/Budget/Payout Request previously lived here too — moved out into their own
// Finance tab (see DEFAULT_FINANCE_CHILDREN below) so money-related sub-pages aren't
// buried inside a generically-named "Operations" tab.
const DEFAULT_OPS_CHILDREN = [
  { key: 'subDepartment', label: 'Sub Department',  Icon: FolderTree },
  { key: 'team',          label: 'Team',            Icon: Users },
  { key: 'planning',      label: 'Planning',        Icon: CalendarDays },
]

// Caring Assistant (and Associate under Caring): no Caring Finance tab and no
// Operations tab (Nov 2026, user's call) — those stay with the Caring Director.
export function isCaringAssistantView(slug, userProfile) {
  return slug === 'caring' && isCaringAssistantOnly(userProfile)
}
const CARING_ASSISTANT_HIDDEN_TABS = ['finance', 'operations']
const CARING_ASSISTANT_OPS_CHILDREN = ['planning']

/** Hub tabs with the Caring Assistant's hidden ones removed. */
// Finance → Insights (year analysis) is the Founder's alone (Dec 2026, user's call).
const FOUNDER_ONLY_TABS = ['insights']
const isFounderProfile = (p) => p?.globalRole === 'FOUNDER' || p?.role === 'Founder'

export function filterTabsForUser(slug, tabs, userProfile) {
  const list = isFounderProfile(userProfile) ? tabs : tabs.filter((t) => !FOUNDER_ONLY_TABS.includes(t))
  return isCaringAssistantView(slug, userProfile) ? list.filter((t) => !CARING_ASSISTANT_HIDDEN_TABS.includes(t)) : list
}

export function getOperationsChildren(slug, userProfile = null) {
  if (isCaringAssistantView(slug, userProfile)) {
    return DEFAULT_OPS_CHILDREN.filter((c) => CARING_ASSISTANT_OPS_CHILDREN.includes(c.key))
  }
  // Media and D-Light have no Operations tab at all (see getDepartmentHubTabs) —
  // both manage Team + Sub-Departments from a top-level "Team" tab instead (Team
  // holds its own "+ Add Sub Department" modal, DepartmentHub.jsx), so this is
  // never called with slug 'media' or 'd-light'.
  if (slug === 'accounts') {
    return [...DEFAULT_OPS_CHILDREN, { key: 'addDepartments', label: 'Add Departments', Icon: Building2 }]
  }
  return DEFAULT_OPS_CHILDREN
}

// Finance sub-views — Expense, Budget, and Payout Request, regrouped out of
// Operations under their own tab. Drives the `financeSub` query param, mirroring
// how `opsSub` drives Operations' children above.
const DEFAULT_FINANCE_CHILDREN = [
  { key: 'expense', label: 'Expense',        Icon: CreditCard },
  { key: 'budget',  label: 'Budget',         Icon: Wallet },
  { key: 'payout',  label: 'Payout Request', Icon: Banknote },
]

function getFinanceChildren() {
  return DEFAULT_FINANCE_CHILDREN
}

// Tabs that link to a dedicated standalone route instead of `?tab=` on the generic hub.
function getTabPath(slug, tab) {
  if (tab === 'sunday')               return '/department/sunday-ministry/sunday'
  if (tab === 'sundayReport')         return '/department/sunday-ministry/sunday-report'
  if (tab === 'sundayReportsHistory') return '/department/sunday-ministry/reports'
  if (tab === 'sundayProgram')        return '/department/sunday-ministry/sunday-program'
  if (tab === 'sundayCrew')           return '/department/sunday-ministry/assign'
  return `/department/${slug}?tab=${encodeURIComponent(tab)}`
}

/**
 * Returns this department's subpages as `{ key, label, to, Icon, children? }`, in the
 * same order and with the same per-user visibility (e.g. Cell Leaders only see
 * shepherdCare/midweek/reports) that DepartmentTabBar used to render as pills.
 * `children` (only present on Operations) is a second grid of tiles the folder modal
 * drills into instead of navigating straight there.
 */
export function getDepartmentSubpages(slug, userProfile) {
  // First Lady is a single standalone page (/first-lady, via customPage), not the
  // generic tabbed hub — no subpages grid, so the dock/desktop nav tile navigates
  // straight there (same "no drill-down" treatment Worship Leader/Member get below).
  if (slug === 'first-lady') return []
  // Pre-Service-only users: the Sunday Ministry tile goes straight to Pre-Service
  // (getDepartmentNavPath) — every other Sunday Ministry tab is Director-only.
  if (slug === 'sunday-ministry' && isSundayMinistryPreServiceOnly(userProfile)) return []
  const allTabs = filterTabsForUser(slug, getDepartmentHubTabs(slug), userProfile)
  const tabs = slug === 'cell'
    ? visibleCellTabs(userProfile).filter((t) => allTabs.includes(t))
    // Worship Leader/Member: no picker grid at all — DepartmentDock navigates straight
    // to the department, and DepartmentWorship.jsx's own default-tab logic lands them
    // on Upcoming Worship. Director/Founder/Admin still get the full grid.
    : slug === 'worship' && shouldBypassWorshipGrid(userProfile)
    ? []
    : slug === 'worship'
    ? getAllowedWorshipTabs(userProfile, allTabs)
    : allTabs
  return tabs.map((tab) => {
    const base = {
      key: tab,
      // Labeled "Upcoming Sunday" like every other department's same tab (not "Upcoming
      // Worship" — that name is reserved for the distinct My Workspace widget/page that
      // answers "am I serving this week", so the two don't read as duplicates of
      // each other). This tile routes to the shared setlist/assigned-songs planning
      // view for the coming Sunday, same page every department's Upcoming Sunday tile
      // opens, just scoped to Worship's own tab set.
      // SP Office's home tab is the office secretary's Control Center (spoffice/ControlCenter.jsx).
      label: slug === 'sp-office' && tab === 'summary' ? 'Control Center' : getTabLabel(tab),
      to: getTabPath(slug, tab),
      Icon: slug === 'sp-office' && tab === 'summary' ? getTabIcon('controlCenter') : getTabIcon(tab),
    }
    if (tab === 'operations') {
      return {
        ...base,
        children: getOperationsChildren(slug, userProfile).map((c) => ({
          ...c,
          to: `/department/${slug}?tab=operations&opsSub=${encodeURIComponent(c.key)}`,
        })),
      }
    }
    // Worship's Finance tile skips the Expense/Budget/Payout drill-down grid other
    // departments get — Expense is the page's own permanent base view there, with
    // Budget/Payout Request already reachable as icon buttons on that page's header
    // (see DepartmentWorship.jsx), so an intermediate 3-choice popup here would just
    // be a redundant extra tap in front of the same destination.
    if (tab === 'finance' && slug === 'worship') {
      return { ...base, to: `/department/worship?tab=finance&financeSub=expense` }
    }
    // Sec-Core's Finance tile is the same idea — a single unified page (Expense base
    // view + a Payout Request icon drawer, no Budget) instead of the generic
    // Expense/Budget/Payout drill-down grid.
    if (tab === 'finance' && slug === 'sec-core') {
      return { ...base, to: `/department/sec-core?tab=finance` }
    }
    if (tab === 'finance') {
      return {
        ...base,
        children: getFinanceChildren(slug).map((c) => ({
          ...c,
          to: `/department/${slug}?tab=finance&financeSub=${encodeURIComponent(c.key)}`,
        })),
      }
    }
    return base
  })
}

/**
 * True when `to` is a department hub path this dock can show a folder popover for
 * (i.e. it has subpages worth listing) rather than navigating straight there.
 */
export function isDepartmentPath(to) {
  return /^\/department\/[^/]+$/.test(String(to || ''))
}

/** Extract the `:slug` from a `/department/:slug` path, or null if it isn't one. */
export function slugFromDepartmentPath(to) {
  const m = /^\/department\/([^/]+)$/.exec(String(to || ''))
  return m ? m[1] : null
}
