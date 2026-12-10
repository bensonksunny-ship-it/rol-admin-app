import { Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import useActionNotifications from '../../hooks/useActionNotifications'
import Sidebar from './Sidebar'
import DesktopDepartmentNav from './DesktopDepartmentNav'
import DepartmentDock from '../workspace/DepartmentDock'
import PageAccessBar from '../access/PageAccessBar'

// ─── Main Layout ──────────────────────────────────────────────────────────────
// The sidebar is a permanent slim icon rail (~64px) at lg+ on every route, so
// content only ever needs to clear that width, not a full-width labeled sidebar.
// DepartmentDock is mobile's navigation dock (lg:hidden below the DesktopDepartmentNav
// breakpoint) — pb-24 / pb-[7rem] keeps mobile page content clear of it.
//
// Every page's content sits in one shared wide column here (w-full, capped at
// 1440px and centered, with padding that grows at sm/lg) — the one place this is
// set for it to apply app-wide, rather than each page declaring its own width.
// Dec 2026, user's call: pages should fill the desktop width next to the icon rail
// instead of a narrow max-w-5xl centre column, so standard pages no longer add their
// own narrow max-w-3xl/4xl/5xl wrappers. Candidate-facing forms (the public
// /…-apply pages) render outside this layout and keep their own focused width.
// The Accounts department (hub tabs plus its nested /entry sub-routes) drops the
// cap entirely and goes edge-to-edge, matched by path prefix.
//
// The action-notifications feed is subscribed to exactly once, here, and handed both
// to Sidebar (its mobile top bar now carries the bell/messages/board icons, moved up
// from My Workspace's greeting row) and to the routed page via Outlet context (My
// Workspace's own desktop-only header row still renders them) — one subscription
// instead of each consumer re-subscribing independently.
export default function MainLayout() {
  const { user, userProfile, isFounder } = useAuth()
  const { pathname } = useLocation()
  const {
    notifications, pendingApprovals, handleNotifAction, dismissNotification, addNotificationToTodo,
  } = useActionNotifications(userProfile, isFounder, user?.uid)
  const isAccountsFullWidth = pathname.startsWith('/department/accounts')

  return (
    <div className="min-h-screen">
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
          <div className={`w-full px-4 sm:px-6 lg:px-8 py-6 ${isAccountsFullWidth ? '' : 'max-w-[1440px] mx-auto'}`}>
            <PageAccessBar />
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
