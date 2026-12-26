import { useEffect, useState } from 'react'
import {
  getPCSEntryById, updateApplication, syncApplicationToProfile, saveCaringEvent, setCaringEventStatus,
} from '../../services/firestore'
import { APPLICATION_TYPES, eventForApplication } from '../../utils/pastoralApplications'
import { dedicationRowIndexFor } from '../../utils/applicationEventGate'

const fmtD = (d) => {
  const dt = d instanceof Date ? d : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}
const newKey = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const personFromEntry = (e) => ({ pcsEntryId: e.id, visitorId: e.visitorId || '', personId: e.personId || '', name: e.name || '', membershipNumber: e.membershipNumber || '' })

const BTN = 'inline-flex items-center justify-center min-h-[34px] px-3 rounded-lg text-xs font-bold disabled:opacity-50 whitespace-nowrap'
const PRIMARY = `${BTN} bg-indigo-600 text-white hover:bg-indigo-700`
const GREEN = `${BTN} bg-emerald-600 text-white hover:bg-emerald-700`
const SELECT = 'min-w-0 flex-1 sm:flex-none sm:w-64 min-h-[34px] px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-800'

/** The participant row an approved application adds to its Caring event (as the old review card did). */
function participantFor(type, app, pcs, serialNo) {
  if (type === 'dedication') {
    const hidden = app.isSurpriseName && !app.revealed
    return { key: newKey(), childName: hidden ? app.publicDisplayName : (app.childName || ''), riverKidsChildId: '', applicationId: app.id, isSurprise: hidden, parents: pcs ? [personFromEntry(pcs)] : [], serialNo }
  }
  if (type === 'marriage') {
    return { key: newKey(), ...(pcs ? personFromEntry(pcs) : { name: app.applicant?.legalFullName || '' }), spouse: { name: app.applicant?.partnerLegalFullName || '', pcsEntryId: '', visitorId: '', personId: '' }, applicationId: app.id, serialNo }
  }
  return { key: newKey(), ...(pcs ? personFromEntry(pcs) : { name: APPLICATION_TYPES[type].title(app) }), applicationId: app.id, serialNo }
}

/**
 * Inline controls for the CURRENT stage of a Baby Dedication / Marriage application,
 * inside its expanded row on My Workspace (same place as BaptismStageActions):
 *
 *   Approval  → Approve · Request Info · Reject (Approve / Reject held back from the Caring Assistant)
 *   Event     → event selector + Link to Event
 *   Completed → Mark Event Completed
 *
 * `rights` = { canAct, canDecide, by }.
 */
