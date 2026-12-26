import { useEffect, useState } from 'react'
import {
  getPCSEntryById, getCellGroups, getAllCellGroupMembers, requestBaptismCellSignoff, recordBaptismCellSignoffByStaff, interviewCoveredMessage,
  markBaptismApplicationSubmitted, extendBaptismApplicationLink, extendBaptismExam, assignBaptismExamSet, markBaptismExamPassed, markBaptismClassAttended,
  updateApplication, syncApplicationToProfile, saveCaringEvent, setCaringEventStatus, markBaptismCertificateIssued,
} from '../../services/firestore'
import { findPcsCellMember } from '../../utils/pcsEngagement'
import { baptismExamResult } from '../../utils/baptismProgress'
import { examErrorText } from '../../constants/baptismExam'
import { getMemberDisplayName } from '../../utils/displayName'
import { baptismCertificateForApplication } from '../../utils/baptismCertificateData'
import BaptismExamReview from '../caring/BaptismExamReview'
import BaptismDocumentation from '../caring/BaptismDocumentation'
import BaptismCertificateDetailsModal from '../caring/BaptismCertificateDetailsModal'
import BaptismCertificatePreview from '../caring/BaptismCertificatePreview'
import { eventForApplication } from '../../utils/pastoralApplications'
import { applicationName } from '../../utils/applicationProgress'
import { baptismSerialStart, sameEventPerson } from '../../constants/caringEvents'

const fmtD = (d) => {
  const dt = d instanceof Date ? d : typeof d?.toDate === 'function' ? d.toDate() : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}
const tenDigits = (p) => String(p || '').replace(/\D/g, '').slice(-10)
const newKey = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

const BTN = 'inline-flex items-center justify-center min-h-[34px] px-3 rounded-lg text-xs font-bold disabled:opacity-50 whitespace-nowrap'
const PRIMARY = `${BTN} bg-indigo-600 text-white hover:bg-indigo-700`
const GREEN = `${BTN} bg-emerald-600 text-white hover:bg-emerald-700`
const WA = `${BTN} bg-green-600 text-white hover:bg-green-700`
const GHOST = `${BTN} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`
const SELECT = 'min-w-0 flex-1 sm:flex-none sm:w-64 min-h-[34px] px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-800'

/** Copy a link; falls back to a prompt where the clipboard is blocked. */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true } catch { window.prompt('Copy this link:', text); return false }
}

/**
 * Inline controls for a Baptism application's CURRENT stage, shown inside the
 * expanded row of My Workspace → Baptism Applications (the stage callout and next
 * to the current step) so Caring finishes a step without leaving the dashboard:
 *
 *   1 Baptism Application  → Send / Resend Application Link · Mark Submitted
 *   2 Verification         → Approve · Request Info (Approve held back from the Caring Assistant)
 *   3 Cell Leader Sign Off → cell selector + Assign & Notify Cell Leader · Sign Off / Approve
 *   4 Baptism Class        → Mark Class Attended (opens the exam)
 *   5 Confirmation (Exam)  → the applicant presses Proceed to Exam in their application
 *                            link → Approve Exam Start (binds a question set) · Approve &
 *                            Release Result · Allow Retake · Mark Exam Passed
 *   6 Baptism              → batch selector + Add to Batch, then Mark Completed / Baptised
 *                            (the batch is an internal grouping, not a stage)
 *   7 Documentation        → print + tick: application form, exam paper, government ID card;
 *                            then the file number → File in Records
 *   8 Generate Certificate Number → Enter Certificate Number (with parents, date of birth)
 *   9 Issue Certificate    → Print / Download Certificate · Mark Certificate Issued
 *
 * Everything writes straight to Firestore; the ribbon's live subscriptions move the
 * row to its next stage on their own. `rights` = { canAct, canDecide, by }.
 */
