import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { certificateMissing, certificateNumber } from '../../utils/baptismCertificate'
import { participantTitle } from '../../constants/caringEvents'
import { findApplication } from '../../utils/eventApplicationMatch'
import { applicationLevels, currentLevel, applicationFinished } from '../../utils/applicationProgress'
import { BAPTISM_CERTIFICATE_STAGES } from '../../utils/baptismProgress'
import { stageText } from '../../utils/applicationRow'
import { StageProgress, StageList } from '../workspace/applicationRowParts'
import BaptismStageActions from '../workspace/BaptismStageActions'
import MarriagePipelineTracker from './MarriagePipelineTracker'
import MarriageChangeReview from './MarriageChangeReview'
import BaptismRecordActions from './BaptismRecordActions'
import useMembershipInProcessLive from '../../hooks/useMembershipInProcessLive'

// Caring > Events → expanded event card: each participant's application, live
// (Dec 2026). Same levels as My Workspace's ribbons (utils/applicationProgress.js).
// Only names are shown — never PCS / Firestore ids.

// Event type → application type it links (see EVENT_APPLICATION_LINKS in firestore.js).
const EVENT_APP_TYPE = { baptism: 'baptism', dedication: 'dedication', marriage: 'marriage', engagement: 'marriage' }

/** Compact stage dots only (the row's words live in the details / aria-label). */
function StageDots({ levels, cur, title }) {
  if (!levels.length) return null
  return (
    <span className="shrink-0 flex items-center gap-0.5" title={title} aria-hidden="true">
      {levels.map((l) => (
        <span key={l.key} className={`w-1.5 h-1.5 rounded-full ${l.state === 'done' ? 'bg-emerald-500'
          : l.state === 'blocked' ? 'bg-red-400'
          : cur?.key === l.key ? 'bg-amber-400 ring-2 ring-amber-100' : 'bg-slate-200'}`} />
      ))}
    </span>
  )
}

