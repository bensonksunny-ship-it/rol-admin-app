import { useEffect, useState } from 'react'
import { useOutletContext, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import WorkspaceHeader from '../components/workspace/WorkspaceHeader'
import EdenGardenGrid from '../components/workspace/EdenGardenGrid'
import FounderInsightsPanel from '../components/workspace/FounderInsightsPanel'
import WorshipWorkspaceWidget from '../components/workspace/WorshipWorkspaceWidget'
import BoardMeetingWorkspaceWidget from '../components/workspace/BoardMeetingWorkspaceWidget'
import ApprovalsCard from '../components/workspace/ApprovalsCard'
import MembershipPipelineWidget from '../components/caring/MembershipPipelineWidget'
import ApplicationsProgressWidget from '../components/workspace/ApplicationsProgressWidget'
import { getDepartmentRole, isSpOfficeOnly, isCaringAssistantOnly, isDepartmentDirectorInPositions, canMakeCaringDecisions } from '../utils/access'
import { membershipHoldRights } from '../utils/membershipPipeline'
import DeaconInterviewRibbon from '../components/workspace/DeaconInterviewRibbon'
import DeclarationRequestRibbon from '../components/workspace/DeclarationRequestRibbon'
import CellLeaderApprovalRibbon from '../components/workspace/CellLeaderApprovalRibbon'
import CellChangeApprovalRibbon from '../components/workspace/CellChangeApprovalRibbon'
import BaptismSignoffRibbon from '../components/workspace/BaptismSignoffRibbon'
import MarriageSignoffRibbon from '../components/workspace/MarriageSignoffRibbon'
import ExpenseDisputeRibbon from '../components/workspace/ExpenseDisputeRibbon'
import FinanceUnlockRequestRibbon from '../components/workspace/FinanceUnlockRequestRibbon'
import QuickActionsWidget from '../components/workspace/QuickActionsWidget'
import DepartmentAlertRibbons from '../components/workspace/DepartmentAlertRibbons'
import AccountsExpenseApprovalRibbon from '../components/finance/AccountsExpenseApprovalRibbon'
import TodoAlertRibbons from '../components/workspace/TodoAlertRibbons'
import ActionRequiredModal from '../components/workspace/ActionRequiredModal'
import ApplicationQuestionsLink from '../components/ApplicationQuestionsLink'
import { markWorkspaceLanding } from '../utils/autoPopupQueue'

function greeting(date = new Date()) {
  const h = date.getHours()
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

// Re-reads the local time every minute so a tab left open rolls over from
// "Good morning" to "Good afternoon" without a reload.
function useGreeting() {
  const [text, setText] = useState(() => greeting())
  useEffect(() => {
    const id = setInterval(() => setText(greeting()), 60 * 1000)
    return () => clearInterval(id)
  }, [])
  return text
}

// First name for "Welcome back, …": profile display name, then the profile/auth
// name, then the email's local part — "there" only when all of them are empty.
function firstNameOf(userProfile, user) {
  const full = [userProfile?.displayName, userProfile?.name, userProfile?.fullName, user?.displayName]
    .map((v) => String(v || '').trim()).find(Boolean)
  if (full) return full.split(/\s+/)[0]
  const local = String(userProfile?.email || user?.email || '').split('@')[0].replace(/[._\d]+/g, ' ').trim().split(/\s+/)[0]
  return local ? local[0].toUpperCase() + local.slice(1) : ''
}

// Universal landing page ('/') for every signed-in user — the single home base for
// someone who manages one or several departments/ministries. Department navigation
// lives in the global bottom dock (rendered once from MainLayout, not this page).
// On mobile, the bell/messages/board icons WorkspaceHeader renders now live inline in
// Sidebar's top bar (next to the logo/menu) instead of in the greeting row below — so
// this page only shows its own WorkspaceHeader copy at lg+ (`hidden lg:flex`), reading
// the same lifted notifications data via Outlet context (see MainLayout) rather than
// subscribing a second time.
//
// Visual language: the app's Inter sans-serif greeting (the earlier warm serif was
// dropped to match the rest of the dashboard) over the plain background, no boxed container around it — see the design review at
// /workspace-design-concepts for the other two directions this was chosen over.
// Previously this page (and ToDoListCard inside it) each had their own rounded/
// bordered wrapper, which nested a card inside a card; both were flattened to a
// single unified surface (ToDoListCard's own soft glass panel) with no outer box,
// so content rests directly on the page background instead.
// Once per browser session (and per page load, if sessionStorage is unavailable) —
// after that the office secretary can still open My Workspace normally.
const SP_OFFICE_LANDED_KEY = 'spOfficeLanded'
let spOfficeLandedThisLoad = false
// Per-type application ribbons on My Workspace (Membership = the pipeline widget).
const WORKSPACE_APPLICATION_RIBBONS = ['baptism', 'dedication', 'marriage']

export default function MyWorkspace() {
  const { user, userProfile, isFounder, isSeniorPastor, isCellDirector, canManageDepartment } = useAuth()
  // The office secretary (SP Office is his only position) opens on the SP Office
  // Control Center at sign-in instead of here.
  const navigate = useNavigate()
  // Start the auto-popup window (D-Light To-Do, Action Required) on landing — in the
  // state initializer, so it is set before the children's effects ask to open.
  useState(markWorkspaceLanding)
  const spOfficeOnly = isSpOfficeOnly(userProfile)
  useEffect(() => {
    if (!spOfficeOnly || spOfficeLandedThisLoad) return
    spOfficeLandedThisLoad = true
    try {
      if (sessionStorage.getItem(SP_OFFICE_LANDED_KEY)) return
      sessionStorage.setItem(SP_OFFICE_LANDED_KEY, '1')
    } catch { /* storage unavailable — the per-load flag above still applies */ }
    navigate('/department/sp-office', { replace: true })
  }, [spOfficeOnly, navigate])
  // Membership Onboarding Pipeline: Caring staff + Founder / Senior Pastor manage it;
  // the First Lady (anyone holding a First Lady department position) signs off the
  // pastoral-oversight stages — Membership Interview + Pastoral Approval; SP Office
  // (the secretary) follows it read-only. No one else sees it — not Cell Directors.
  const canCaring = isFounder || canManageDepartment('Caring')
  const canPastor = isFounder || isSeniorPastor
  const isFirstLady = (userProfile?.positions || []).some(p => p?.department === 'First Lady')
    || (userProfile?.departments || []).includes('First Lady')
  const isSpOffice = !!getDepartmentRole(userProfile, 'SP Office')
  const showPipeline = canCaring || canPastor || isFirstLady || isSpOffice
  // Withhold / Cancel Application on the Membership Onboarding Pipeline rows and on the
  // Baptism / Dedication / Marriage ribbons (same layout as the pipeline). Membership
  // has no ribbon of its own — the pipeline covers it.
  const holdRights = membershipHoldRights(userProfile, {
    isFounder, isSeniorPastor, canCaring, isCaringAssistantOnly: isCaringAssistantOnly(userProfile),
  })
  const by = userProfile?.displayName || userProfile?.email || ''
  // Founder, Caring staff, Caring Assistant, First Lady: the Baptism / Dedication /
  // Marriage ribbons. Approve / Reject / Link to event happen inside their rows — the
  // combined "Applications & Form Requests" card was removed (Nov 2026, user's call).
  const showApplications = isFounder || isFirstLady || canCaring
    || isDepartmentDirectorInPositions(userProfile, 'Caring') || isCaringAssistantOnly(userProfile)
  const applications = showApplications && (
    <>
      {/* canAct: inline stage actions in the ribbons (Caring staff incl. the Assistant);
          canDecide: Approve / Reject there — not the Caring Assistant. The id is the
          Action Required popup's "Approve or reject" scroll target. */}
      <div id="workspace-applications-review" className="scroll-mt-20">
      <ApplicationsProgressWidget only={WORKSPACE_APPLICATION_RIBBONS} rights={{
        ...holdRights, by,
        canAct: canCaring || isCaringAssistantOnly(userProfile),
        canDecide: isFounder || (canCaring && canMakeCaringDecisions(userProfile)),
        // Marriage pipeline: Pastoral Approval / Board (Senior Pastor), First Lady meet-up.
        canPastor, canFirstLady: isFirstLady,
      }} />
      </div>
      {/* Settings for the Cell Leader / Deacon review questions (renders only for editors). */}
      <ApplicationQuestionsLink />
    </>
  )
  const {
    notifications, handleNotifAction, dismissNotification,
  } = useOutletContext()
  const hello = useGreeting()
  const firstName = firstNameOf(userProfile, user)
  const ids = {
    uid: user?.uid || userProfile?.id || '',
    email: userProfile?.email || user?.email || '',
    myName: userProfile?.displayName || userProfile?.email || '',
  }
  // Notification / action ribbons, one below the other in a single column
  // (each renders nothing when it has nothing). Blue ones sit near the top; the
  // yellow ones go below the Membership Onboarding Pipeline (blue) widget.
  // The To-Do card is no longer shown.
  const ribbons = (
    <div className="flex flex-col gap-2 empty:hidden [&>*]:my-0">
      <DepartmentAlertRibbons />
      <CellLeaderApprovalRibbon {...ids} />
      {/* Cell Leader: sign a couple's marriage application (Marriage pipeline Stage 6). */}
      <MarriageSignoffRibbon {...ids} />
      <DeaconInterviewRibbon {...ids} />
      <DeclarationRequestRibbon {...ids} />
    </div>
  )
  // Yellow: Accounts expenses (Accounts team only), To-Do ribbons (cell
  // assignment inputs, PCS hand-offs, …), unlock requests, expense disputes.
  const yellowRibbons = (
    <div className="flex flex-col gap-2 empty:hidden [&>*]:my-0">
      {!isFounder && <AccountsExpenseApprovalRibbon />}
      {(isFounder || isCellDirector) && <CellChangeApprovalRibbon />}
      <TodoAlertRibbons />
      <FinanceUnlockRequestRibbon {...ids} />
      <ExpenseDisputeRibbon {...ids} />
    </div>
  )
  const pipeline = showPipeline && (
    <MembershipPipelineWidget
      canCaring={canCaring}
      canPastor={canPastor}
      canFirstLady={isFirstLady}
      canHold={holdRights.canHold}
      canCancel={holdRights.canCancel}
      by={by}
    />
  )

  return (
    <div className="w-full space-y-3 sm:space-y-6 pb-24 sm:pb-8">
      {/* "People Waiting for Your Action" popup — once per session when anything is pending. */}
      <ActionRequiredModal notifications={notifications} onNotifAction={handleNotifAction} />
      <div className="flex items-center justify-between gap-4 w-full">
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400">{hello}</p>
          <h1 className="font-sans text-xl sm:text-2xl font-bold tracking-tight leading-tight text-slate-900 dark:text-slate-50 truncate">
            {isFounder ? 'Eden Garden' : `Welcome back, ${firstName || 'there'}`}
          </h1>
        </div>
        <div className="hidden lg:flex flex-shrink-0">
          <WorkspaceHeader
            notifications={notifications}
            onNotifAction={handleNotifAction}
            onDismissNotification={dismissNotification}
          />
        </div>
      </div>

      {/* Department notification ribbons (same blue ribbons as each department page),
          each opening its alert in a popup: right under the welcome header on Eden
          Garden, and under the Quick Actions box everywhere else. */}
      {isFounder ? (
        // Eden Garden: metrics first, then every status / action ribbon in one stack
        // (Upcoming Worship → Membership Pipeline → other alerts), then departments.
        <>
          {ribbons}
          <FounderInsightsPanel />
          <div className="space-y-3">
            <WorshipWorkspaceWidget />
            {pipeline}
            {applications}
            {yellowRibbons}
            <ApprovalsCard />
            <BoardMeetingWorkspaceWidget />
          </div>
          <EdenGardenGrid />
        </>
      ) : (
        <>
          {/* Quick-action button row directly under the welcome header. */}
          <QuickActionsWidget />
          {ribbons}
          <WorshipWorkspaceWidget />
          <BoardMeetingWorkspaceWidget />
          {pipeline}
          {applications}
          {yellowRibbons}
        </>
      )}
    </div>
  )
}
