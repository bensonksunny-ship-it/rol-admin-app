import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import {
  X, ChevronRight, UserPlus, Users, ClipboardCheck, FileText, Wallet, CalendarDays,
  CheckSquare, HeartHandshake, UserMinus, Compass, BellRing,
} from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import {
  subscribeTasksForDepartments, subscribeMyCellLeaderApprovals, subscribeApplicationsByStatus, getPCSEntryById,
} from '../../services/firestore'
import { getMemberDisplayName } from '../../utils/displayName'
import {
  TODO_KINDS, todoPersonOf, taskDeepLink, myTaskDepartmentNames, isTaskForViewer, isActiveTask, dedupeTasks,
} from '../../utils/todoTasks'
import { APPLICATION_TYPES, APPLICATION_TYPE_KEYS } from '../../utils/pastoralApplications'
import { canMakeCaringDecisions } from '../../utils/access'
import { CellLeaderInterviewModal } from './CellLeaderInterviewRibbon'
import { requestAutoPopup, cancelAutoPopup, releaseAutoPopup } from '../../utils/autoPopupQueue'

// Once per browser session per user (and per page load if sessionStorage is
// unavailable) — "Remind me later" just closes it until the next session.
const SHOWN_KEY = (uid) => `actionRequiredShown:${uid}`
const shownThisLoad = new Set()
// Let the live subscriptions settle before deciding there's something to show, and
// only pop up shortly after landing — never in the middle of someone's work.
const SETTLE_MS = 1500
const OPEN_WINDOW_MS = 20000
const POPUP_ID = 'actionRequired'

// Category = one bento card. Order here is the order on screen.
const CATEGORIES = {
  cellLeaderApproval: { label: 'Cell Leader Approval', icon: HeartHandshake, tone: 'sky' },
  applicationApproval: { label: 'Application Approval', icon: FileText, tone: 'violet' },
  cellAssignConsult: { label: 'Cell Assignment Inputs Pending', icon: Compass, tone: 'amber' },
  addToDLight: { label: 'Add to D-Light', icon: UserPlus, tone: 'emerald' },
  addToCellGroup: { label: 'Waiting for a Cell Group', icon: Users, tone: 'emerald' },
  cellRecommendation: { label: 'Cell Placement Recommendations', icon: Compass, tone: 'sky' },
  pcsFill: { label: 'Profile Fill Requests', icon: ClipboardCheck, tone: 'amber' },
  pcsRemoved: { label: 'Removed from PCS: Review Roster', icon: UserMinus, tone: 'rose' },
  pcsDiscard: { label: 'PCS Discard Approvals', icon: UserMinus, tone: 'rose' },
  applicationPrep: { label: 'Applications to Prepare', icon: FileText, tone: 'violet' },
  sundayLeader: { label: 'Sunday Leader Assignments', icon: CalendarDays, tone: 'sky' },
  expenses: { label: 'Expenses', icon: Wallet, tone: 'amber' },
  other: { label: 'Other To-Do Items', icon: CheckSquare, tone: 'slate' },
}

const TONES = {
  sky: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
  violet: 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
  amber: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  emerald: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  rose: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
  slate: 'bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300',
}

// Bell notification type → category (and the action wording on its row).
const NOTIF_CATEGORY = {
  visitor_proposal: ['addToDLight', 'Register as a D-Light visitor'],
  dlight_consult: ['cellAssignConsult', 'Give a cell placement recommendation'],
  consult_response: ['cellRecommendation', 'Assign to the recommended cell'],
  pcs_fill: ['pcsFill', 'Fill in their PCS profile'],
  pcs_removed: ['pcsRemoved', 'Review and update your cell roster'],
  pcs_discard_approval: ['pcsDiscard', 'Approve or reject the discard'],
  application_review: ['applicationPrep', 'Prepare for approval'],
  sunday_leader_assignment: ['sundayLeader', 'Confirm your Sunday'],
  expense_confirmation: ['expenses', 'Confirm the expense'],
  expense_reminder: ['expenses', 'File your expenses'],
  expense_unlock: ['expenses', 'Enter the unlocked expenses'],
  expense_followup: ['expenses', 'Approve or reply to Accounts'],
}