/** Certificate status in a candidate's details: number, or what is still missing. */
function CertificateStatus({ load, actions = [] }) {
  const [state, setState] = useState(null) // null loading | { cert } | { error }
  useEffect(() => {
    let live = true
    load().then((cert) => { if (live) setState({ cert }) }).catch(() => { if (live) setState({ error: true }) })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const miss = state?.cert ? certificateMissing(state.cert) : null
  const missing = miss ? [miss.parents && 'parents', miss.dob && 'date of birth', miss.certificateNo && 'certificate number'].filter(Boolean) : []
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-3">
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Certificate of Baptism</p>
      <p className="mt-0.5 text-sm text-slate-700">
        {!state ? 'Checking…'
          : state.error ? 'Could not check the certificate details.'
          : missing.length ? <span className="font-semibold text-amber-800">Missing {missing.join(', ')} — asked for when you download.</span>
          : <>Ready to download · Certificate No. <b className="text-slate-900">{certificateNumber(state.cert)}</b></>}
      </p>
      {actions.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {actions.map((a) => (
            <button key={a.label} type="button" disabled={a.disabled} onClick={a.onClick}
              className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-bold text-[#1e3a5f] hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5">
              {a.icon}{a.busy ? 'Preparing…' : a.label}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

const ddmmyyyy = (v) => {
  const d = v?.toDate ? v.toDate() : v instanceof Date ? v : (v ? new Date(v) : null)
  return d && !isNaN(d.getTime()) ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` : ''
}

/** When each Baptism stage was completed (DD/MM/YYYY), from the application + this event. */
function baptismStageDate(key, app, ev) {
  const attempts = app?.exam?.attempts || []
  const last = attempts[attempts.length - 1]
  switch (key) {
    case 'application': return ddmmyyyy(app?.submittedAt)
    case 'approval': return ddmmyyyy(app?.decidedAt)
    case 'cellLeader': return ddmmyyyy(app?.cellLeaderSignoff?.at)
    case 'class': return ddmmyyyy(app?.classAttended?.at)
    case 'exam': return ddmmyyyy(app?.exam?.manualPass?.at || last?.releasedAt || last?.at)
    case 'certDocs': return ddmmyyyy(app?.archiveFile?.at || Object.values(app?.certificatePrints || {}).map((p) => p?.at || '').sort().pop())
    case 'certNumber': return ddmmyyyy(app?.certificateNoAt)
    case 'certIssue': return ddmmyyyy(app?.certificateIssued?.at)
    case 'completed': return ddmmyyyy(ev?.date ? `${ev.date}T00:00:00` : '')
    default: return ''
  }
}

/**
 * Candidate popup (Caring → Events, Baptism Service row): stages with dates + Open in
 * PCS, Application Form, Exam Paper, Certificate of Baptism. Closes on backdrop, Escape
 * or ×. The viewers / editors / certificate windows it opens sit on top of it.
 */
function CandidateModal({ r, ev, events, serial, rights, certItems, loadCert, onOpenProfile, onClose }) {
  const rootRef = useRef(null)
  useEffect(() => {
    // Escape closes only this popup when it is the top layer (a viewer opened from it closes first).
    const onKey = (e) => { if (e.key === 'Escape' && rootRef.current && rootRef.current === document.body.lastElementChild) onClose() }
    document.addEventListener('keydown', onKey)
    const prev = document.activeElement
    rootRef.current?.querySelector('[data-autofocus]')?.focus()
    return () => { document.removeEventListener('keydown', onKey); if (prev?.focus) prev.focus() }
  }, [onClose])
  return createPortal(
    <div ref={rootRef} className="fixed inset-0 z-[90] bg-black/50 flex items-center justify-center p-0 sm:p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-labelledby={`cand-title-${r.key}`}
        className="w-full max-w-2xl mx-2 sm:mx-auto max-h-[90vh] overflow-y-auto rounded-2xl bg-slate-50 shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center gap-3 bg-[#1e3a5f] px-4 sm:px-5 py-3 text-white">
          {serial && <span className="text-sm font-bold text-indigo-200">{serial}</span>}
          <p id={`cand-title-${r.key}`} className="min-w-0 flex-1 font-bold truncate">{r.name}</p>
          <button type="button" data-autofocus onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full hover:bg-white/15 flex items-center justify-center text-lg">×</button>
        </div>
        <div className="p-3 sm:p-4 space-y-3">
          <section className="rounded-lg border border-slate-200 bg-white p-3">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Stage Progression</p>
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${r.status.cls}`}>{r.status.label}</span>
              {onOpenProfile && <button type="button" onClick={onOpenProfile} className="ml-auto text-xs font-bold text-violet-700 hover:underline whitespace-nowrap">Open in PCS →</button>}
            </div>
            {r.levels.length > 0 ? (
              <ol className="mt-2 space-y-1.5">
                {r.levels.map((l, i) => {
                  const isCur = r.cur?.key === l.key
                  const date = l.state === 'done' ? baptismStageDate(l.key, r.app, ev) : ''
                  const dot = l.state === 'done' ? 'bg-emerald-500 text-white' : l.state === 'blocked' ? 'bg-red-500 text-white'
                    : isCur ? 'bg-amber-400 text-white ring-2 ring-amber-100' : 'bg-slate-200 text-slate-500'
                  return (
                    <li key={l.key} className="flex items-start gap-2.5">
                      <span className={`mt-0.5 w-5 h-5 shrink-0 rounded-full text-[10px] font-bold flex items-center justify-center ${dot}`}>{l.state === 'done' ? '✓' : l.state === 'blocked' ? '!' : i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <p className={`text-sm ${l.state === 'done' ? 'text-slate-700' : isCur ? 'text-slate-900 font-semibold' : 'text-slate-400'}`}>
                          {l.label}{isCur && l.state !== 'blocked' ? ' — Pending' : ''}
                        </p>
                        {l.note && <p className="text-xs text-slate-500 break-words">{l.note}</p>}
                        {/* Stages 7–9 are worked on right here too, as on My Workspace. */}
                        {isCur && rights.canCaring && BAPTISM_CERTIFICATE_STAGES.includes(l.key) && (
                          <div className="mt-2"><BaptismStageActions app={r.app} cur={l} events={events} rights={{ canAct: true, canDecide: !!rights.canDecide, by: rights.by || '' }} /></div>
                        )}
                      </div>
                      {date && <span className="shrink-0 text-xs font-semibold text-slate-500 tabular-nums">{date}</span>}
                    </li>
                  )
                })}
              </ol>
            ) : <p className="mt-1 text-sm text-slate-600">{r.status.detail || 'No application yet.'}</p>}
          </section>
          <BaptismRecordActions variant="panel" app={r.app} name={r.name} canEdit={!!rights.canCaring} />
          {loadCert && <CertificateStatus key={r.app?.certificateNo || 'none'} load={() => loadCert(r.p)} actions={certItems} />}
        </div>
      </div>
    </div>,
    document.body,
  )
}

const pendingChanges = (app) => (app?.changeRequests || []).filter((r) => r.status === 'pending').length
const fmt = (d) => (d instanceof Date && !isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '')


/** { label, cls, detail } — the one status line for a participant. */
function statusOf(app, levels, cur, finished, missing) {
  if (!app) return missing
    ? { label: 'Withheld / cancelled', cls: 'bg-slate-100 text-slate-600 border-slate-200' }
    : { label: 'Not Started', cls: 'bg-slate-100 text-slate-500 border-slate-200' }
  if (app.status === 'pending') return { label: 'Not Started', cls: 'bg-slate-100 text-slate-500 border-slate-200', detail: `Link sent${fmt(app.createdAt) ? ` ${fmt(app.createdAt)}` : ''}` }
  if (app.status === 'rejected') return { label: 'Not Approved', cls: 'bg-red-100 text-red-700 border-red-200' }
  const changes = pendingChanges(app)
  if (changes) return { label: 'Pending Caring Review', cls: 'bg-violet-100 text-violet-800 border-violet-200', detail: `${changes} suggested change${changes > 1 ? 's' : ''} waiting` }
  if (app.status === 'info_requested') return { label: 'More Info Requested', cls: 'bg-orange-100 text-orange-800 border-orange-200' }
  if (finished || !cur) return { label: 'Completed', cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' }
  if (app.status === 'submitted' && cur.key === 'approval') return { label: 'Application Submitted', cls: 'bg-sky-100 text-sky-800 border-sky-200', detail: stageText(levels, cur) }
  return { label: cur.label, cls: cur.state === 'blocked' ? 'bg-red-100 text-red-700 border-red-200' : 'bg-amber-100 text-amber-800 border-amber-200', detail: stageText(levels, cur) }
}

/**
 * Application Form Progression for one event. `apps` = this event's application
 * type's applications (any status), `events` = all Caring events, `baptismApps` =
 * baptism applications (Marriage Stage 1). `onOpenProfile(name)` opens PCS.
 *
 * `merged` (Baptism Service, Dec 2026): the event's only participant list. The
 * row is just Serial · Name · stage dots · ⋮ (certificate items from `menuItems(p)`,
 * then Application Form / Exam Paper); clicking the row opens CandidateModal: stages
 * with dates, Application Form (Edit / Retake Photo / PDF), Exam Paper, Certificate
 * status (`loadCert(p)` → certificate data). `serialOf`, `nameOf`, `badgesOf` come
 * from the event card (revealed names, warnings).
 */
export default function EventApplicationProgress({ ev, apps = [], events = [], baptismApps = [], rights = {}, onOpenProfile, merged = false, serialOf, nameOf, badgesOf, menuItems, loadCert }) {
  const [openKey, setOpenKey] = useState(null)
  const [reviewKey, setReviewKey] = useState(null) // row whose suggested changes are open
  const appType = EVENT_APP_TYPE[ev.type]
  // Membership Applications / onboarding pipelines → Marriage Stage 2 ("Membership is in process").
  const membershipLive = useMembershipInProcessLive(appType === 'marriage')
  if (!appType || !(ev.participants || []).length) return null

  // One row per application (a couple's two individual rows share one marriage application).
  const taken = new Set()
  const rows = []
  for (const p of ev.participants) {
    const { app, missing } = findApplication(ev, p, apps, taken)
    const name = (merged && nameOf ? nameOf(p) : participantTitle(ev.type, p)) || '—'
    const same = app && rows.find((r) => r.app?.id === app.id)
    if (same) { if (!same.name.includes(name)) same.name = `${same.name} & ${name}`; continue }
    if (app) taken.add(app.id)
    const levels = app && app.status !== 'pending' ? applicationLevels(appType, app, events, { baptismApps, ...membershipLive }) : []
    const cur = currentLevel(levels)
    const finished = app ? applicationFinished(appType, app, levels) : false
    rows.push({ key: p.key, p, name, app, missing, levels, cur, status: statusOf(app, levels, cur, finished, missing) })
  }

  if (merged) {
    const sel = rows.find((r) => r.key === openKey) || null
    return (
      <>
        <ul className="w-full max-w-none divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white" aria-label="Candidates">
          {rows.map((r) => {
            const progress = r.levels.length ? (r.cur ? `${stageText(r.levels, r.cur)} · ${r.cur.label} pending` : `All ${r.levels.length} stages complete`) : r.status.label
            const openRow = () => setOpenKey(r.key)
            return (
              <li key={r.key}>
                {/* The whole row opens the candidate popup; ⋮ and its menu stop their clicks. */}
                <div role="button" tabIndex={0} aria-haspopup="dialog" aria-label={`${r.name} — ${progress}. Open details`}
                  onClick={openRow}
                  onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openRow() } }}
                  className="flex items-center gap-3 px-3 py-2.5 cursor-pointer select-none hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1e3a5f]/40">
                  <span className="w-12 shrink-0 text-sm font-bold text-indigo-700">{serialOf ? serialOf(r.p) : ''}</span>
                  <span className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm font-semibold text-slate-800 break-words">{r.name}</span>
                    {badgesOf && <span className="inline-flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>{badgesOf(r.p)}</span>}
                  </span>
                  <StageDots levels={r.levels} cur={r.cur} title={progress} />
                  <span className="shrink-0" onClick={(e) => e.stopPropagation()}>
                    <BaptismRecordActions variant="menu" app={r.app} name={r.name} canEdit={!!rights.canCaring} extraItems={(menuItems && menuItems(r.p)) || []} />
                  </span>
                </div>
              </li>
            )
          })}
        </ul>
        {sel && (
          <CandidateModal r={sel} ev={ev} events={events} serial={serialOf ? serialOf(sel.p) : ''} rights={rights}
            certItems={(menuItems && menuItems(sel.p)) || []} loadCert={loadCert}
            onOpenProfile={sel.app && onOpenProfile ? () => onOpenProfile(sel.app, sel.name) : null}
            onClose={() => setOpenKey(null)} />
        )}
      </>
    )
  }



  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2">
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Application Form Progression</p>
      <ul className="space-y-1.5">
        {rows.map((r) => {
          const open = openKey === r.key
          const changes = pendingChanges(r.app)
          return (
            <li key={r.key} className="rounded-lg bg-white border border-slate-200 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="text-sm font-semibold text-slate-800 min-w-0 truncate max-w-full sm:max-w-[40%]">{r.name}</span>
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${r.status.cls}`}>{r.status.label}</span>
                {r.levels.length > 0 && <span className="min-w-0 flex-1"><StageProgress levels={r.levels} cur={r.cur} /></span>}
                {!r.levels.length && r.status.detail && <span className="text-xs text-slate-500 flex-1">{r.status.detail}</span>}
                <span className="flex flex-wrap items-center gap-3 ml-auto">
                  {/* Baptism: ⋮ menu — Application Form, Exam Paper (each opens with Download). */}
                  {appType === 'baptism' && r.app && <BaptismRecordActions variant="menu" app={r.app} name={r.name} canEdit={!!rights.canCaring} />}
                  {r.levels.length > 0 && (
                    <button type="button" aria-expanded={open} onClick={() => setOpenKey(open ? null : r.key)}
                      className="text-xs font-bold text-indigo-700 hover:underline whitespace-nowrap">{open ? 'Hide stages ▴' : 'View stages ▾'}</button>
                  )}
                  {/* Marriage: suggested changes are accepted / rejected right here. */}
                  {appType === 'marriage' && rights.canCaring && changes > 0 && (
                    <button type="button" aria-expanded={reviewKey === r.key} onClick={() => setReviewKey(reviewKey === r.key ? null : r.key)}
                      className="text-xs font-bold text-violet-700 hover:underline whitespace-nowrap">
                      {reviewKey === r.key ? 'Hide review ▴' : `Review change${changes > 1 ? 's' : ''} (${changes}) ▾`}
                    </button>
                  )}
                  {r.app && onOpenProfile && (
                    <button type="button" onClick={() => onOpenProfile(r.app, r.name)}
                      className="text-xs font-bold text-violet-700 hover:underline whitespace-nowrap">
                      {changes && !(appType === 'marriage' && rights.canCaring) ? `Review change${changes > 1 ? 's' : ''} →` : 'Open application →'}
                    </button>
                  )}
                </span>
              </div>
              {reviewKey === r.key && r.app && (
                <MarriageChangeReview app={r.app} canDecide={!!rights.canCaring} by={rights.by || ''} className="mt-2.5" />
              )}
              {open && (
                <div className="mt-2.5 pt-2.5 border-t border-slate-100">
                  {appType === 'marriage' && rights.canCaring ? (
                    <MarriagePipelineTracker app={r.app} events={events} compact by={rights.by || ''} baptismApps={baptismApps} {...membershipLive}
                      rights={{ canCaring: !!rights.canCaring, canDecide: !!rights.canDecide }} />
                  ) : (
                    <StageList levels={r.levels} cur={r.cur} />
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
