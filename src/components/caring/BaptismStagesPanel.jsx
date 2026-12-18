import { useEffect, useState } from 'react'
import { getAllCellGroupMembers, getCellGroups, requestBaptismCellSignoff, extendBaptismExam, assignBaptismExamSet, interviewCoveredMessage } from '../../services/firestore'
import { findPcsCellMember } from '../../utils/pcsEngagement'
import { baptismExamResult, baptismExamLink, baptismClassDone } from '../../utils/baptismProgress'
import { examSetLabel, examErrorText } from '../../constants/baptismExam'
import { getMemberDisplayName } from '../../utils/displayName'
import BaptismExamReview from './BaptismExamReview'
import BaptismStageTracker from './BaptismStageTracker'

const fmt = (d) => {
  const dt = d instanceof Date ? d : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''
}
const box = 'rounded-xl border border-slate-200 p-3 space-y-2'
const head = 'text-[10px] font-bold uppercase tracking-wider text-slate-500'

/**
 * Baptism Application modal (Caring), once the form is submitted: the 6-stage
 * tracker, Stage 3 "Notify Cell Leader" (ribbon on the leader's My Workspace) with
 * their answer, and the Stage 5 exam link + results (opens after the Baptism Class).
 */
export default function BaptismStagesPanel({ app, entry, by }) {
  const [cell, setCell] = useState(null) // { group, cellName, leader, leaderPersonId } | false
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    Promise.all([getAllCellGroupMembers().catch(() => []), getCellGroups('Cell').catch(() => [])]).then(([members, groups]) => {
      if (cancelled) return
      const own = findPcsCellMember(entry, members)
      const g = own ? groups.find((x) => x.id === own.cellId) : null
      setCell(g ? { group: { id: g.id, cellId: g.cellId || '', cellName: g.cellName || '' }, cellName: g.cellName || '', leader: g.leader || '', leaderPersonId: g.leaderPersonId || '' } : false)
    })
    return () => { cancelled = true }
  }, [entry.id]) // eslint-disable-line react-hooks/exhaustive-deps -- reload only when the candidate changes

  const signoff = app.cellLeaderSignoff
  const req = app.cellLeaderRequest
  const cellDone = signoff?.status === 'completed'
  const exam = baptismExamResult(app)
  const link = baptismExamLink(app)
  const name = getMemberDisplayName(entry)
  const examClosed = app.examOpenUntil && app.examOpenUntil < new Date()

  const notify = async () => {
    setBusy(true); setMsg('')
    try {
      const { account, autoCompleted } = await requestBaptismCellSignoff(app, {
        candidateName: entry.name || '', cellName: cell.cellName, cellGroup: cell.group, cellLeaderName: cell.leader,
        leaderPersonId: cell.leaderPersonId, phone: entry.phone || app.applicant?.phone || app.prefill?.phone || '', by,
      })
      setMsg(autoCompleted ? interviewCoveredMessage(autoCompleted) : account
        ? `✔ Sent to ${cell.leader}'s My Workspace.`
        : `Saved, but ${cell.leader} has no app account matching their email or name, so the request can't reach them. Please tell them directly.`)
    } catch (e) {
      console.error('requestBaptismCellSignoff', e)
      setMsg('Could not notify the cell leader. Please try again.')
    }
    setBusy(false)
  }

  // Approve Exam Start: binds a question set, and the questions open in their application link.
  const approveStart = async () => {
    if (!app.examRequested && !window.confirm(`Start ${name}'s exam now? They haven't pressed Proceed to Exam yet.`)) return
    setBusy(true); setMsg('')
    try {
      await assignBaptismExamSet(app, { displayName: name, by })
      setMsg(`✔ Exam started. ${name} can now answer the questions in their application link.`)
    } catch (e) { console.error('assignBaptismExamSet', e); setMsg(examErrorText(e)) }
    setBusy(false)
  }
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { window.prompt('Copy this link:', link) }
  }

  return (
    <div className="space-y-3">
      <BaptismStageTracker app={app} />

      {/* Stage 2 — Cell Leader sign-off */}
      <div className={box}>
        <p className={head}>Stage 3 · Cell Leader Sign Off</p>
        {cellDone ? (
          <p className="text-sm text-emerald-800">
            ✓ Ready — signed off by <b>{signoff.by || 'the cell leader'}</b>{signoff.at ? ` on ${fmt(signoff.at)}` : ''}.
            {signoff.notes && <span className="block text-xs text-slate-500 mt-1">“{signoff.notes}”</span>}
          </p>
        ) : !(app.status === 'approved' || app.linkedEventId) && !req?.status ? (
          <p className="text-xs text-slate-400">Opens once the application is verified (Stage 2).</p>
        ) : (
          <>
            {cell === null ? <p className="text-xs text-slate-400">Loading cell group…</p>
              : cell === false ? <p className="text-sm text-amber-700">{name} is not on any cell group roster.</p>
              : <p className="text-sm text-slate-700">Cell: <b>{cell.cellName || '—'}</b> · Leader: <b>{cell.leader || 'Not set'}</b></p>}
            {signoff?.status === 'not_ready' && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {signoff.by || 'Cell leader'} says not ready yet{signoff.at ? ` (${fmt(signoff.at)})` : ''}: “{signoff.notes}”
              </p>
            )}
            {req?.status === 'Requested' && (
              <p className="text-xs text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
                Waiting for {req.recipientName || req.cellLeaderName || 'the cell leader'} · sent {fmt(req.requestedAt)}
              </p>
            )}
            {cell && cell.leader && (
              <button type="button" disabled={busy} onClick={notify}
                className="w-full min-h-[40px] rounded-xl bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 disabled:opacity-50">
                {busy ? 'Notifying…' : req?.status === 'Requested' || signoff?.status === 'not_ready' ? '🔔 Re-send to Cell Leader' : '🔔 Notify Cell Leader'}
              </button>
            )}
          </>
        )}
      </div>

      {/* Stage 5 — Confirmation (Exam), after the Baptism Class */}
      <div className={box}>
        <p className={head}>Stage 5 · Confirmation (Exam)</p>
        {!baptismClassDone(app) && !exam ? (
          <p className="text-xs text-slate-400">Opens once the Baptism Class is marked attended.</p>
        ) : (
          <>
            {exam?.passed && (
              <p className="text-sm text-emerald-800">
                ✓ Passed{exam.manual ? ` · marked by ${exam.manual.by || 'Caring'}` : ` · ${exam.best.score}/${exam.best.total}`}
                {exam.passedAt ? ` · ${fmt(exam.passedAt)}` : ''}
              </p>
            )}
            <BaptismExamReview app={app} name={name} by={by} />
            {!exam?.passed && !exam?.pending && !exam?.released && (
              <>
                <p className="text-sm text-slate-600">
                  {exam?.retake ? `Re-examination ${exam.attempts} open (best so far ${exam.best.score}/${exam.best.total}). Not taken yet.` : exam ? `Not passed yet · best ${exam.best.score}/${exam.best.total}` : 'Not taken yet.'}
                  {app.examSet?.key ? ` ${examSetLabel(app.examSet.key)} is open in their application link.` : ''}
                </p>
                {!app.examSet?.key && (
                  <p className={`text-sm ${app.examRequested ? 'font-bold text-amber-800' : 'text-slate-600'}`}>
                    {app.examRequested
                      ? `Waiting for approval: ${name} pressed Proceed to Exam${fmt(app.examRequestedAt?.toDate?.() || app.examRequestedAt) ? ` on ${fmt(app.examRequestedAt?.toDate?.() || app.examRequestedAt)}` : ''}.`
                      : `Waiting for ${name} to press Proceed to Exam in their application link.`}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  {!app.examSet?.key && (
                    <button type="button" disabled={busy} onClick={approveStart}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-50 ${app.examRequested ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'border border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                      {busy ? 'Starting…' : app.examRequested ? 'Approve Exam Start' : 'Start Exam Now'}
                    </button>
                  )}
                  <button type="button" disabled={busy} onClick={copy} className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">{copied ? 'Copied ✓' : 'Copy application link'}</button>
                  <span className="text-[11px] text-slate-500">
                    {examClosed ? 'Link expired' : app.examOpenUntil ? `Open till ${fmt(app.examOpenUntil)}` : ''}
                  </span>
                  {examClosed && <button type="button" onClick={() => extendBaptismExam(app.id).catch(() => setMsg('Could not extend the exam link.'))} className="text-xs font-bold text-amber-700">Extend by 60 days</button>}
                </div>
              </>
            )}
          </>
        )}
      </div>
      {msg && <p className={`text-xs rounded-lg px-3 py-2 ${msg.startsWith('✔') ? 'text-emerald-800 bg-emerald-50 border border-emerald-200' : 'text-amber-800 bg-amber-50 border border-amber-200'}`}>{msg}</p>}
    </div>
  )
}
