import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../../context/AuthContext'
import { canMakeCaringDecisions } from '../../utils/access'
import QRCode from 'qrcode'
import {
  createMarriageApplication, subscribeMarriageApplicationsForEntry, updateMarriageApplication, deleteMarriageApplication,
  decideMarriageChangeRequest,
} from '../../services/firestore'
import useRefreshPendingApplication from '../../hooks/useRefreshPendingApplication'
import {
  MARRIAGE_APPLICANT_FIELDS, MARRIAGE_PARTNER_FIELDS, MARRIAGE_WEDDING_FIELDS,
  marriageFieldValue, marriageCoupleName, marriagePartnerName, hasValue,
} from '../../constants/marriageForm'
import { childDisplayName, childAgeText } from '../../utils/familyDetails'
import LinkedEventCard from './LinkedEventCard'
import { getOfficialName } from '../../utils/displayName'
import { coupleNameFields, pendingChangeRequests } from '../../utils/marriageCouple'

const fmt = (d) => d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''
const isDateKey = (key) => [...MARRIAGE_APPLICANT_FIELDS, ...MARRIAGE_PARTNER_FIELDS, ...MARRIAGE_WEDDING_FIELDS].some((f) => f.key === key && f.type === 'date')
const show = (app, key) => { const v = marriageFieldValue(app, key); return v && isDateKey(key) ? fmt(v) : v }