const TASK_ACTION = {
  cellAssignConsult: 'Give a cell placement recommendation',
  addToDLight: 'Add to D-Light',
  addToCellGroup: 'Add to a cell group',
  other: 'Complete this To-Do',
}

const norm = (v) => String(v || '').trim().toLowerCase()

/**
 * My Workspace → "People Waiting for Your Action": opens once per session, right after
 * landing, when the signed-in user has anything pending — bell notifications (passed
 * in from MainLayout's single useActionNotifications feed), their To-Do tasks (same
 * scoping/dedupe as TodoAlertRibbons), Cell Leader Approval requests, and (for those
 * who decide them) submitted applications awaiting approval. Grouped into bento cards
 * by category; every row has "Act Now", which closes the popup and goes to that item.
 */
export default function ActionRequiredModal({ notifications = [], onNotifAction }) {
  const { user, userProfile, isFounder, canManageDepartment } = useAuth()
  const navigate = useNavigate()
  const uid = user?.uid || userProfile?.id || ''
  const email = userProfile?.email || user?.email || ''
  const myName = userProfile?.displayName || userProfile?.email || ''

  const [tasks, setTasks] = useState([])
  const [approvals, setApprovals] = useState([])
  const [apps, setApps] = useState({})
  const [open, setOpen] = useState(false)
  const [reviewing, setReviewing] = useState(null) // Cell Leader Approval opened from here
  const mountedAt = useRef(Date.now())

  const myDepts = useMemo(() => myTaskDepartmentNames(userProfile), [userProfile])
  useEffect(
    () => subscribeTasksForDepartments(isFounder ? null : myDepts, setTasks),
    [isFounder, myDepts]
  )
  useEffect(() => subscribeMyCellLeaderApprovals({ uid, email }, setApprovals), [uid, email])

  // Approve / Reject is a Founder or Caring Director decision (not the Caring Assistant).
  const decidesApplications = isFounder || (canManageDepartment?.('Caring') && canMakeCaringDecisions(userProfile))
  useEffect(() => {
    if (!decidesApplications) { setApps({}); return undefined }
    const unsubs = APPLICATION_TYPE_KEYS.map((type) => subscribeApplicationsByStatus(type, ['submitted'],
      (list) => setApps((prev) => ({ ...prev, [type]: list })),
      () => setApps((prev) => ({ ...prev, [type]: [] }))))
    return () => unsubs.forEach((u) => u())
  }, [decidesApplications])

  // Application rows show each person's PCS Display Name (the forms carry the Official
  // Name). Looked up once per PCS profile; the form's name until it loads.
  const [pcsNames, setPcsNames] = useState({})
  const asked = useRef(new Set())
  useEffect(() => {
    const ids = APPLICATION_TYPE_KEYS.flatMap((type) => (apps[type] || [])
      .flatMap((a) => [a.pcsEntryId, a.pipeline?.facts?.partnerPcsEntryId]))
      .filter((id) => id && !asked.current.has(id))
    ids.forEach((id) => {
      asked.current.add(id)
      getPCSEntryById(id).then((e) => {
        const name = e ? getMemberDisplayName(e) : ''
        if (name) setPcsNames((m) => ({ ...m, [id]: name }))
      }).catch(() => {})
    })
  }, [apps])
  const appDisplayName = (type, app) => {
    const me = pcsNames[app.pcsEntryId]
    if (type === 'marriage') {
      const partner = pcsNames[app.pipeline?.facts?.partnerPcsEntryId]
      if (me && partner) return `${me} & ${partner}`
    } else if (me && type !== 'dedication') return me
    return APPLICATION_TYPES[type].title(app) || 'Applicant'
  }

  const groups = useMemo(() => {
    const byCat = {}
    const seen = new Set()
    const add = (cat, row) => {
      // The same person can arrive twice (e.g. a D-Light consult as both a bell
      // notification and a To-Do task) — one row per person per category.
      const key = row.name ? `${cat}|${norm(row.name)}` : `${cat}|#${row.key}`
      if (seen.has(key)) return
      seen.add(key)
      ;(byCat[cat] ||= []).push(row)
    }

    approvals.forEach((r) => add('cellLeaderApproval', {
      key: `cla:${r.id}`,
      name: r.candidateName || 'Membership applicant',
      context: r.candidateCell || '',
      action: 'Call and complete the membership check',
      act: () => setReviewing(r),
    }))

    APPLICATION_TYPE_KEYS.forEach((type) => (apps[type] || []).forEach((app) => add('applicationApproval', {
      key: `app:${type}:${app.id}`,
      name: appDisplayName(type, app),
      context: APPLICATION_TYPES[type].short,
      action: 'Approve or reject',
      act: () => document.getElementById('workspace-applications-review')?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    })))

    notifications.forEach((n) => {
      const [cat, action] = NOTIF_CATEGORY[n.type] || ['other', n.title]
      add(cat, {
        key: `n:${n.id}`,
        name: n.personName || n.title || 'Notification',
        context: [n.cellName, n.department].filter(Boolean).join(' · '),
        action: n.personName ? action : (n.body || action),
        act: () => onNotifAction?.(n),
      })
    })

    const openTasks = dedupeTasks(tasks.filter((t) => isActiveTask(t) && isTaskForViewer(t, { uid, isFounder, userProfile })))
    openTasks.forEach((t) => {
      const kind = TODO_KINDS.find((k) => k.match(t))
      const person = todoPersonOf(t)
      add(kind.key, {
        key: `t:${t.id}`,
        name: person || t.taskTitle || t.title || 'To-Do item',
        context: [t.cellName || t.recommendedCellName, t.department].filter(Boolean).join(' · '),
        action: person ? TASK_ACTION[kind.key] : (t.notes || TASK_ACTION[kind.key]),
        act: () => navigate(taskDeepLink(t) || kind.link),
      })
    })

    return Object.keys(CATEGORIES).filter((c) => byCat[c]?.length).map((c) => ({ cat: c, ...CATEGORIES[c], rows: byCat[c] }))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approvals, apps, pcsNames, notifications, tasks, uid, isFounder, userProfile, navigate, onNotifAction])

  const total = groups.reduce((n, g) => n + g.rows.length, 0)

  // Auto-open once the counts have been stable for SETTLE_MS (each change restarts
  // the timer), once per session — queued behind the D-Light To-Do popups
  // (utils/autoPopupQueue), which also limits it to just after landing.
  useEffect(() => {
    if (!uid || open || total === 0 || shownThisLoad.has(uid)) return undefined
    try { if (sessionStorage.getItem(SHOWN_KEY(uid))) return undefined } catch { /* fall back to per-load flag */ }
    const elapsed = Date.now() - mountedAt.current
    if (elapsed > OPEN_WINDOW_MS) return undefined
    const t = setTimeout(() => requestAutoPopup(POPUP_ID, 10, () => {
      shownThisLoad.add(uid)
      try { sessionStorage.setItem(SHOWN_KEY(uid), 1) } catch { /* per-load flag above still applies */ }
      setOpen(true)
    }), Math.max(0, SETTLE_MS - elapsed))
    return () => clearTimeout(t)
  }, [uid, total, open])
  useEffect(() => { if (!open) releaseAutoPopup(POPUP_ID) }, [open])
  useEffect(() => () => { cancelAutoPopup(POPUP_ID); releaseAutoPopup(POPUP_ID) }, [])

  const close = () => setOpen(false)
  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => { if (e.key === 'Escape' && !reviewing) setOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, reviewing])

  // Everything handled while it was open → nothing left to show.
  useEffect(() => { if (open && total === 0 && !reviewing) setOpen(false) }, [open, total, reviewing])

  const firstName = String(myName).split(/[\s@]/)[0]

  return (
    <>
      {open && !reviewing && createPortal(
        <div className="fixed inset-0 z-[90] bg-slate-900/50 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={close}>
          <div role="dialog" aria-modal="true" aria-labelledby="action-required-title"
            className="w-full sm:max-w-3xl max-h-[85vh] max-h-[85dvh] flex flex-col bg-slate-50 dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="flex-shrink-0 sticky top-0 z-10 flex items-start gap-3 px-5 py-4 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
              <span className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 flex items-center justify-center flex-shrink-0">
                <BellRing size={22} />
              </span>
              <div className="flex-1 min-w-0">
                <h2 id="action-required-title" className="font-bold text-lg text-slate-900 dark:text-slate-50 leading-tight flex items-center gap-2 flex-wrap">
                  People Waiting for Your Action
                  <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-500 text-white">{total}</span>
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {firstName ? `${firstName}, ` : ''}{total === 1 ? 'one person needs' : `${total} items need`} you to act.
                </p>
              </div>
              <button type="button" onClick={close} aria-label="Close"
                className="w-9 h-9 rounded-full hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 flex items-center justify-center flex-shrink-0">
                <X size={18} />
              </button>
            </div>

            {/* Bento grid of categories. The scroll box and the grid are separate
                elements: a grid that is itself the flex-1 scroll box gets squeezed to the
                box's height, and a tall card (e.g. 10 Application Approvals) then spills
                under the cards below it. */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              {groups.map((g) => {
                const Icon = g.icon
                return (
                  <section key={g.cat}
                    className={`rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm min-w-0 h-auto ${g.rows.length > 3 ? 'md:col-span-2' : ''}`}>
                    <header className="flex items-center gap-2 px-4 py-3 rounded-t-2xl border-b border-slate-100 dark:border-slate-700">
                      <span className={`w-8 h-8 rounded-xl flex items-center justify-center flex-shrink-0 ${TONES[g.tone]}`}><Icon size={16} /></span>
                      <h3 className="flex-1 min-w-0 text-sm font-bold text-slate-800 dark:text-slate-100 truncate">{g.label}</h3>
                      <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${TONES[g.tone]}`}>{g.rows.length}</span>
                    </header>
                    <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                      {g.rows.map((row) => (
                        <li key={row.key} className="flex items-center gap-3 px-4 py-2.5 min-w-0">
                          <span className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-black flex-shrink-0 ${TONES[g.tone]}`}>
                            {(row.name || '?').trim()[0]?.toUpperCase() || '?'}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold text-slate-900 dark:text-slate-50 truncate">{row.name}</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate"
                              title={[row.context, row.action].filter(Boolean).join(' · ')}>
                              {row.context && <span className="font-medium text-slate-600 dark:text-slate-300">{row.context} · </span>}
                              {row.action}
                            </p>
                          </div>
                          <button type="button"
                            onClick={() => { if (g.cat !== 'cellLeaderApproval') close(); row.act() }}
                            className="flex-shrink-0 inline-flex items-center gap-1 min-h-[36px] px-3 rounded-lg bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 text-xs font-bold hover:opacity-90 whitespace-nowrap">
                            Act Now <ChevronRight size={14} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              })}
            </div>
            </div>

            {/* Footer */}
            <div className="flex-shrink-0 sticky bottom-0 z-10 px-5 py-3 bg-white dark:bg-slate-800 border-t border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3">
              <p className="text-[11px] text-slate-400 hidden sm:block">This shows once per session. Everything here is also in your ribbons and bell.</p>
              <button type="button" onClick={close}
                className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl border border-slate-300 dark:border-slate-600 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700">
                Remind Me Later
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
      {reviewing && (
        // The unified Cell Leader Interview (pulls in the person's other pending requests too).
        <CellLeaderInterviewModal group={[reviewing]} myName={myName} uid={uid} email={email} onClose={() => setReviewing(null)} />
      )}
    </>
  )
}