export default function BaptismStageActions({ app, cur, events = [], rights }) {
  const [pcs, setPcs] = useState(undefined) // undefined = loading, null = none
  const [cells, setCells] = useState(null) // [{ id, cellId, cellName, leader, leaderPersonId }]
  const [ownCellId, setOwnCellId] = useState('')
  const [cellPick, setCellPick] = useState('')
  const [eventPick, setEventPick] = useState('')
  const [infoOpen, setInfoOpen] = useState(false)
  const [infoNote, setInfoNote] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState(null) // { ok, text }
  const [certWindow, setCertWindow] = useState(null) // { kind: 'number' | 'preview', cert }
  const key = cur?.key || ''
  const by = rights?.by || ''

  useEffect(() => {
    let cancelled = false
    if (!app.pcsEntryId || !rights?.canAct) return undefined
    getPCSEntryById(app.pcsEntryId).then((e) => { if (!cancelled) setPcs(e || null) }).catch(() => { if (!cancelled) setPcs(null) })
    return () => { cancelled = true }
  }, [app.pcsEntryId, rights?.canAct])

  // Cells only for the Cell Leader stage: the candidate's own cell is preselected.
  useEffect(() => {
    if (key !== 'cellLeader' || !rights?.canAct || (app.pcsEntryId && pcs === undefined) || cells) return undefined
    let cancelled = false
    Promise.all([getCellGroups('Cell').catch(() => []), getAllCellGroupMembers().catch(() => [])]).then(([groups, members]) => {
      if (cancelled) return
      const list = groups
        .map((g) => ({ id: g.id, cellId: g.cellId || '', cellName: g.cellName || '', leader: g.leader || '', leaderPersonId: g.leaderPersonId || '' }))
        .sort((a, b) => a.cellName.localeCompare(b.cellName))
      const own = pcs ? findPcsCellMember(pcs, members) : null
      setCells(list)
      setOwnCellId(own?.cellId || '')
      setCellPick(own?.cellId || '')
    })
    return () => { cancelled = true }
  }, [key, pcs, cells, rights?.canAct, app.pcsEntryId])

  if (!cur || !rights?.canAct) return null

  const name = (pcs && getMemberDisplayName(pcs)) || applicationName('baptism', app)
  const officialName = pcs?.name || applicationName('baptism', app) // what records store
  const phone = tenDigits(app.prefill?.phone || app.applicant?.phone || pcs?.phone)

  const run = async (label, fn, okText) => {
    setBusy(label); setMsg(null)
    try {
      const out = await fn()
      if (okText) setMsg({ ok: true, text: typeof okText === 'function' ? okText(out) : okText })
    } catch (e) {
      console.error(`Baptism stage action (${label})`, e)
      setMsg({ ok: false, text: examErrorText(e) })
    }
    setBusy('')
  }

  // Send a link: WhatsApp when we have their number, else copy it.
  const sendLink = (link, message) => {
    if (phone.length === 10) window.open(`https://wa.me/91${phone}?text=${encodeURIComponent(`${message}\n${link}`)}`, '_blank', 'noopener,noreferrer')
    else copyText(link).then((ok) => setMsg({ ok: true, text: ok ? `No phone number on file. Link copied: send it to ${name}.` : 'Copy the link above and send it.' }))
  }
  const sendLabel = phone.length === 10 ? 'on WhatsApp' : '(copy)'

  let body = null

  if (key === 'application') {
    const link = `${window.location.origin}/baptism-apply?token=${app.id}`
    const expired = app.expiresAt instanceof Date && app.expiresAt < new Date()
    body = (
      <>
        <button type="button" disabled={!!busy} className={phone.length === 10 ? WA : PRIMARY}
          onClick={() => run('send', async () => {
            if (expired) await extendBaptismApplicationLink(app.id)
            sendLink(link, `Hi ${name}, please complete your Baptism Application here:`)
          }, expired ? 'Link re-opened for 30 days and sent.' : null)}>
          Send / Resend Application Link {sendLabel}
        </button>
        <button type="button" className={GHOST} onClick={() => copyText(link).then((ok) => ok && setMsg({ ok: true, text: 'Application link copied.' }))}>Copy link</button>
        <button type="button" disabled={!!busy} className={GHOST}
          onClick={() => window.confirm(`Mark ${name}'s application as submitted? Use this only when the form was filled on paper or in person.`)
            && run('submit', () => markBaptismApplicationSubmitted(app, { by }), 'Marked submitted. Next: Verification.')}>
          {busy === 'submit' ? 'Saving…' : 'Mark Submitted'}
        </button>
        {expired && <span className="text-[11px] text-red-600">Link expired {fmtD(app.expiresAt)}, sending re-opens it.</span>}
      </>
    )
  }

  if (key === 'cellLeader') {
    const req = app.cellLeaderRequest
    const awaiting = req?.status === 'Requested'
    const picked = cells?.find((c) => c.id === cellPick) || null
    body = (
      <>
        {cells === null ? <span className="text-[11px] text-slate-400">Loading cells…</span> : (
          <select value={cellPick} onChange={(e) => setCellPick(e.target.value)} className={SELECT} aria-label="Cell and cell leader to notify">
            <option value="">Choose a cell / cell leader…</option>
            {cells.map((c) => (
              <option key={c.id} value={c.id} disabled={!c.leader}>
                {c.cellName || 'Cell'} · {c.leader || 'no leader set'}{c.id === ownCellId ? ' (their cell)' : ''}
              </option>
            ))}
          </select>
        )}
        <button type="button" disabled={!!busy || !picked?.leader} className={PRIMARY}
          onClick={() => run('notify', () => requestBaptismCellSignoff(app, {
            candidateName: officialName, cellName: picked.cellName,
            cellGroup: { id: picked.id, cellId: picked.cellId, cellName: picked.cellName },
            cellLeaderName: picked.leader, leaderPersonId: picked.leaderPersonId, phone, by,
          }), ({ account, autoCompleted }) => (autoCompleted ? interviewCoveredMessage(autoCompleted) : account
            ? `Sent to ${picked.leader}'s My Workspace.`
            : `Saved, but ${picked.leader} has no app account we could match, so tell them directly.`))}>
          {busy === 'notify' ? 'Notifying…' : awaiting || app.cellLeaderSignoff?.status === 'not_ready' ? 'Re-assign & Notify Cell Leader' : 'Assign & Notify Cell Leader'}
        </button>
        {awaiting && (
          <button type="button" disabled={!!busy} className={GREEN}
            onClick={() => window.confirm(`Record ${req.recipientName || req.cellLeaderName || 'the cell leader'}'s sign-off for ${name}? Do this only after they confirmed readiness to you. The Baptism Class comes next.`)
              && run('signoff', () => recordBaptismCellSignoffByStaff(app, { by }), 'Sign-off recorded. Next: Baptism Class.')}>
            {busy === 'signoff' ? 'Saving…' : 'Sign Off / Approve'}
          </button>
        )}
        {picked && ownCellId && picked.id !== ownCellId && (
          <span className="text-[11px] text-amber-700">Not their roster cell. This only changes who is asked to sign off.</span>
        )}
      </>
    )
  }

  if (key === 'exam') {
    // The exam runs inside the applicant's own Baptism Application link: they press
    // Proceed to Exam (examRequested), Caring approves the start (binds a question set),
    // the questions open there, and the released result shows there too.
    const link = `${window.location.origin}/baptism-apply?token=${app.id}`
    const exam = baptismExamResult(app)
    const closed = app.examOpenUntil instanceof Date && app.examOpenUntil < new Date()
    const started = !!app.examSet?.key
    const waiting = !!app.examRequested && !started
    const approveStart = (label, cls) => (
      <button type="button" disabled={!!busy} className={cls}
        onClick={() => (waiting || window.confirm(`Start ${name}'s exam now? They haven't pressed Proceed to Exam yet. The questions will open in their application link.`))
          && run('start', () => assignBaptismExamSet(app, { displayName: name, by }),
            `Exam started. ${name} can now answer the questions in their application link.`)}>
        {busy === 'start' ? 'Starting…' : label}
      </button>
    )
    const send = (
      <>
        <button type="button" disabled={!!busy} className={phone.length === 10 ? WA : PRIMARY}
          onClick={() => run('send', async () => {
            if (closed) await extendBaptismExam(app.id)
            sendLink(link, started
              ? `Hi ${name}, your Baptism Confirmation (Exam) is open. Please answer the questions here:`
              : `Hi ${name}, you can now take your Baptism Confirmation (Exam). Open your application and press Proceed to Exam:`)
          }, closed ? 'Link re-opened for 60 days.' : null)}>
          Send Application Link {sendLabel}
        </button>
        <button type="button" className={GHOST} onClick={() => copyText(link).then((ok) => ok && setMsg({ ok: true, text: 'Application link copied.' }))}>Copy link</button>
      </>
    )
    const markPassed = (
      <button type="button" disabled={!!busy} className={GHOST}
        onClick={() => window.confirm(`Mark ${name}'s exam as passed? (e.g. taken orally or on paper)`)
          && run('pass', () => markBaptismExamPassed(app, { by }), 'Exam marked passed. Next: add them to a baptism batch.')}>
        {busy === 'pass' ? 'Saving…' : 'Mark Exam Passed'}
      </button>
    )
    const note = (cls, text) => <span className={`w-full text-xs font-semibold ${cls}`}>{text}</span>
    body = exam?.pending || exam?.released ? (
      <>
        <BaptismExamReview app={app} name={name} by={by} />
        {exam.released && markPassed}
      </>
    ) : waiting ? (
      <>
        <span role="status" className="w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-900">
          Waiting for approval: {name} pressed Proceed to Exam{fmtD(app.examRequestedAt) ? ` on ${fmtD(app.examRequestedAt)}` : ''}.
        </span>
        {approveStart('Approve Exam Start', GREEN)}
        {markPassed}
      </>
    ) : started ? (
      <>
        {note('text-indigo-700', closed ? 'The exam link has expired. Sending it re-opens it for 60 days.' : exam?.retake ? `Re-examination ${exam.attempts} open (last ${exam.best.score}/${exam.best.total}). Waiting for ${name}'s answers.` : `Exam started${app.examStartApprovedBy ? ` (approved by ${app.examStartApprovedBy})` : ''}. Waiting for ${name}'s answers.`)}
        {send}
        {markPassed}
      </>
    ) : (
      <>
        {note('text-slate-600', `Waiting for ${name} to press Proceed to Exam in their application link.`)}
        {send}
        {approveStart('Start Exam Now', GHOST)}
        {markPassed}
      </>
    )
  }

  if (key === 'approval') {
    body = (
      <>
        {rights.canDecide ? (
          <button type="button" disabled={!!busy} className={GREEN}
            onClick={() => run('approve', async () => {
              await updateApplication('baptism', app.id, { status: 'approved', decidedBy: by, decidedAt: new Date() })
              await syncApplicationToProfile('baptism', app, by).catch(() => {})
            }, 'Verified. Next: Cell Leader Sign Off.')}>
            {busy === 'approve' ? 'Saving…' : 'Approve / Verify'}
          </button>
        ) : (
          <span className={`${BTN} bg-amber-50 border border-amber-200 text-amber-800`}>Awaiting Director&apos;s decision</span>
        )}
        <button type="button" disabled={!!busy} onClick={() => setInfoOpen((v) => !v)}
          className={`${BTN} border border-orange-200 bg-white text-orange-700 hover:bg-orange-50`}>Request Info</button>
        {infoOpen && (
          <div className="w-full flex flex-col sm:flex-row gap-2">
            <input value={infoNote} onChange={(e) => setInfoNote(e.target.value)} placeholder="What's missing? (kept on the office record)"
              className="min-w-0 flex-1 min-h-[34px] px-2 rounded-lg border border-slate-300 text-xs" />
            <button type="button" disabled={!!busy || !infoNote.trim()} className={`${BTN} bg-orange-500 text-white hover:bg-orange-600`}
              onClick={() => run('info', async () => {
                const prev = app.officeNotes ? `${app.officeNotes}\n` : ''
                await updateApplication('baptism', app.id, { status: 'info_requested', officeNotes: `${prev}Info requested: ${infoNote.trim()}`.trim() })
                setInfoOpen(false); setInfoNote('')
              }, 'Marked "more info requested".')}>
              {busy === 'info' ? 'Saving…' : 'Send request'}
            </button>
          </div>
        )}
      </>
    )
  }

  if (key === 'class') {
    body = (
      <button type="button" disabled={!!busy} className={GREEN}
        onClick={() => window.confirm(`Mark that ${name} attended the Baptism Class? This opens Stage 5, the exam, in their application link.`)
          && run('class', () => markBaptismClassAttended(app, { by }), 'Class marked attended. Next: they press Proceed to Exam in their application link.')}>
        {busy === 'class' ? 'Saving…' : 'Mark Class Attended'}
      </button>
    )
  }

  // Stage 6: the baptism batch is chosen here (internal grouping, not a stage),
  // then the batch is marked completed, which records everyone in it as Baptised.
  if (key === 'completed') {
    const linkedEv = eventForApplication(app, events)
    if (linkedEv) {
      const count = (linkedEv.participants || []).length
      body = (
        <button type="button" disabled={!!busy} className={GREEN}
          onClick={() => window.confirm(`Mark this baptism (${fmtD(linkedEv.date) || 'no date'}) as completed? All ${count} ${count === 1 ? 'person' : 'people'} in it will show as baptised.`)
            && run('complete', () => setCaringEventStatus(linkedEv.id, 'completed', by), 'Marked completed: baptised.')}>
          {busy === 'complete' ? 'Saving…' : 'Mark Completed / Baptised'}
        </button>
      )
    } else {
      const batches = events.filter((e) => e.type === 'baptism' && e.status !== 'completed')
        .sort((x, y) => String(x.date || '').localeCompare(String(y.date || '')))
      const ev = batches.find((e) => e.id === eventPick) || null
      body = batches.length === 0 ? (
        <span className="text-[11px] text-slate-500">No upcoming baptism yet. Create one in Caring → Events.</span>
      ) : (
        <>
          <select value={eventPick} onChange={(e) => setEventPick(e.target.value)} className={SELECT} aria-label="Baptism batch">
            <option value="">Choose the baptism batch…</option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>{fmtD(b.date) || 'no date'}{b.batchCode ? ` · ${b.batchCode}` : ''} · {(b.participants || []).length} people</option>
            ))}
          </select>
          <button type="button" disabled={!!busy || !ev} className={PRIMARY}
            onClick={() => run('link', async () => {
              // Continuous across batches: everyone on earlier batches + this batch's people + 1.
              const serialNo = baptismSerialStart(events, ev) + (ev.participants || []).length
              const person = pcs
                ? { pcsEntryId: pcs.id, visitorId: pcs.visitorId || '', personId: pcs.personId || '', name: pcs.name || '', membershipNumber: pcs.membershipNumber || '' }
                : { name: officialName }
              // Already on this batch (added from PCS earlier): link that row, never add a second one.
              const row = { ...person, applicationId: app.id }
              const at = (ev.participants || []).findIndex((p) => sameEventPerson(p, row))
              const participants = at >= 0
                ? ev.participants.map((p, i) => (i === at ? { ...p, applicationId: p.applicationId || app.id, pcsEntryId: p.pcsEntryId || row.pcsEntryId || '' } : p))
                : [...(ev.participants || []), { key: newKey(), ...row, serialNo }]
              await saveCaringEvent({ ...ev, participants }, { previous: ev, savedBy: by })
              await updateApplication('baptism', app.id, { status: 'approved', linkedEventId: ev.id, decidedBy: app.decidedBy || by, decidedAt: app.decidedAt || new Date() })
              await syncApplicationToProfile('baptism', app, by).catch(() => {})
            }, `Added to the baptism on ${fmtD(ev?.date) || 'the chosen date'}. Mark it completed once baptised.`)}>
            {busy === 'link' ? 'Saving…' : 'Add to Batch'}
          </button>
        </>
      )
    }
  }

  // Stages 7–9, after the baptism: the application stays in progress until the
  // certificate is issued.
  const openCert = (kind) => run('cert', async () => {
    setCertWindow({ kind, cert: await baptismCertificateForApplication(app, eventForApplication(app, events), officialName) })
  })
  if (key === 'certDocs') body = <BaptismDocumentation app={app} name={name} by={by} />
  if (key === 'certNumber') {
    body = (
      <button type="button" disabled={!!busy} className={PRIMARY} onClick={() => openCert('number')}>
        {busy === 'cert' ? 'Opening…' : 'Enter Certificate Number'}
      </button>
    )
  }
  if (key === 'certIssue') {
    body = (
      <>
        <button type="button" disabled={!!busy} className={GHOST} onClick={() => openCert('preview')}>
          {busy === 'cert' ? 'Opening…' : 'Print / Download Certificate'}
        </button>
        <button type="button" disabled={!!busy} className={GREEN}
          onClick={() => window.confirm(`Mark ${name}'s baptism certificate as issued? This completes their baptism application.`)
            && run('issue', () => markBaptismCertificateIssued(app, { by }), 'Certificate issued.')}>
          {busy === 'issue' ? 'Saving…' : 'Mark Certificate Issued'}
        </button>
      </>
    )
  }

  if (!body) return null
  return (
    <div className="space-y-1.5" onClick={(ev) => ev.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-2">{body}</div>
      {msg && <p className={`text-[11px] ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.ok ? '✔ ' : ''}{msg.text}</p>}
      {certWindow?.kind === 'preview' && <BaptismCertificatePreview certs={[certWindow.cert]} onClose={() => setCertWindow(null)} />}
      {certWindow?.kind === 'number' && (
        <BaptismCertificateDetailsModal certs={[certWindow.cert]} actionLabel="Save"
          onCancel={() => setCertWindow(null)}
          onSaved={() => {
            setMsg({ ok: true, text: 'Certificate number saved. Next: issue the certificate.' })
            setCertWindow(null)
          }} />
      )}
    </div>
  )
}
