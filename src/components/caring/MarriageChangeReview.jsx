import { useState } from 'react'
import { decideMarriageChangeRequest } from '../../services/firestore'
import { coupleNameFields } from '../../utils/marriageCouple'

// Marriage application → "Suggested changes": the applicant's Suggest Change
// requests, one card each with Accept / Reject (plus Accept All / Reject All).
// Accept writes the value to its record (decideMarriageChangeRequest: application,
// PCS Official Name / member profile, or the Marriage event) and logs it in that
// person's PCS Activity History; Reject only marks it. With 0 pending, Stage 3
// (Application) completes by itself (utils/marriagePipeline.js).
// Used by the Stage 3 window, the Marriage Application modal and Caring → Events.
// Shows names only, never internal ids.

const EVENT_FIELDS = ['marriageDate', 'marriagePlace', 'presidingChurch', 'solemnizationPastor']

const show = (v) => {
  const s = String(v ?? '').trim()
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s
}
const fmtAt = (v) => {
  const d = v ? new Date(v) : null
  return d && !isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}

/** Who a change is about: "Bride · Priya" / "Groom · …" / "Wedding details". */
function personFor(app, req) {
  const p = app?.prefill || {}
  const names = { applicant: p.applicantDisplayName || p.applicantName || '', partner: p.partnerDisplayName || p.partnerName || '' }
  const roleOf = (side) => (!p.applicantRole ? (side === 'applicant' ? 'Applicant' : 'Partner')
    : (side === 'applicant') === (p.applicantRole === 'bride') ? 'Bride' : 'Groom')
  if (EVENT_FIELDS.includes(req.field)) return 'Wedding details'
  const nameField = coupleNameFields(p).find((f) => f.key === req.field)
  const side = nameField ? nameField.side : /^partner[A-Z]/.test(req.field || '') ? 'partner' : 'applicant'
  return [roleOf(side), names[side]].filter(Boolean).join(' · ')
}

const STATUS = {
  pending: ['Pending review', 'bg-amber-100 text-amber-800 border-amber-200'],
  confirmed: ['Accepted', 'bg-emerald-100 text-emerald-700 border-emerald-200'],
  rejected: ['Rejected', 'bg-slate-100 text-slate-600 border-slate-200'],
}
const BTN = 'min-h-[34px] px-3 rounded-lg text-xs font-bold disabled:opacity-50'

export default function MarriageChangeReview({ app, canDecide = false, by = '', showDecided = true, className = '' }) {
  const [busy, setBusy] = useState('') // request id | 'all'
  const [msg, setMsg] = useState(null) // { ok, text }
  const list = Array.isArray(app?.changeRequests) ? app.changeRequests : []
  const pending = list.filter((r) => r.status === 'pending')
  const shown = showDecided ? list : pending
  if (!list.length) return null

  const decideMany = async (reqs, decision, key) => {
    setBusy(key); setMsg(null)
    const warnings = []
    let failed = 0
    for (const r of reqs) {
      try {
        const res = await decideMarriageChangeRequest(app.id, r.id, decision, by)
        warnings.push(...(res?.warnings || []))
      } catch (e) {
        console.error('decideMarriageChangeRequest', e)
        failed++
      }
    }
    const verb = decision === 'confirm' ? 'Accepted' : 'Rejected'
    setMsg(failed ? { ok: false, text: `${failed} could not be saved. Please try again.` }
      : warnings.length ? { ok: false, text: `${verb} on the application, but ${[...new Set(warnings)].join(' and ')} could not be updated. Please update it by hand.` }
      : { ok: true, text: reqs.length > 1 ? `${verb} ${reqs.length} changes.` : `${verb}.` })
    setBusy('')
  }

  return (
    <section className={`rounded-2xl border border-violet-200 bg-violet-50/50 p-3 space-y-3 ${className}`} onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-xs font-bold uppercase tracking-wider text-violet-800 flex-1 min-w-0">
          Suggested changes · {pending.length} pending review
        </h4>
        {canDecide && pending.length > 1 && (
          <>
            <button type="button" disabled={!!busy}
              onClick={() => window.confirm(`Accept all ${pending.length} suggested changes? Each is written to its record (PCS profile / Marriage event).`) && decideMany(pending, 'confirm', 'all')}
              className={`${BTN} bg-emerald-600 text-white hover:bg-emerald-700`}>{busy === 'all' ? 'Saving…' : 'Accept All'}</button>
            <button type="button" disabled={!!busy}
              onClick={() => window.confirm(`Reject all ${pending.length} suggested changes? Nothing will be changed.`) && decideMany(pending, 'reject', 'all')}
              className={`${BTN} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>Reject All</button>
          </>
        )}
      </div>
      {pending.length === 0 && (
        <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">All suggested changes reviewed — they no longer hold Stage 3 (Application) back.</p>
      )}
      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {shown.map((r) => {
          const [label, cls] = STATUS[r.status] || STATUS.pending
          return (
            <li key={r.id} className="min-w-0 rounded-xl bg-white border border-violet-100 px-3 py-2.5 space-y-1.5">
              <div className="flex flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-violet-700 truncate">{personFor(app, r)}</p>
                  <p className="text-sm font-bold text-slate-800">{r.label || 'Detail'}</p>
                </div>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${cls}`}>{label}</span>
              </div>
              <dl className="grid grid-cols-2 gap-2">
                <div className="min-w-0 rounded-lg bg-slate-50 border border-slate-100 px-2 py-1.5">
                  <dt className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Current</dt>
                  <dd className="text-sm text-slate-500 break-words">{show(r.current) || '(blank)'}</dd>
                </div>
                <div className="min-w-0 rounded-lg bg-violet-50 border border-violet-100 px-2 py-1.5">
                  <dt className="text-[9px] font-bold uppercase tracking-wider text-violet-500">Suggested</dt>
                  <dd className="text-sm font-semibold text-slate-800 break-words">{show(r.suggested)}</dd>
                </div>
              </dl>
              {r.note && <p className="text-xs text-slate-500 break-words">Reason: {r.note}</p>}
              {r.status !== 'pending' && r.decidedBy && (
                <p className="text-[11px] text-slate-400">{label} by {r.decidedBy}{fmtAt(r.decidedAt) ? ` · ${fmtAt(r.decidedAt)}` : ''}</p>
              )}
              {r.status === 'pending' && canDecide && (
                <div className="flex flex-wrap gap-2 pt-0.5">
                  <button type="button" disabled={!!busy} onClick={() => decideMany([r], 'confirm', r.id)}
                    className={`${BTN} bg-emerald-600 text-white hover:bg-emerald-700`}>{busy === r.id ? 'Saving…' : 'Accept'}</button>
                  <button type="button" disabled={!!busy} onClick={() => decideMany([r], 'reject', r.id)}
                    className={`${BTN} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>Reject</button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {msg && <p className={`text-xs rounded-lg px-3 py-2 border ${msg.ok ? 'text-emerald-800 bg-emerald-50 border-emerald-200' : 'text-amber-800 bg-amber-50 border-amber-200'}`}>{msg.ok ? '✔ ' : ''}{msg.text}</p>}
    </section>
  )
}
