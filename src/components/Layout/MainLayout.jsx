import { Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import useActionNotifications from '../../hooks/useActionNotifications'
import Sidebar from './Sidebar'
import DesktopDepartmentNav from './DesktopDepartmentNav'
import DepartmentDock from '../workspace/DepartmentDock'
import PageAccessBar from '../access/PageAccessBar'
import SharedDocumentsSync from '../caring/SharedDocumentsSync'
import BaptismRollSync from '../caring/BaptismRollSync'
import ChristmasTheme from '../ChristmasTheme'
import PublishedEventsBanner from '../events/PublishedEventsBanner'
import { hasAccess } from '../../utils/access'

// ─── Main Layout ──────────────────────────────────────────────────────────────
// The sidebar is a permanent slim icon rail (~64px) at lg+ on every route, so
// content only ever needs to clear that width, not a full-width labeled sidebar.
// DepartmentDock is mobile's navigation dock (lg:hidden below the DesktopDepartmentNav
// breakpoint) — pb-24 / pb-[7rem] keeps mobile page content clear of it.
//
// Every page's content sits in one shared column here (w-full max-w-6xl, centered)
// — the one place this is set for it to apply app-wide, rather than each page
// declaring its own width. Dec 2026, user's call: wider than the old max-w-5xl
// column but not full-width (1440px was tried and dialled back), with breathing
// room on the sides; standard pages don't add their own narrow max-w-* wrappers. Candidate-facing forms (the public
// /…-apply pages) render outside this layout and keep their own focused width.
// The Accounts department (hub tabs plus its nested /entry sub-routes) drops the
// cap entirely and goes edge-to-edge, matched by path prefix.
//
// The action-notifications feed is subscribed to exactly once, here, and handed both
// to Sidebar (its mobile top bar now carries the bell/messages/board icons, moved up
// from My Workspace's greeting row) and to the routed page via Outlet context (My
// Workspace's own desktop-only header row still renders them) — one subscription
// instead of each consumer re-subscribing independently.
// Pages that render <PageAccessBar inline /> in their own compact header row, so the
// layout doesn't add it as a separate line above them.
const INLINE_ACCESS_BAR_ROUTES = ['/department/sunday-ministry/sunday']

export default function MainLayout() {
  const { user, userProfile, isFounder } = useAuth()
  const { pathname } = useLocation()
  const {
    notifications, pendingApprovals, handleNotifAction, dismissNotification, addNotificationToTodo,
  } = useActionNotifications(userProfile, isFounder, user?.uid)
  const isAccountsFullWidth = pathname.startsWith('/department/accounts')
  // Caring staff / Founder keep the member-level shared document vault in step.
  const syncSharedDocs = !!userProfile && (isFounder || hasAccess(userProfile, 'Caring'))

  return (
    <div className="min-h-screen">
      {syncSharedDocs && <SharedDocumentsSync />}
      {syncSharedDocs && <BaptismRollSync />}
      {/* Snow + Santa + festive accents while a published Christmas event has the theme on. */}
      <ChristmasTheme />
      <Sidebar
        notifications={notifications}
        onNotifAction={handleNotifAction}
        onDismissNotification={dismissNotification}
        onAddNotificationToTodo={addNotificationToTodo}
      />
      <main className="lg:ml-16 min-h-screen flex flex-col">
        <DesktopDepartmentNav />
        {/* pt- clears MobileHeader's fixed top bar, pb- clears DepartmentDock's floating
            button — both lg:hidden now, so both offsets zero out at lg: too. */}
        <div className="flex-1 pt-[calc(3rem_+_env(safe-area-inset-top,24px))] lg:pt-0 pb-[calc(7rem_+_env(safe-area-inset-bottom,0px))] lg:pb-0">
          <div className={`w-full px-2 sm:px-6 pt-4 lg:pt-2 pb-6 ${isAccountsFullWidth ? '' : 'max-w-6xl mx-auto'}`}>
            {!INLINE_ACCESS_BAR_ROUTES.includes(pathname) && <PageAccessBar />}
            {/* Published Event Program(s) from Event Management — every department and login, read-only, live. */}
            <PublishedEventsBanner className="mb-3" />
            <Outlet context={{ notifications, pendingApprovals, handleNotifAction, dismissNotification, addNotificationToTodo }} />
          </div>
        </div>
      </main>
      <DepartmentDock />
      {/* Fake iOS home-indicator bar — only rendered when the app is running
          installed/full-screen (the `standalone:` variant, see index.css), where
          there's no OS chrome left to hint at the bottom swipe-up gesture. It's
          purely decorative (pointer-events-none, full-width) so it never blocks
          that gesture or the FAB sitting just above it. */}
      <div className="hidden standalone:block fixed inset-x-0 bottom-0 z-40 pointer-events-none">
        <div className="w-32 h-1 bg-gray-300 dark:bg-gray-600 rounded-full mx-auto my-1.5" />
      </div>
    </div>
  )
}
