import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Search } from 'lucide-react'
import { deaconStatusOf } from '../../utils/deaconOffice'

/**
 * Caring → Summary: every card on the summary page opens this one breakdown pop-up
 * (max-w-3xl, rounded-2xl, frosted white, × / click-outside / Escape to close), so
 * the details can be looked at — and tasks completed — without leaving the tab.
 *
 * kind: 'expense' | 'pcs' | 'members' | 'leaders' | 'tasks' | 'planning' | 'summary'
 */

const toDate = (d) => (d instanceof Date ? d : d?.toDate ? d.toDate() : d ? new Date(d) : null)
const fmtDate = (d) => {
  const dt = toDate(d)
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}
const inr = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN')}`
const taskTitleOf = (t) => t.taskTitle || t.title || t.task || t.consultPersonName || 'Task'
const initial = (name) => (String(name || '?').trim()[0] || '?').toUpperCase()

export function SummaryModalShell({ title, subtitle, onClose, footer, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-slate-900/40 flex items-end sm:items-center justify-center p-0 sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={title}
        className="w-full max-w-3xl max-h-[90dvh] sm:max-h-[85vh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white/95 backdrop-blur-md shadow-2xl border border-slate-200/80">
        <div className="flex items-start gap-3 px-5 sm:px-6 py-4 border-b border-slate-200/80 flex-shrink-0">
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-slate-900">{title}</h2>
            {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close"
            className="w-9 h-9 -mr-1 flex-shrink-0 rounded-full flex items-center justify-center text-2xl leading-none text-slate-400 hover:text-slate-700 hover:bg-slate-100">×</button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 sm:px-6 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 px-5 sm:px-6 py-3 border-t border-slate-200/80 flex-shrink-0">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}

const btn = 'min-h-[38px] px-4 rounded-xl text-xs font-bold transition-colors'
const btnPrimary = `${btn} bg-[#1e3a5f] text-white hover:bg-[#16304f]`
const btnGhost = `${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`
const Empty = ({ children }) => <p className="py-10 text-center text-sm text-slate-400">{children}</p>
const Stat = ({ label, value, tone = 'text-slate-800' }) => (
  <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2">
    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</p>
    <p className={`text-xl font-black tabular-nums ${tone}`}>{value}</p>
  </div>
)

/** A PCS person row; click opens their profile. */
function PersonRow({ e, onOpen, right }) {
  return (
    <li>
      <button type="button" onClick={() => onOpen(e)}
        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left hover:bg-slate-50 transition-colors">
        <span className={`w-8 h-8 rounded-full text-white text-sm font-bold flex items-center justify-center flex-shrink-0 ${e.membershipNumber ? 'bg-indigo-500' : 'bg-slate-400'}`}>{initial(e.displayName || e.name)}</span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold text-slate-800 truncate">{e.displayName || e.name || '—'}</span>
          <span className="block text-xs text-slate-500 truncate">
            {[e.membershipNumber ? `Member #${e.membershipNumber}` : 'Not a member', e.phone, e.year].filter(Boolean).join(' · ')}
          </span>
        </span>
        {right}
        <span className="text-slate-300 text-sm flex-shrink-0" aria-hidden="true">›</span>
      </button>
    </li>
  )
}

/** Searchable people list (PCS / Members). */
function PeopleList({ people, onOpen, filters = null, emptyText }) {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState(filters ? filters[0].key : '')
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    const f = filters?.find((x) => x.key === filter)
    return people
      .filter((e) => !f || f.match(e))
      .filter((e) => !s || [e.name, e.displayName, e.phone, e.membershipNumber].some((v) => String(v || '').toLowerCase().includes(s)))
      .sort((a, b) => String(a.displayName || a.name || '').localeCompare(String(b.displayName || b.name || '')))
  }, [people, q, filter, filters])
  return (
    <div className="space-y-3">
      <div className="relative">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone or member no."
          aria-label="Search people" className="w-full min-w-0 min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-sm" />
      </div>
      {filters && (
        <div className="flex flex-wrap gap-1.5">
          {filters.map((f) => {
            const n = people.filter(f.match).length
            return (
              <button key={f.key} type="button" onClick={() => setFilter(f.key)}
                className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${filter === f.key ? 'bg-[#1e3a5f] text-white border-[#1e3a5f]' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>
                {f.label} <span className="opacity-70">{n}</span>
              </button>
            )
          })}
        </div>
      )}
      <p className="text-[11px] text-slate-400">{shown.length} {shown.length === 1 ? 'person' : 'people'} · tap a name to open the profile</p>
      {shown.length ? (
        <ul className="divide-y divide-slate-100">
          {shown.map((e) => <PersonRow key={e.id} e={e} onOpen={onOpen} />)}
        </ul>
      ) : <Empty>{emptyText || 'No one matches.'}</Empty>}
    </div>
  )
}

/** Task rows with an inline ✓ Complete control. */
function TaskList({ tasks, onComplete, showDone = false }) {
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  if (!tasks.length) return <Empty>{showDone ? 'No completed tasks yet.' : 'No pending tasks. All caught up.'}</Empty>
  return (
    <>
      {err && <p className="mb-2 text-xs text-red-600">{err}</p>}
      <ul className="space-y-2">
        {tasks.map((t) => {
          const due = fmtDate(t.dueDate)
          return (
            <li key={t.id} className="flex items-start gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className={`text-sm font-semibold break-words ${showDone ? 'text-slate-500 line-through' : 'text-slate-800'}`}>{taskTitleOf(t)}</p>
                {t.notes && <p className="text-xs text-slate-600 mt-0.5 break-words">{t.notes}</p>}
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {[t.status, t.assignedTo && `for ${t.assignedTo}`, due && `due ${due}`, !due && fmtDate(t.createdAt) && `added ${fmtDate(t.createdAt)}`].filter(Boolean).join(' · ')}
                </p>
              </div>
              {!showDone && onComplete && (
                <button type="button" disabled={busy === t.id}
                  onClick={async () => {
                    setBusy(t.id); setErr('')
                    try { await onComplete(t) } catch (e) { setErr(e?.code === 'permission-denied' ? "You don't have permission to complete this task." : 'Could not complete the task. Please try again.') }
                    setBusy('')
                  }}
                  className="flex-shrink-0 min-h-[34px] px-3 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50">
                  {busy === t.id ? 'Saving…' : '✓ Complete'}
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}

export default function CaringSummaryModal({
  kind, onClose,
  pcsEntries = [], monthExpenses = [], expensesLoading = false, tasks = [], entries = [],
  onOpenProfile, onGoExpenses, onGoPcs, onGoPlanning, onCompleteTask,
}) {
  const [taskView, setTaskView] = useState('pending')
  const pending = tasks.filter((t) => t.status !== 'Completed')
  const completed = tasks.filter((t) => t.status === 'Completed')
  const members = pcsEntries.filter((e) => e.membershipNumber)
  const openAndClose = (e) => { onOpenProfile(e); onClose() }

  if (kind === 'expense') {
    const monthName = new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
    const rows = [...monthExpenses].sort((a, b) => (toDate(b.date)?.getTime() || 0) - (toDate(a.date)?.getTime() || 0))
    const total = rows.reduce((s, e) => s + (Number(e.amount) || 0), 0)
    return (
      <SummaryModalShell title="Total Expense (This Month)" subtitle={`Caring · ${monthName}`} onClose={onClose}
        footer={<><button type="button" onClick={onClose} className={btnGhost}>Close</button>
          {onGoExpenses && <button type="button" onClick={() => { onGoExpenses(); onClose() }} className={btnPrimary}>Open Expenses tab →</button>}</>}>
        <div className="grid grid-cols-2 gap-3 mb-4">
          <Stat label="Total" value={inr(total)} tone="text-rose-600" />
          <Stat label="Entries" value={rows.length} />
        </div>
        {expensesLoading ? <Empty>Loading…</Empty> : rows.length ? (
          <div className="overflow-x-auto rounded-xl border border-slate-200/80">
            <table className="w-full text-sm">
              <thead className="bg-slate-50/70 text-[10px] uppercase tracking-wider text-slate-500">
                <tr><th className="text-left px-3 py-2">Date</th><th className="text-left px-3 py-2">Item</th><th className="text-left px-3 py-2">Bill No.</th><th className="text-right px-3 py-2">Amount</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-600">{fmtDate(e.date)}</td>
                    <td className="px-3 py-2 text-slate-800 break-words">{e.item || e.description || '—'}</td>
                    <td className="px-3 py-2 text-slate-500">{e.billNo || '—'}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-800">{inr(e.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty>No Caring expenses entered this month.</Empty>}
      </SummaryModalShell>
    )
  }

  if (kind === 'pcs') {
    return (
      <SummaryModalShell title="People in PCS" subtitle={`${pcsEntries.length} in the Personal Caring System`} onClose={onClose}
        footer={<><button type="button" onClick={onClose} className={btnGhost}>Close</button>
          {onGoPcs && <button type="button" onClick={() => { onGoPcs(); onClose() }} className={btnPrimary}>Open PCS tab →</button>}</>}>
        <PeopleList people={pcsEntries} onOpen={openAndClose} emptyText="No one in PCS yet."
          filters={[
            { key: 'all', label: 'All', match: () => true },
            { key: 'members', label: 'Members', match: (e) => !!e.membershipNumber },
            { key: 'non', label: 'Not members', match: (e) => !e.membershipNumber },
            { key: 'year', label: `Added ${new Date().getFullYear()}`, match: (e) => e.year === new Date().getFullYear() },
          ]} />
      </SummaryModalShell>
    )
  }

  if (kind === 'members') {
    const pct = pcsEntries.length ? Math.round((members.length / pcsEntries.length) * 100) : 0
    return (
      <SummaryModalShell title="Members vs. not yet members" subtitle={`${pct}% of PCS are church members`} onClose={onClose}
        footer={<button type="button" onClick={onClose} className={btnGhost}>Close</button>}>
        <div className="grid grid-cols-3 gap-3 mb-4">
          <Stat label="Members" value={members.length} tone="text-emerald-600" />
          <Stat label="Not members" value={pcsEntries.length - members.length} tone="text-slate-700" />
          <Stat label="Conversion" value={`${pct}%`} tone="text-indigo-600" />
        </div>
        <PeopleList people={pcsEntries} onOpen={openAndClose}
          filters={[
            { key: 'members', label: 'Members', match: (e) => !!e.membershipNumber },
            { key: 'non', label: 'Not members', match: (e) => !e.membershipNumber },
          ]} />
      </SummaryModalShell>
    )
  }

  if (kind === 'leaders') {
    const leaders = pcsEntries.filter((e) => e.leadershipPosition)
    const deacons = pcsEntries.filter((e) => !e.leadershipPosition && deaconStatusOf(e.deaconOffice) === 'Active')
    const byRole = leaders.reduce((m, e) => { (m[e.leadershipPosition] ||= []).push(e); return m }, {})
    const badge = (text, cls) => <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border flex-shrink-0 ${cls}`}>{text}</span>
    return (
      <SummaryModalShell title="Leaders in PCS" subtitle="Cell Leaders, Ministry Heads, Deacons and other leadership positions" onClose={onClose}
        footer={<><button type="button" onClick={onClose} className={btnGhost}>Close</button>
          {onGoPcs && <button type="button" onClick={() => { onGoPcs(); onClose() }} className={btnPrimary}>Open PCS tab →</button>}</>}>
        {!leaders.length && !deacons.length ? (
          <div className="py-8 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-700">No leaders recorded in PCS yet.</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">Open a person's PCS profile, choose <span className="font-semibold">Edit Profile</span> and set their Leadership Position (or record a Deacon office). They'll show here.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {Object.entries(byRole).sort(([a], [b]) => a.localeCompare(b)).map(([role, list]) => (
              <section key={role} className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3">
                <p className="px-1 pb-1 text-[10px] font-bold uppercase tracking-wider text-violet-600">{role} · {list.length}</p>
                <ul>{list.map((e) => <PersonRow key={e.id} e={e} onOpen={openAndClose} right={badge(role, 'bg-violet-50 text-violet-700 border-violet-200')} />)}</ul>
              </section>
            ))}
            {deacons.length > 0 && (
              <section className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3">
                <p className="px-1 pb-1 text-[10px] font-bold uppercase tracking-wider text-indigo-700">Deacons · {deacons.length}</p>
                <ul>{deacons.map((e) => <PersonRow key={e.id} e={e} onOpen={openAndClose} right={badge('Deacon', 'bg-indigo-700 text-white border-indigo-700')} />)}</ul>
              </section>
            )}
          </div>
        )}
      </SummaryModalShell>
    )
  }

  if (kind === 'tasks' || kind === 'planning') {
    return (
      <SummaryModalShell title={kind === 'planning' ? 'Planning · Caring tasks' : 'Pending tasks'} subtitle={`${pending.length} pending · ${completed.length} completed`} onClose={onClose}
        footer={<><button type="button" onClick={onClose} className={btnGhost}>Close</button>
          {onGoPlanning && <button type="button" onClick={() => { onGoPlanning(); onClose() }} className={btnPrimary}>Open Planning →</button>}</>}>
        {kind === 'planning' && (
          <div className="flex gap-1.5 mb-3">
            {[['pending', `Pending ${pending.length}`], ['completed', `Completed ${completed.length}`]].map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTaskView(k)}
                className={`px-3 py-1 rounded-full text-xs font-semibold border ${taskView === k ? 'bg-[#1e3a5f] text-white border-[#1e3a5f]' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>{label}</button>
            ))}
          </div>
        )}
        {kind === 'planning' && taskView === 'completed'
          ? <TaskList tasks={completed} showDone />
          : <TaskList tasks={pending} onComplete={onCompleteTask} />}
      </SummaryModalShell>
    )
  }

  // 'summary': task totals + pending / completed lists + every recent report & entry.
  return (
    <SummaryModalShell title="Tasks & reports breakdown" subtitle="Caring department" onClose={onClose}
      footer={<><button type="button" onClick={onClose} className={btnGhost}>Close</button>
        {onGoPlanning && <button type="button" onClick={() => { onGoPlanning(); onClose() }} className={btnPrimary}>Open Planning →</button>}</>}>
      <div className="grid grid-cols-3 gap-3 mb-4">
        <Stat label="Total tasks" value={tasks.length} />
        <Stat label="Pending" value={pending.length} tone="text-amber-600" />
        <Stat label="Completed" value={completed.length} tone="text-emerald-600" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-slate-200/80 bg-white p-3 space-y-2 min-w-0">
          <div className="flex gap-1.5">
            {[['pending', `Pending ${pending.length}`], ['completed', `Completed ${completed.length}`]].map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTaskView(k)}
                className={`px-3 py-1 rounded-full text-xs font-semibold border ${taskView === k ? 'bg-[#1e3a5f] text-white border-[#1e3a5f]' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>{label}</button>
            ))}
          </div>
          {taskView === 'completed' ? <TaskList tasks={completed} showDone /> : <TaskList tasks={pending} onComplete={onCompleteTask} />}
        </section>
        <section className="rounded-2xl border border-slate-200/80 bg-white p-3 min-w-0">
          <p className="px-1 pb-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">Reports & entries · {entries.length}</p>
          {entries.length ? (
            <ul className="space-y-2">
              {entries.map((e, i) => (
                <li key={e.id || i} className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-sm">
                  <p className="text-xs font-semibold text-slate-500 capitalize">{e.period || e.type || 'Entry'}</p>
                  {e.notes && <p className="text-slate-800 mt-0.5 whitespace-pre-wrap break-words">{e.notes}</p>}
                  <p className="text-[11px] text-slate-400 mt-1">{[e.enteredBy, fmtDate(e.createdAt)].filter(Boolean).join(' · ')}</p>
                </li>
              ))}
            </ul>
          ) : <Empty>No entries yet.</Empty>}
        </section>
      </div>
    </SummaryModalShell>
  )
}
