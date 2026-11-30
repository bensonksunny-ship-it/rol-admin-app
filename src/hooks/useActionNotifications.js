import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  subscribePCSFillInvitationsByCellId, subscribeCellVisitorProposals, subscribeCellDlightConsultTasks,
  subscribeDismissedNotificationIds, dismissNotification as dismissNotificationDoc,
  subscribeNotificationTodoAdditionIds, markNotificationAddedToTodo, createTask,
  subscribeSundayLeaderAssignmentNotifications, subscribePCSRemovalNoticesByCellId,
  subscribePendingApprovals, getUserDirectoryNamesByEmail, subscribePendingDeptExpenseConfirmations,
  subscribeMyFinanceExpenseReminders, subscribeMyFinanceEntryUnlocks, subscribeExpenseFollowUps,
  subscribeApplicationsByStatus,
} from '../services/firestore'
import { formatDisplayDate } from '../utils/date'
import { isDepartmentDirectorInPositions, isDeptExpenseConfirmer, getDepartmentRole } from '../utils/access'
import { APPLICATION_TYPES, APPLICATION_TYPE_KEYS, needsOfficePrep } from '../utils/pastoralApplications'
import { DEPARTMENT_LIST } from '../constants/departments'
import { normalizeDepartmentName, FINANCE_ASSISTANT_LABEL } from '../constants/roles'
import { isCellDirectorInPositions } from '../utils/cellReportPermissions'

const CONSULT_RESPONSE_ID_PREFIX = 'consult_response:'

// Sender values are a mix of names and emails ('unknown' when nothing was recorded).
const cleanSender = (v) => {
  const t = String(v || '').trim()
  return t && t.toLowerCase() !== 'unknown' ? t : ''
}

// Shared by the bell's "tap to act" navigation and by "+ Add to To-Do" (which stamps
// the resolved URL onto the created task's `deepLink` field) so both paths — acting on
// the live notification and acting later from the To-Do List card — land on the exact
// same screen, with only one place that knows how each notification type resolves.
function buildNotificationDeepLink(n) {
  if (n.type === 'pcs_fill') {
    return '/department/cell?tab=shepherdCare&openFillInvite=' + (n.inviteId || '')
  }
  if (n.type === 'pcs_removed') {
    // ShepherdCareTab reads ?openPcsRemoval= and opens that member's card, where the
    // "Removed from PCS" tag and "Remove from Cell" action live.
    return '/department/cell?tab=shepherdCare&openPcsRemoval=' + encodeURIComponent(n.id || '')
  }
  if (n.type === 'visitor_proposal') {
    // Deep-link straight into the "Visitors from Cell Reports" row for this proposal
    // (DepartmentHub reads ?openVisitorProposalId=) instead of just the bare Visitor
    // Entry tab with that section collapsed.
    return `/department/d-light?tab=visitorEntry&openVisitorProposalId=${encodeURIComponent(n.id || '')}`
  }
  if (n.type === 'dlight_consult') {
    // Deep-link straight into the Respond modal: DepartmentHub reads
    // ?openConsultId= once the D-Light Hub's tasks have loaded (works whether
    // the user is already on the Hub or navigating there fresh).
    return `/department/d-light?tab=summary&openConsultId=${encodeURIComponent(n.id || '')}`
  }
  if (n.type === 'consult_response') {
    // Land on the Cell Hub's summary tab, where the Unassigned drawer (and the
    // recommendation shown against that person's row) live.
    return '/department/cell?tab=summary'
  }
  if (n.type === 'sunday_leader_assignment') {
    return '/department/sec-core?tab=sundayLeader'
  }
  if (n.type === 'application_review') {
    // SP Office → Applications Desk opens this application (ApplicationsDesk reads ?openApp=).
    return `/department/sp-office?tab=applications&openApp=${encodeURIComponent(n.appType + ':' + n.appId)}`
  }
  if (n.type === 'pcs_discard_approval') {
    // My Workspace's Approvals card reads ?approval= and scrolls to that request.
    return `/?approval=${encodeURIComponent(n.id || '')}`
  }
  if (n.type === 'expense_confirmation' || n.type === 'expense_reminder' || n.type === 'expense_unlock' || n.type === 'expense_followup') {
    // The department's Finance → Expense tab: DeptExpenseTab pins bills awaiting
    // confirmation (with Confirm / Reject) above everything else, and its
    // "Add Expense" is where a reminded department files its expenses.
    const dept = DEPARTMENT_LIST.find((d) => normalizeDepartmentName(d.name) === normalizeDepartmentName(n.department))
    return dept ? `/department/${dept.slug}?tab=finance&financeSub=expense` : null
  }
  return null
}