export default function EventStageActions({ type, app, cur, events = [], rights }) {
  const [pcs, setPcs] = useState(undefined)
  const [eventPick, setEventPick] = useState('')
  const [noteFor, setNoteFor] = useState(null) // null | 'info' | 'reject'
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState(null) // { ok, text }
  const key = cur?.key || ''
  const by = rights?.by || ''
  const t = APPLICATION_TYPES[type]

  useEffect(() => {
    let cancelled = false
    if (!app.pcsEntryId || !rights?.canAct) return undefined
    getPCSEntryById(app.pcsEntryId).then((e) => { if (!cancelled) setPcs(e || null) }).catch(() => { if (!cancelled) setPcs(null) })
    return () => { cancelled = true }
  }, [app.pcsEntryId, rights?.canAct])

  if (!cur || !rights?.canAct || !t) return null

  const run = async (label, fn, okText) => {
    setBusy(label); setMsg(null)
    try {
      await fn()
      if (okText) setMsg({ ok: true, text: okText })
    } catch (e) {
      console.error(`${type} stage action (${label})`, e)
      setMsg({ ok: false, text: e?.code === 'permission-denied' ? "You don't have permission for this step." : 'Could not save. Please try again.' })
    }
    setBusy('')
  }

  let body = null

  if (key === 'approval') {
    body = (
      <>
        {rights.canDecide ? (
          <button type="button" disabled={!!busy} className={GREEN}
            onClick={() => run('approve', async () => {
              await updateApplication(type, app.id, { status: 'approved', decidedBy: by, decidedAt: new Date() })
              await syncApplicationToProfile(type, app, by).catch(() => {})
            }, `Approved. Next: link it to a ${t.short.toLowerCase()} event.`)}>
            {busy === 'approve' ? 'Approving…' : 'Approve'}
          </button>
        ) : (
          <span className={`${BTN} bg-amber-50 border border-amber-200 text-amber-800`}>Awaiting Director&apos;s decision</span>
        )}
        <button type="button" disabled={!!busy} onClick={() => setNoteFor(noteFor === 'info' ? null : 'info')}
          className={`${BTN} border border-orange-200 bg-white text-orange-700 hover:bg-orange-50`}>Request Info</button>
        {rights.canDecide && (
          <button type="button" disabled={!!busy} onClick={() => setNoteFor(noteFor === 'reject' ? null : 'reject')}
            className={`${BTN} border border-red-200 bg-white text-red-700 hover:bg-red-50`}>Reject</button>
        )}
        {noteFor && (
          <div className="w-full flex flex-col sm:flex-row gap-2">
            <input value={note} onChange={(e) => setNote(e.target.value)}
              placeholder={noteFor === 'info' ? "What's missing? (kept on the office record)" : 'Reason (optional, kept on the office record)'}
              className="min-w-0 flex-1 min-h-[34px] px-2 rounded-lg border border-slate-300 text-xs" />
            <button type="button" disabled={!!busy || (noteFor === 'info' && !note.trim())}
              className={`${BTN} ${noteFor === 'info' ? 'bg-orange-500 hover:bg-orange-600' : 'bg-red-600 hover:bg-red-700'} text-white`}
              onClick={() => run(noteFor, async () => {
                const prev = app.officeNotes ? `${app.officeNotes}\n` : ''
                const line = noteFor === 'info' ? `Info requested: ${note.trim()}` : (note.trim() ? `Not approved: ${note.trim()}` : 'Not approved')
                await updateApplication(type, app.id, {
                  status: noteFor === 'info' ? 'info_requested' : 'rejected',
                  officeNotes: `${prev}${line}`.trim(),
                  ...(noteFor === 'reject' ? { decidedBy: by, decidedAt: new Date() } : {}),
                })
                setNoteFor(null); setNote('')
              }, noteFor === 'info' ? 'Marked "more info requested".' : 'Marked not approved.')}>
              {busy === noteFor ? 'Saving…' : noteFor === 'info' ? 'Send request' : 'Reject'}
            </button>
          </div>
        )}
      </>
    )
  }

  if (key === 'event') {
    const upcoming = events.filter((e) => e.type === t.eventType && e.status !== 'completed')
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    const ev = upcoming.find((e) => e.id === eventPick) || null
    body = upcoming.length === 0 ? (
      <span className="text-[11px] text-slate-500">No upcoming {t.short.toLowerCase()} event yet. Create one in Caring → Events.</span>
    ) : (
      <>
        <select value={eventPick} onChange={(e) => setEventPick(e.target.value)} className={SELECT} aria-label={`${t.short} event`}>
          <option value="">Choose a {t.short.toLowerCase()} event…</option>
          {upcoming.map((e) => (
            <option key={e.id} value={e.id}>{e.batchCode || 'Event'} · {fmtD(e.date) || 'no date'} · {(e.participants || []).length} on it</option>
          ))}
        </select>
        <button type="button" disabled={!!busy || !ev} className={PRIMARY}
          onClick={() => run('link', async () => {
            const serialNo = Math.max(0, ...(ev.participants || []).map((p) => Number(p.serialNo) || 0)) + 1
            const row = participantFor(type, app, pcs, serialNo)
            // The child is usually on the event already (it is added before the application
            // opens): link that row instead of adding the child a second time.
            const at = type === 'dedication' ? dedicationRowIndexFor(ev.participants, app) : -1
            const participants = at < 0 ? [...(ev.participants || []), row]
              : ev.participants.map((p, i) => (i !== at ? p : {
                ...p, applicationId: app.id, isSurprise: row.isSurprise,
                childName: row.isSurprise ? row.childName : (p.childName || row.childName),
                parents: p.parents?.length ? p.parents : row.parents,
              }))
            await saveCaringEvent({ ...ev, participants }, { previous: ev, savedBy: by })
            await updateApplication(type, app.id, { status: 'approved', linkedEventId: ev.id, decidedBy: app.decidedBy || by, decidedAt: app.decidedAt || new Date() })
            await syncApplicationToProfile(type, app, by).catch(() => {})
          }, `Linked to ${ev?.batchCode || 'the event'}.`)}>
          {busy === 'link' ? 'Linking…' : 'Link to Event'}
        </button>
      </>
    )
  }

  if (key === 'completed') {
    const ev = eventForApplication(app, events)
    body = ev && (
      <button type="button" disabled={!!busy} className={GREEN}
        onClick={() => window.confirm(`Mark ${ev.batchCode || `this ${t.short.toLowerCase()} event`} as completed? Everyone on it will show as done.`)
          && run('complete', () => setCaringEventStatus(ev.id, 'completed', by), 'Event marked completed.')}>
        {busy === 'complete' ? 'Saving…' : 'Mark Event Completed'}
      </button>
    )
  }

  if (!body) return null
  return (
    <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-2">{body}</div>
      {msg && <p className={`text-[11px] ${msg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{msg.ok ? '✔ ' : ''}{msg.text}</p>}
    </div>
  )
}