// PCS → "Marriage Application & QR": same flow as the Baptism / Membership modals —
// one click creates a pre-filled application and shows its QR / link; the couple
// fill in partner, wedding and family details on their phone. The office decision
// (Approve & Link to a Marriage event / Reject) happens in the Caring Hub queue.
// Names: the Official Name throughout (it is an application), Display Name only when
// the official name is blank. Internal ids (PCS entry, application token) are never shown.
// couple: { eventId, applicantRole, applicantName, partnerName, brideName, groomName }
// from utils/marriageCouple — the Marriage event the couple is on. Without it no
// application is created (PcsTab disables the button too).
export default function MarriageApplicationModal({ entry, officialName, couple, prefill: basePrefill, userEmail, onClose }) {
  const name = String(officialName || '').trim() || getOfficialName(entry)
  // Both partners' Official Names travel on the application, locked for the applicant.
  const coupleKey = couple ? [couple.eventId, couple.applicantRole, couple.applicantName, couple.partnerName].join('|') : ''
  const coupleNames = couple ? {
    applicantRole: couple.applicantRole, applicantName: couple.applicantName, partnerName: couple.partnerName,
    brideName: couple.brideName, groomName: couple.groomName,
  } : null
  const prefill = coupleNames ? { ...basePrefill, ...coupleNames } : basePrefill
  // Caring Assistant: may withdraw only an unsent (pending) link — a submitted
  // application is withdrawn or decided by the Caring Director.
  const { userProfile: authProfile } = useAuth()
  const canDecide = canMakeCaringDecisions(authProfile)
  const [apps, setApps] = useState(null)
  const [creating, setCreating] = useState(false)
  const [qr, setQr] = useState('')
  const [copied, setCopied] = useState(false)
  const [notes, setNotes] = useState('')
  const [savingNotes, setSavingNotes] = useState(false)
  const [error, setError] = useState('')
  const [loadNote, setLoadNote] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [engDate, setEngDate] = useState('')
  const [savingEng, setSavingEng] = useState(false)
  const [deciding, setDeciding] = useState('')
  const [decideNote, setDecideNote] = useState('')

  useEffect(() => subscribeMarriageApplicationsForEntry(entry.id, setApps, (err) => {
    setApps([])
    setLoadNote(err?.code === 'permission-denied'
      ? 'Earlier applications could not be checked: the database rules for this form are not deployed yet. Generating a QR code will fail until they are.'
      : 'Earlier applications could not be checked right now. You can still generate a QR code.')
  }), [entry.id])

  // Newest first; the office can switch to an earlier one from the list below the header.
  const app = apps?.find((a) => a.id === selectedId) || apps?.[0] || null
  const savedEngDate = app ? marriageFieldValue(app, 'preferredEngagementDate') : ''
  // A pending link created before this person had a cell stays locked on the QR page — re-stamp it.
  useRefreshPendingApplication(app, prefill, updateMarriageApplication)
  const link = app ? `${window.location.origin}/marriage-apply?token=${app.id}` : ''
  const expired = app && app.status === 'pending' && app.expiresAt && app.expiresAt < new Date()

  useEffect(() => {
    if (!link) { setQr(''); return }
    QRCode.toDataURL(link, { width: 640, margin: 1, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(''))
  }, [link])
  useEffect(() => { setNotes(app?.officeNotes || '') }, [app?.id, app?.officeNotes])
  useEffect(() => { setEngDate(savedEngDate) }, [app?.id, savedEngDate])

  // A still-pending link carries the couple's current names from the event + PCS
  // (older links had none and stay closed on the public page until this runs).
  const restamped = useRef(new Set())
  useEffect(() => {
    if (!app || app.status !== 'pending' || !coupleNames || restamped.current.has(app.id + coupleKey)) return
    const pre = app.prefill || {}
    const same = Object.entries(coupleNames).every(([k, v]) => (pre[k] || '') === (v || '')) && app.linkedEventId === couple.eventId
    if (same) return
    restamped.current.add(app.id + coupleKey)
    const [firstName, ...rest] = couple.applicantName.split(/\s+/)
    updateMarriageApplication(app.id, {
      linkedEventId: couple.eventId,
      ...Object.fromEntries(Object.entries(coupleNames).map(([k, v]) => [`prefill.${k}`, v || ''])),
      'prefill.firstName': firstName || '', 'prefill.middleName': rest.length > 1 ? rest.slice(0, -1).join(' ') : '', 'prefill.lastName': rest.length ? rest[rest.length - 1] : '',
    }).catch((err) => console.error('Marriage application couple re-stamp', err))
  }, [app, coupleKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const decide = async (req, decision) => {
    const verb = decision === 'confirm' ? 'Confirm' : 'Reject'
    const isName = coupleNameFields(app.prefill).some((f) => f.key === req.field)
    const effect = decision !== 'confirm' ? 'Nothing will be changed.'
      : isName ? 'This updates the application, the Marriage event and the PCS Official Name.'
      : 'This updates the application.'
    if (!window.confirm(`${verb} the change to ${req.label}: “${req.suggested}”? ${effect}`)) return
    setDeciding(req.id); setError(''); setDecideNote('')
    try {
      const { warnings } = await decideMarriageChangeRequest(app.id, req.id, decision, authProfile?.name || userEmail || '')
      if (warnings?.length) setDecideNote(`Confirmed on the application, but ${warnings.join(' and ')} could not be updated. Please update it by hand.`)
    } catch (e) {
      console.error('decideMarriageChangeRequest', e)
      setError(e?.message || 'Could not save the decision.')
    }
    setDeciding('')
  }

  // Preferable engagement date: the applicant's answer, else the office's entry. Before
  // submission it goes on the pre-fill (the applicant may still change it).
  const saveEngDate = async () => {
    setSavingEng(true)
    try {
      const path = app.status === 'pending' ? 'prefill.preferredEngagementDate' : 'applicant.preferredEngagementDate'
      await updateMarriageApplication(app.id, { [path]: engDate || '' })
    } catch { setError('Could not save the preferable engagement date.') }
    setSavingEng(false)
  }

  const create = async () => {
    setError('')
    if (!couple) { setError('Add this couple to a Marriage event in Caring → Events first.'); return }
    setCreating(true)
    try {
      setSelectedId('')
      await createMarriageApplication({ pcsEntryId: entry.id, visitorId: entry.visitorId, personId: entry.personId, prefill, linkedEventId: couple.eventId }, userEmail)
    } catch (e) {
      console.error('createMarriageApplication', e)
      setError('Could not create the application. Please try again.')
    } finally { setCreating(false) }
  }

  // Opening the modal for someone with no application creates one right away (once).
  const autoCreated = useRef(false)
  useEffect(() => {
    if (apps === null || apps.length > 0 || loadNote || !couple || autoCreated.current) return
    autoCreated.current = true
    create()
  }, [apps, loadNote]) // eslint-disable-line react-hooks/exhaustive-deps

  const startNew = () => {
    if (!window.confirm(`Start a new marriage application for ${name}? The current one stays in the list until withdrawn.`)) return
    create()
  }

  const printQr = () => {
    const win = window.open('', '_blank', 'width=600,height=750')
    if (!win) return
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    win.document.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Marriage Application QR — ${esc(name)}</title>
      <style>body{font-family:'Segoe UI',Arial,sans-serif;text-align:center;padding:40px;color:#1e293b}h1{font-size:20px;margin:0 0 6px}p{font-size:14px;color:#475569;max-width:420px;margin:8px auto}img{width:300px;height:300px;margin:18px auto;display:block}</style>
      </head><body><h1>Application for Holy Matrimony</h1><p><b>${esc(name)}</b></p><img src="${qr}" alt=""><p>Scan this QR code on your phone to add your partner, wedding and family details and submit the application.</p><p style="font-size:11px;word-break:break-all">${esc(link)}</p>
      <script>window.onload=function(){window.print()}</script></body></html>`)
    win.document.close()
  }

  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { window.prompt('Copy this link:', link) }
  }
  const extend = () => updateMarriageApplication(app.id, { expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) }).catch(() => setError('Could not extend the link.'))
  const withdraw = async () => {
    if (!window.confirm(`Withdraw ${name}'s marriage application? The QR link stops working.`)) return
    try { await deleteMarriageApplication(app.id) } catch { setError('Could not withdraw.') }
  }

  const kids = app?.applicant?.family?.children || []
  const row = (label, value) => (
    <div className="min-w-0 h-full rounded-xl bg-white border border-slate-200/80 px-3 py-2">
      <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
      <p className="text-sm text-slate-800 break-words">{value || '—'}</p>
    </div>
  )

  return createPortal(
    <div className="fixed inset-0 z-[80] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="w-full sm:max-w-3xl lg:max-w-4xl max-h-[92vh] overflow-y-auto bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="sticky top-0 z-10 bg-[#1e3a5f] text-white px-6 sm:px-8 py-4 flex items-center gap-3">
          <button type="button" onClick={onClose} className="shrink-0 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-white/80 hover:bg-white/15 hover:text-white">
            ← Member Profile
          </button>
          <p className="flex-1 min-w-0 font-bold truncate" title={name}>Marriage Application - {name}</p>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full hover:bg-white/15 flex items-center justify-center text-lg">×</button>
        </div>

        <div className="p-6 sm:p-8 space-y-5">
          {/* Every application for this person (newest first) — pick one to view. */}
          {apps?.length > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Applications</span>
              {apps.map((a, i) => {
                const on = a.id === app?.id
                const when = a.status === 'pending' ? `Link sent ${fmt(a.createdAt)}` : `Submitted ${fmt(a.submittedAt)}`
                return (
                  <button key={a.id} type="button" onClick={() => setSelectedId(a.id)}
                    className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${on ? 'bg-[#1e3a5f] text-white border-[#1e3a5f]' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'}`}>
                    {i === 0 ? 'Latest' : `Earlier ${i}`} · {when}
                  </button>
                )
              })}
            </div>
          )}
          {(apps === null || (!app && creating)) ? (
            <p className="text-sm text-slate-400 text-center py-6">{apps === null ? 'Loading…' : 'Preparing the QR code…'}</p>
          ) : !app ? (
            <div className="space-y-3 text-center py-2">
              <p className="text-sm text-slate-600">No marriage application yet for {name}.</p>
              {couple ? (
                <button type="button" disabled={creating} onClick={create} className="min-h-[44px] px-5 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold disabled:opacity-60">
                  {creating ? 'Creating…' : 'Create Application & QR'}
                </button>
              ) : (
                <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                  🔒 Create a Marriage event in Caring → Events and add both partners to it first.
                </p>
              )}
            </div>
          ) : (
            <>
              {/* Bride & Groom — Official Names from the Marriage event + PCS; locked for the applicant. */}
              <section className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">Couple (from the Marriage event)</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {coupleNameFields(app.prefill?.brideName || app.prefill?.applicantName ? app.prefill : prefill).map((f) => (
                    <div key={f.key} className="min-w-0 rounded-xl bg-white border border-slate-200/80 px-3 py-2">
                      <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">🔒 {f.label}</p>
                      <p className="text-sm font-semibold text-slate-800 break-words">{f.value || '—'}</p>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-slate-500">The applicant cannot edit these names; they can only suggest a change for Caring to confirm.</p>
              </section>

              {/* Suggest Change requests from the applicant — nothing changes until Caring confirms. */}
              {(app.changeRequests || []).length > 0 && (
                <section className="rounded-2xl border border-violet-200 bg-violet-50/50 p-4 space-y-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-violet-800">
                    Suggested changes{pendingChangeRequests(app).length ? ` · ${pendingChangeRequests(app).length} pending Caring review` : ''}
                  </h4>
                  <ul className="space-y-2">
                    {app.changeRequests.map((r) => (
                      <li key={r.id} className="rounded-xl bg-white border border-violet-100 px-3 py-2.5 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-bold text-slate-800">{r.label}</p>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${r.status === 'pending' ? 'bg-amber-100 text-amber-800 border-amber-200' : r.status === 'confirmed' ? 'bg-emerald-100 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                            {r.status === 'pending' ? 'Pending Caring review' : r.status === 'confirmed' ? 'Confirmed' : 'Rejected'}
                          </span>
                        </div>
                        <p className="text-sm text-slate-700 break-words">
                          <span className="text-slate-400 line-through">{r.current || '(blank)'}</span>
                          <span className="mx-1.5 text-slate-400">→</span>
                          <span className="font-semibold">{r.suggested}</span>
                        </p>
                        {r.note && <p className="text-xs text-slate-500 break-words">Reason: {r.note}</p>}
                        {r.status !== 'pending' && r.decidedBy && <p className="text-[11px] text-slate-400">{r.status === 'confirmed' ? 'Confirmed' : 'Rejected'} by {r.decidedBy}{r.decidedAt ? ` · ${fmt(r.decidedAt)}` : ''}</p>}
                        {r.status === 'pending' && (
                          <div className="flex flex-wrap gap-2 pt-0.5">
                            <button type="button" disabled={!!deciding} onClick={() => decide(r, 'confirm')}
                              className="min-h-[36px] px-3 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50">
                              {deciding === r.id ? 'Saving…' : 'Confirm & apply'}
                            </button>
                            <button type="button" disabled={!!deciding} onClick={() => decide(r, 'reject')}
                              className="min-h-[36px] px-3 rounded-lg border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-50 disabled:opacity-50">
                              Reject
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                  {decideNote && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">{decideNote}</p>}
                </section>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full border ${expired ? 'bg-red-100 text-red-700 border-red-200' : app.status === 'pending' ? 'bg-amber-100 text-amber-800 border-amber-200' : 'bg-emerald-100 text-emerald-700 border-emerald-200'}`}>
                  {expired ? 'Link expired' : app.status === 'pending' ? 'Waiting for applicant' : `Submitted ${fmt(app.submittedAt)}`}
                </span>
                {app.status === 'pending' && !expired && <span className="text-xs text-slate-400">Link valid till {fmt(app.expiresAt)}</span>}
              </div>

              {app.status === 'pending' && (
                <div className="flex flex-col items-center gap-3">
                  {qr ? <img src={qr} alt="Marriage application QR code" className="w-56 h-56 rounded-xl border border-slate-200" /> : <div className="w-56 h-56 rounded-xl bg-slate-100" />}
                  <p className="text-sm text-slate-600 text-center">Scan this QR code on {name}'s phone to add partner, wedding and family details and submit.</p>
                  <div className="w-full grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button type="button" onClick={copy} className="min-h-[40px] rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50">{copied ? 'Copied ✓' : 'Copy Application Link'}</button>
                    <a href={link} target="_blank" rel="noreferrer" className="min-h-[40px] rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 flex items-center justify-center">Open Application in New Tab</a>
                    <button type="button" disabled={!qr} onClick={printQr} className="min-h-[40px] rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Print / Download QR Code</button>
                  </div>
                  {expired && <button type="button" onClick={extend} className="text-xs font-bold text-amber-700">Extend link by 30 days</button>}
                </div>
              )}

              {app.status !== 'pending' && (
                <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 divide-y divide-slate-200/70">
                  <div className="flex items-center gap-3 p-3">
                    {app.photoDataUrl && <img src={app.photoDataUrl} alt="" className="w-12 h-14 object-cover rounded border border-slate-200" />}
                    <div className="min-w-0">
                      <p className="font-bold text-slate-800">{marriageCoupleName(app)}</p>
                      <p className="text-xs text-slate-400">Decision: Caring Hub → Applications &amp; Form Requests.</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 p-4">
                    {row('Partner', marriagePartnerName(app))}
                    {MARRIAGE_PARTNER_FIELDS.map(f => <div key={f.key}>{row(f.label, show(app, f.key))}</div>)}
                    {MARRIAGE_WEDDING_FIELDS.filter(f => hasValue(marriageFieldValue(app, f.key)) || f.required).map(f => <div key={f.key} className={f.wide ? 'sm:col-span-2 md:col-span-3' : ''}>{row(f.label, show(app, f.key))}</div>)}
                    {row("Father's Name", show(app, 'fatherName'))}
                    {row("Mother's Name", show(app, 'motherName'))}
                  </div>
                  {kids.length > 0 && (
                    <div className="p-3">
                      <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Children</p>
                      <ul className="text-sm text-slate-800 mt-0.5">
                        {kids.map(c => <li key={c.id}>• {childDisplayName(c)}{childAgeText(c) ? ` (${childAgeText(c)})` : ''}</li>)}
                      </ul>
                    </div>
                  )}
                  {app.signatureDataUrl && <div className="p-3"><img src={app.signatureDataUrl} alt="Signature" className="max-h-16" /></div>}
                </div>
              )}

              {/* Event this application is on (date, time, venue, officiant, serial) — read live from Caring → Events. */}
              <section className="rounded-2xl border border-rose-200/80 bg-rose-50/50 p-4 space-y-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-rose-800">Marriage Engagement</h4>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="space-y-1">
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500">Preferable Date for Marriage Engagement</span>
                    <input type="date" value={engDate} onChange={e => setEngDate(e.target.value)}
                      className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-sm" />
                  </label>
                  {engDate !== savedEngDate && (
                    <button type="button" disabled={savingEng} onClick={saveEngDate}
                      className="min-h-[40px] px-4 rounded-xl bg-slate-800 text-white text-xs font-bold disabled:opacity-60">{savingEng ? 'Saving…' : 'Save date'}</button>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  {app.status === 'pending' ? 'The applicant is asked this too and may change it. ' : ''}
                  Shown on the linked engagement event until the event itself has a date.
                </p>
                <LinkedEventCard type="engagement" app={app} pcsEntryId={entry?.id} preferredDate={savedEngDate}
                  fallback={<p className="text-xs text-slate-400">No Marriage Engagement event linked yet (Caring → Events).</p>} />
              </section>
              <LinkedEventCard type="marriage" app={app} pcsEntryId={entry?.id} />

              <label className="block space-y-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Office notes</span>
                <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm resize-none" />
              </label>
              {notes !== (app.officeNotes || '') && (
                <button type="button" disabled={savingNotes} onClick={async () => {
                  setSavingNotes(true)
                  try { await updateMarriageApplication(app.id, { officeNotes: notes }) } catch { setError('Could not save notes.') }
                  setSavingNotes(false)
                }} className="px-4 py-2 rounded-xl bg-slate-800 text-white text-xs font-bold disabled:opacity-60">{savingNotes ? 'Saving…' : 'Save notes'}</button>
              )}

              <div className="flex flex-wrap gap-3 pt-4 border-t border-slate-200/80">
                {(canDecide || app.status === 'pending') && <button type="button" onClick={withdraw} className="px-4 min-h-[44px] rounded-xl border border-red-200 text-red-600 text-sm font-semibold hover:bg-red-50">Withdraw</button>}
              </div>
              <button type="button" disabled={creating} onClick={startNew} className="text-xs font-semibold text-slate-500 hover:text-slate-700">{creating ? 'Creating…' : '+ New application'}</button>
            </>
          )}
          {loadNote && <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">{loadNote}</p>}
          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>
      </div>
    </div>,
    document.body
  )
}