// Maps a bell notification's type onto the same taskType label used at the other
// createTask() call sites for that kind of action (see ToDoListCard.jsx's dedupe key),
// so a personal "+ Add to To-Do" copy of a notification merges into one row with any
// matching task rather than ever showing as a second entry for the same person.
function notificationTaskType(n) {
  if (n.type === 'sunday_leader_assignment') return `sundayLeaderAssignment:${n.date || ''}`
  return {
    pcs_fill: 'fillProfile',
    pcs_removed: 'reviewPcsRemoval',
    visitor_proposal: 'addToDLight',
    dlight_consult: 'cellAssignConsult',
    consult_response: 'cellAssignRecommendation',
    pcs_discard_approval: 'reviewPcsDiscard',
    application_review: 'prepareApplication',
    expense_confirmation: 'confirmDeptExpense',
    expense_reminder: 'fileDeptExpenses',
    expense_unlock: 'fileDeptExpenses',
    expense_followup: 'reviewDisputedExpense',
  }[n.type] || n.type || 'task'
}

// Single source of truth for the app's cross-department "pending action" feed —
// PCS fill requests, D-Light visitor proposals, D-Light consult requests, and Cell's
// consult responses. Shared by the sidebar bell dropdown and My Workspace's header bell
// so there is exactly one place that owns this data, its dismissal state, and its
// deep-link navigation, per the notification pipeline's "no third parallel implementation" rule.
export default function useActionNotifications(userProfile, isFounder, uid) {
  const navigate = useNavigate()
  const [fillNotifications, setFillNotifications] = useState([])
  const [visitorProposalNotifications, setVisitorProposalNotifications] = useState([])
  const [dlightConsultNotifications, setDlightConsultNotifications] = useState([])
  const [consultResponseNotifications, setConsultResponseNotifications] = useState([])
  const [sundayLeaderNotifications, setSundayLeaderNotifications] = useState([])
  const [pcsRemovalNotifications, setPcsRemovalNotifications] = useState([])
  const [approvalNotifications, setApprovalNotifications] = useState([])
  const [pendingApprovals, setPendingApprovals] = useState([])
  const [expenseConfirmNotifications, setExpenseConfirmNotifications] = useState([])
  const [expenseReminderNotifications, setExpenseReminderNotifications] = useState([])
  const [expenseUnlockNotifications, setExpenseUnlockNotifications] = useState([])
  const [expenseFollowUpNotifications, setExpenseFollowUpNotifications] = useState([])
  const [applicationReviewNotifications, setApplicationReviewNotifications] = useState([])
  const [dismissedIds, setDismissedIds] = useState(new Set())
  const [addedToTodoIds, setAddedToTodoIds] = useState(new Set())
  // Optimistic hide — set synchronously the instant Ignore/Add-to-Todo is clicked, so
  // the item and the bell badge count update on the same tick instead of waiting on the
  // dismissed_notifications write to round-trip and its onSnapshot listener to fire.
  // Rolled back if the underlying write actually fails.
  const [optimisticHiddenIds, setOptimisticHiddenIds] = useState(() => new Set())

  useEffect(() => {
    const cellId = userProfile?.cellGroupId || userProfile?.cellId
    if (!cellId) return
    return subscribePCSFillInvitationsByCellId(cellId, (invites) => {
      setFillNotifications(invites.map((inv) => ({
        id: inv.id,
        inviteId: inv.id,
        type: 'pcs_fill',
        personName: inv.personName || '',
        department: 'Cell',
        title: 'Profile Fill Request',
        body: `Fill profile for ${inv.personName || 'a member'}`,
        cellName: inv.cellName || '',
        from: cleanSender(inv.sentBy) || 'Caring',
        to: inv.cellLeaderName || (inv.cellName ? `${inv.cellName} Cell Leader` : 'Cell Leader'),
        sentAt: inv.sentAt,
        // Identity used both to dedupe To-Do rows for this person (ToDoListCard.jsx)
        // and, since it's the same field, to detect a re-sent invitation for someone
        // who already has one pending.
        personId: inv.visitorId || inv.pcsEntryId || '',
      })))
    })
  }, [userProfile?.cellGroupId, userProfile?.cellId])

  // Cell: Caring removed one of this leader's cell members from PCS. Same cellId
  // scoping as the fill requests above; resolved once "Remove from Cell" is used.
  useEffect(() => {
    const cellId = userProfile?.cellGroupId || userProfile?.cellId
    if (!cellId) { setPcsRemovalNotifications([]); return }
    return subscribePCSRemovalNoticesByCellId(cellId, (notices) => {
      setPcsRemovalNotifications(notices.filter((r) => r.status === 'pending').map((r) => ({
        id: r.id,
        type: 'pcs_removed',
        personName: r.personName || '',
        department: 'Cell',
        cellId: r.cellId,
        title: `Member Removed from PCS: ${r.personName || 'a member'}`,
        body: `${r.personName || 'A member'} has been removed from PCS due to continuous inactivity. Please review and update your Cell roster if needed.`,
        cellName: r.cellName || '',
        from: cleanSender(r.removedBy) || 'Caring',
        to: r.cellName ? `${r.cellName} Cell Leader` : 'Cell Leader',
        sentAt: r.createdAt,
        personId: r.visitorId || r.cellMemberId || '',
      })))
    })
  }, [userProfile?.cellGroupId, userProfile?.cellId])

  // D-Light: visitor proposals forwarded by Cell/Caring — surfaced so a D-Light user
  // doesn't have to already be on the Visitor Entry tab to know one arrived. Registering
  // a visitor is a D-Light Director decision (mirrors the Cell "Add to a cell group"
  // scoping) — a Coordinator/Leader in D-Light shouldn't have this in their feed.
  useEffect(() => {
    const canSeeDLight = isFounder || isDepartmentDirectorInPositions(userProfile, 'D Light')
    if (!canSeeDLight) return
    return subscribeCellVisitorProposals((proposals) => {
      setVisitorProposalNotifications(proposals.map((p) => ({
        id: p.id,
        type: 'visitor_proposal',
        personName: p.visitorName || '',
        department: 'D Light',
        title: 'New Visitor to Register',
        body: `${p.visitorName || 'Someone'} was flagged for D-Light registration`,
        cellName: p.cellName || p.sentByName || '',
        from: cleanSender(p.sentByName) || cleanSender(p.sentBy) || (p.cellName ? `${p.cellName} Cell` : 'Cell'),
        to: 'D-Light Director',
        sentAt: typeof p.createdAt?.toDate === 'function' ? p.createdAt.toDate() : p.createdAt,
        // Phone is the only stable identity cell_visitor_proposals carries — used for
        // To-Do dedupe (ToDoListCard.jsx), including merging with a PCS→D-Light forward
        // for the same person if both exist.
        personId: (p.phone || '').replace(/\s+/g, '') || p.visitorName || '',
      })))
    })
  }, [userProfile, isFounder])

  // D-Light: Cell Director consult requests ("Consult D Light Director") — the
  // recommendation D-Light sends back is a departmental position, so only the D-Light
  // Director fields it, same reasoning as the visitor-proposal scoping above.
  useEffect(() => {
    const canSeeDLight = isFounder || isDepartmentDirectorInPositions(userProfile, 'D Light')
    if (!canSeeDLight) return
    return subscribeCellDlightConsultTasks((consults) => {
      // Once D-Light has responded the consult is no longer pending on their side —
      // it lives on as the Cell-side consult_response below instead.
      setDlightConsultNotifications(consults.filter((t) => t.status !== 'Responded').map((t) => ({
        id: t.id,
        type: 'dlight_consult',
        personName: t.consultPersonName || '',
        department: 'D Light',
        title: 'Pending Consultation',
        body: `${t.consultPersonName || 'Someone'} needs a cell placement recommendation`,
        cellName: t.requestedBy || '',
        from: cleanSender(t.requestedBy) || cleanSender(t.createdBy) || 'Cell Director',
        to: 'D-Light Director',
        sentAt: typeof t.createdAt?.toDate === 'function' ? t.createdAt.toDate() : t.createdAt,
        // Used for To-Do dedupe (ToDoListCard.jsx) — same taskType as the underlying
        // cellAssignConsult task itself, so a personal "add to my to-do" copy of this
        // notification merges into one row with it instead of showing twice.
        consultPersonVisitorId: t.consultPersonVisitorId || '',
        consultPersonPhone: t.consultPersonPhone || '',
        personId: t.consultPersonVisitorId || t.consultPersonPhone || '',
      })))
    })
  }, [userProfile, isFounder])

  // Cell Placement Recommendations: D-Light's responses to Cell Director consult
  // requests, filtered to 'Responded' so it only fires once there's a recommendation.
  // Scoped to D-Light (and the Cell Director who asked and does the assigning) —
  // deliberately NOT the Founder (Nov 2026, user's call): it isn't a Founder action,
  // so it stays out of the Founder's bell and "People Waiting for Your Action" count.
  useEffect(() => {
    const canSeeRecommendations = isDepartmentDirectorInPositions(userProfile, 'D Light')
      || isCellDirectorInPositions(userProfile)
    if (!canSeeRecommendations) { setConsultResponseNotifications([]); return }
    return subscribeCellDlightConsultTasks((consults) => {
      setConsultResponseNotifications(
        consults
          .filter((t) => t.status === 'Responded')
          .map((t) => ({
            // Namespaced: the dlight_consult notification above is synthesized from
            // this same task doc, and sharing its id meant ignoring the pending
            // consult also silently hid the recommendation that arrived later (and
            // gave both cards the same React key for anyone seeing both feeds).
            id: `${CONSULT_RESPONSE_ID_PREFIX}${t.id}`,
            legacyId: t.id,
            consultTaskId: t.id,
            type: 'consult_response',
            personName: t.consultPersonName || '',
            department: 'Cell',
            title: 'D-Light Recommendation',
            body: `${t.consultPersonName || 'Someone'}: ${t.recommendation || 'D-Light responded to your request'}`,
            cellName: '',
            from: cleanSender(t.respondedBy) || 'D-Light Director',
            to: cleanSender(t.requestedBy) || 'Cell Director',
            sentAt: typeof t.respondedAt === 'string' ? new Date(t.respondedAt) : t.respondedAt,
            // Carried through onto the To-Do task (see addNotificationToTodo) so the
            // To-Do List card can offer one-tap "Assign to [recommended cell]" —
            // same fields CellDirectorCockpit's Unassigned drawer already uses.
            consultPersonName: t.consultPersonName || '',
            consultPersonPhone: t.consultPersonPhone || '',
            consultPersonVisitorId: t.consultPersonVisitorId || '',
            recommendation: t.recommendation || '',
            recommendedCellId: t.recommendedCellId || '',
            recommendedCellName: t.recommendedCellName || '',
            // Used for To-Do dedupe (ToDoListCard.jsx).
            personId: t.consultPersonVisitorId || t.consultPersonPhone || '',
          }))
      )
    })
  }, [userProfile, isFounder])

  // Sec-Core: a leader/co-leader assignment written to this uid via "Save Month
  // Schedule" (only created when the pool name resolves to an actual app account).
  useEffect(() => {
    if (!uid) { setSundayLeaderNotifications([]); return }
    return subscribeSundayLeaderAssignmentNotifications(uid, (docs) => {
      setSundayLeaderNotifications(docs.map((d) => ({
        id: d.id,
        type: 'sunday_leader_assignment',
        department: 'Sec-Core',
        title: d.role === 'coLeader' ? 'Assigned as Co-Leader' : 'Assigned as Sunday Leader',
        body: `You're scheduled for ${formatDisplayDate(d.date)}`,
        cellName: '',
        from: cleanSender(d.createdBy) || 'Sec-Core',
        to: d.name || 'You',
        sentAt: typeof d.createdAt?.toDate === 'function' ? d.createdAt.toDate() : d.createdAt,
        // Used for To-Do dedupe (ToDoListCard.jsx) — scoped per date so next month's
        // assignment isn't merged with this one.
        date: d.date || '',
        personId: uid,
      })))
    })
  }, [uid])

  // Founder: pending approval requests (PCS Discard). Drops out on its own once the
  // request is approved/rejected, since only status 'pending' is subscribed.
  // This is the app's only `approvals` listener — My Workspace's ApprovalsCard reads
  // `pendingApprovals` from here (via MainLayout's Outlet context) instead of opening
  // a second listener on the same query.
  useEffect(() => {
    if (!isFounder) { setApprovalNotifications([]); setPendingApprovals([]); return }
    return subscribePendingApprovals((rows) => {
      setPendingApprovals(rows)
      setApprovalNotifications(rows.filter((a) => a.type === 'pcs_discard').map((a) => ({
        id: a.id,
        type: 'pcs_discard_approval',
        personName: a.memberName || '',
        department: 'Caring',
        title: 'PCS Discard Request',
        body: `${a.requestedBy || 'Caring'} asks to discard ${a.memberName || 'a PCS profile'}${a.reason ? `: ${a.reason}` : ''}`,
        cellName: '',
        from: cleanSender(a.requestedBy) || 'Caring',
        to: 'Founder',
        sentAt: a.timestamp,
        personId: a.memberId || '',
      })))
    }, () => { setApprovalNotifications([]); setPendingApprovals([]) })
  }, [isFounder])

  // Department Directors/Coordinators: bills the Finance Assistant entered for their
  // department, awaiting confirmation. Drops out on its own once confirmed/rejected,
  // since only deptConfirmation 'pending' is subscribed. Only users holding some
  // Director/Coordinator position subscribe at all.
  const hasHeadPosition = (Array.isArray(userProfile?.positions) ? userProfile.positions : []).some((p) => {
    const role = String(p?.role || '').trim().toUpperCase()
    const pos = String(p?.position || '').trim().toLowerCase()
    return role === 'DIRECTOR' || role === 'COORDINATOR' || pos.startsWith('director') || pos === 'coordinator'
  })
  useEffect(() => {
    if (!hasHeadPosition) { setExpenseConfirmNotifications([]); return }
    return subscribePendingDeptExpenseConfirmations((rows) => {
      setExpenseConfirmNotifications(rows.filter((e) => isDeptExpenseConfirmer(userProfile, e.department)).map((e) => ({
        id: `expense_confirm:${e.id}`,
        type: 'expense_confirmation',
        department: e.department,
        title: 'Confirm Expense',
        body: `${FINANCE_ASSISTANT_LABEL} entered ₹${Number(e.amount || 0).toLocaleString('en-IN')}${e.item ? ` for ${e.item}` : ''}${e.date ? ` (${formatDisplayDate(e.date)})` : ''} — please confirm`,
        cellName: '',
        from: cleanSender(e.createdBy) || FINANCE_ASSISTANT_LABEL,
        to: e.department,
        sentAt: e.createdAt,
        personId: '',
      })))
    }, () => setExpenseConfirmNotifications([]))
  }, [userProfile, hasHeadPosition])

  // Finance Assistant → this user: "please file your department's expenses for
  // <month> before the 5th". Drops out once the department files an expense for
  // that month (DeptExpenseTab marks it resolved) or when ignored.
  useEffect(() => {
    if (!uid) { setExpenseReminderNotifications([]); return }
    return subscribeMyFinanceExpenseReminders(uid, (rows) => {
      setExpenseReminderNotifications(rows.map((r) => ({
        id: `expense_reminder:${r.id}`,
        type: 'expense_reminder',
        department: r.department,
        title: 'File Your Expenses',
        body: r.message || `Please file your ${r.department} expenses for ${r.monthLabel || r.month} before ${r.dueLabel || 'the 5th of next month'}.`,
        cellName: '',
        from: cleanSender(r.sentBy) || FINANCE_ASSISTANT_LABEL,
        to: r.toName || 'You',
        sentAt: r.sentAt,
        personId: uid,
        date: r.month || '',
      })))
    })
  }, [uid])

  // Department Directors/Coordinators: the Accounts Director is following up on a
  // bill their department disapproved. The id carries the follow-up count, so each
  // new follow-up shows again even if an earlier one was ignored. Drops out once
  // the department approves the bill or Accounts removes it (follow-up doc deleted).
  useEffect(() => {
    if (!hasHeadPosition) { setExpenseFollowUpNotifications([]); return }
    return subscribeExpenseFollowUps((byId) => {
      setExpenseFollowUpNotifications(Object.values(byId)
        .filter((f) => isDeptExpenseConfirmer(userProfile, f.department))
        .map((f) => ({
          id: `expense_followup:${f.id}:${f.count || 1}`,
          type: 'expense_followup',
          department: f.department,
          title: 'Disapproved Expense — Follow-up',
          body: `Accounts is following up on ₹${Number(f.amount || 0).toLocaleString('en-IN')}${f.item ? ` for ${f.item}` : ''} that ${f.department} disapproved — please approve it or reply.${f.lastNote ? ` “${f.lastNote}”` : ''}`,
          cellName: '',
          from: cleanSender(f.lastBy) || 'Accounts Director',
          to: f.department,
          sentAt: f.lastAt,
          personId: '',
        })))
    })
  }, [userProfile, hasHeadPosition])

  // Accounts Director unlocked a closed month's expense entry for this user. Drops
  // out when locked again or when ignored.
  useEffect(() => {
    if (!uid) { setExpenseUnlockNotifications([]); return }
    return subscribeMyFinanceEntryUnlocks(uid, (rows) => {
      setExpenseUnlockNotifications(rows.map((u) => ({
        id: `expense_unlock:${u.id}:${u.unlockedAt?.getTime?.() || ''}`,
        type: 'expense_unlock',
        department: u.department,
        title: 'Expense Entry Unlocked',
        body: `You can now enter ${u.department} expenses for ${u.monthLabel || u.month}.`,
        cellName: '',
        from: cleanSender(u.unlockedBy) || 'Accounts Director',
        to: u.toName || 'You',
        sentAt: u.unlockedAt,
        personId: uid,
        date: u.month || '',
      })))
    })
  }, [uid])

  // SP Office (the office secretary): every submitted Baptism / Membership / Marriage /
  // Dedication application not yet marked "Ready for approval" on the Applications
  // Desk. Drops out on its own once marked ready, sent back for info, or decided.
  // Gated on an actual SP Office position (not Founder's blanket access), so the
  // Founder's bell isn't filled with every application.
  const isSpOffice = !!getDepartmentRole(userProfile, 'SP Office')
  useEffect(() => {
    if (!isSpOffice) { setApplicationReviewNotifications([]); return }
    const byType = {}
    const publish = () => setApplicationReviewNotifications(APPLICATION_TYPE_KEYS.flatMap((type) => (byType[type] || []).filter(needsOfficePrep).map((app) => ({
      id: `application_review:${type}:${app.id}`,
      type: 'application_review',
      personName: APPLICATION_TYPES[type].title(app) || '',
      appType: type,
      appId: app.id,
      department: 'SP Office',
      title: `New ${APPLICATION_TYPES[type].label}`,
      body: `${APPLICATION_TYPES[type].title(app) || 'An applicant'} — prepare for approval`,
      cellName: '',
      from: APPLICATION_TYPES[type].title(app) || 'Applicant',
      to: 'SP Office',
      sentAt: app.submittedAt,
      personId: app.pcsEntryId || '',
    }))))
    const unsubs = APPLICATION_TYPE_KEYS.map((type) => subscribeApplicationsByStatus(type, ['submitted'],
      (list) => { byType[type] = list; publish() },
      () => { byType[type] = []; publish() }))
    return () => unsubs.forEach((u) => u())
  }, [isSpOffice])

  // Per-user "Ignore" state — hides an item from this feed everywhere it's rendered
  // without touching the underlying business record it was synthesized from.
  useEffect(() => {
    if (!uid) { setDismissedIds(new Set()); return }
    return subscribeDismissedNotificationIds(uid, setDismissedIds)
  }, [uid])

  // Per-user "already added to To-Do" state. Adding to the To-Do list also dismisses
  // the notification (below), so in practice this flag is only ever visible for the
  // instant between the task write and the dismissal round-tripping back down — it
  // exists mainly as a synchronous guard against double-submitting the same alert.
  useEffect(() => {
    if (!uid) { setAddedToTodoIds(new Set()); return }
    return subscribeNotificationTodoAdditionIds(uid, setAddedToTodoIds)
  }, [uid])

  // Final safety net, independent of which effect/subscription produced the item —
  // re-derives "should THIS signed-in user actually see this" from their live
  // userProfile/uid right before render, rather than trusting that whichever effect
  // above populated the array gated it correctly. This is what actually catches a
  // stale/incorrect item (e.g. a subscription left running past a role change, or a
  // future notification type added without its own gate) instead of only preventing
  // the initial subscribe — belt-and-suspenders on top of the per-effect canSeeX gates.
  const canSeeNotification = (n) => {
    if (isFounder) return true
    switch (n.type) {
      case 'pcs_fill':
      case 'pcs_removed': {
        const cellId = userProfile?.cellGroupId || userProfile?.cellId
        return !!cellId && (n.cellId ? n.cellId === cellId : true)
      }
      case 'visitor_proposal':
      case 'dlight_consult':
        return isDepartmentDirectorInPositions(userProfile, 'D Light')
      case 'consult_response':
        return isCellDirectorInPositions(userProfile)
      case 'sunday_leader_assignment':
        return !!uid && n.personId === uid
      case 'pcs_discard_approval':
        return false // Founder-only (handled above)
      case 'application_review':
        return isSpOffice
      case 'expense_reminder':
      case 'expense_unlock':
        return !!uid && n.personId === uid
      case 'expense_confirmation':
      case 'expense_followup':
        return isDeptExpenseConfirmer(userProfile, n.department)
      default:
        // Unrecognized type: fail closed rather than showing something no known rule
        // has vouched for.
        return false
    }
  }

  // legacyId: consult_response dismissals written before its id was namespaced are
  // still stored under the raw task id — keep honoring them so nothing already
  // ignored reappears.
  const isHidden = (n) =>
    dismissedIds.has(n.id) || optimisticHiddenIds.has(n.id) || (n.legacyId && dismissedIds.has(n.legacyId))

  // "From: … → For: …" — many senders are stored as emails; look their names up
  // once in user_directory (falls back to the part before the @).
  const [namesByEmail, setNamesByEmail] = useState({})
  const allRaw = [...fillNotifications, ...pcsRemovalNotifications, ...approvalNotifications, ...visitorProposalNotifications, ...dlightConsultNotifications, ...consultResponseNotifications, ...sundayLeaderNotifications, ...expenseConfirmNotifications, ...expenseReminderNotifications, ...expenseUnlockNotifications, ...expenseFollowUpNotifications, ...applicationReviewNotifications]
  const emailKey = Array.from(new Set(allRaw.flatMap((n) => [n.from, n.to]).filter((v) => String(v || '').includes('@')).map((v) => v.toLowerCase()))).sort().join(',')
  useEffect(() => {
    const missing = emailKey ? emailKey.split(',').filter((e) => !(e in namesByEmail)) : []
    if (!missing.length) return undefined
    let cancelled = false
    getUserDirectoryNamesByEmail(missing)
      .then((found) => { if (!cancelled) setNamesByEmail((prev) => ({ ...prev, ...Object.fromEntries(missing.map((e) => [e, found[e] || ''])) })) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [emailKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const personLabel = (v) => {
    const t = String(v || '')
    if (!t.includes('@')) return t
    return namesByEmail[t.toLowerCase()] || t.split('@')[0]
  }

  const notifications = useMemo(
    () => [...fillNotifications, ...pcsRemovalNotifications, ...approvalNotifications, ...visitorProposalNotifications, ...dlightConsultNotifications, ...consultResponseNotifications, ...sundayLeaderNotifications, ...expenseConfirmNotifications, ...expenseReminderNotifications, ...expenseUnlockNotifications, ...expenseFollowUpNotifications, ...applicationReviewNotifications]
      .filter((n) => !isHidden(n))
      .filter(canSeeNotification)
      .map((n) => ({ ...n, from: personLabel(n.from), to: personLabel(n.to), addedToTodo: addedToTodoIds.has(n.id) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fillNotifications, pcsRemovalNotifications, approvalNotifications, visitorProposalNotifications, dlightConsultNotifications, consultResponseNotifications, sundayLeaderNotifications, expenseConfirmNotifications, expenseReminderNotifications, expenseUnlockNotifications, expenseFollowUpNotifications, applicationReviewNotifications, dismissedIds, addedToTodoIds, optimisticHiddenIds, userProfile, isFounder, uid, namesByEmail]
  )

  const handleNotifAction = (n) => {
    const to = buildNotificationDeepLink(n)
    if (to) navigate(to)
  }

  const hideOptimistically = (id) => setOptimisticHiddenIds((prev) => new Set(prev).add(id))
  const unhideOptimistically = (id) => setOptimisticHiddenIds((prev) => {
    const next = new Set(prev)
    next.delete(id)
    return next
  })

  // Rolls back (and re-throws) on failure instead of swallowing the error — a caller
  // that awaits this now actually sees a permission-denied/offline/etc. failure
  // instead of the notification silently reappearing a moment after it looked gone.
  const dismissNotification = async (n) => {
    if (!uid || !n?.id) return
    hideOptimistically(n.id)
    try {
      await dismissNotificationDoc(uid, n.id)
    } catch (err) {
      unhideOptimistically(n.id)
      throw err
    }
  }

  // "+ Add to To-Do List" — writes straight into the same `tasks` collection My
  // Workspace's To-Do List subscribes to (live), tagged to this user via
  // assignedToUid, and stamps the notification's resolved deep link onto the task so
  // the To-Do List card can jump straight back to the right action modal/tab later.
  // Also dismisses the source notification (same as Ignore) so it doesn't linger in
  // the bell once it's been converted into a task — the addedToTodo flag still guards
  // against a duplicate task if this fires twice before the dismissal round-trips.
  const addNotificationToTodo = async (n) => {
    if (!uid || n.addedToTodo) return
    hideOptimistically(n.id)
    try {
      await createTask({
        taskTitle: n.body || n.title || 'Untitled',
        department: n.department || '',
        assignedToUid: uid,
        assignedPerson: userProfile?.displayName || userProfile?.email || '',
        priority: 'Medium',
        deadline: null,
        status: 'Pending',
        notes: n.title || '',
        sourceNotificationId: n.id,
        deepLink: buildNotificationDeepLink(n),
        personId: n.personId || '',
        taskType: notificationTaskType(n),
        // Cell-assignment recommendations get inline "Assign to [cell]" controls on
        // the To-Do List card (ToDoListCard.jsx) — sourceConsultTaskId lets it also
        // close out the original D-Light consult task once acted on.
        ...(n.type === 'consult_response' ? {
          cellAssignRecommendation: true,
          sourceConsultTaskId: n.consultTaskId,
          consultPersonName: n.consultPersonName || '',
          consultPersonPhone: n.consultPersonPhone || '',
          consultPersonVisitorId: n.consultPersonVisitorId || '',
          recommendation: n.recommendation || '',
          recommendedCellId: n.recommendedCellId || '',
          recommendedCellName: n.recommendedCellName || '',
        } : {}),
      })
      await markNotificationAddedToTodo(uid, n.id)
      await dismissNotificationDoc(uid, n.id)
    } catch (err) {
      unhideOptimistically(n.id)
      throw err
    }
  }

  return {
    notifications,
    pendingApprovals,
    dlightConsultCount: dlightConsultNotifications.filter((n) => !isHidden(n)).length,
    consultResponseCount: consultResponseNotifications.filter((n) => !isHidden(n)).length,
    handleNotifAction,
    dismissNotification,
    addNotificationToTodo,
  }
}
