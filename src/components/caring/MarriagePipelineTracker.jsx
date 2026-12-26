import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  setMarriageStage, setMarriagePipelineFacts, recordMarriageDirectorMeeting, recordMarriagePastoralApproval,
  requestMarriageCellSignoff, recordMarriageCellSignoffByStaff,
} from '../../services/firestore'
import {
  resolveMarriageStages, currentMarriageStage, marriageStageSummary, marriageStageBlock, marriageRoleBlock,
  undoableMarriageStage, marriageEventFor, engagementEventFor, BOARD_DECISIONS, MARRIAGE_STAGE_COUNT,
  marriageLiveFacts, marriageMembershipScope,
} from '../../utils/marriagePipeline'
import { marriageSides, marriageFieldValue, marriageInHouseBaptism, MARRIAGE_DOCUMENTS } from '../../constants/marriageForm'
import { serialLabel } from '../../constants/caringEvents'
import MarriageChangeReview from './MarriageChangeReview'
import MarriageCompletePanel from './MarriageCompletePanel'
import MarriageCertificatePreview from './MarriageCertificatePreview'
import { downloadMarriageBanns, marriageBannsMissing } from '../../utils/marriageBanns'
import { marriageCertificateData } from '../../utils/marriageCertificate'
import { imageFileToDataUrl } from '../../utils/imageDataUrl'
import SharedDocumentsPanel from './SharedDocumentsPanel'
import IdCheckFields from './IdCheckFields'
import { idCheckMissing, marriageIdCheck, marriageIdPatch } from '../../utils/idVerification'
import { CHURCH_MEMBER_LABEL, CHURCH_MEMBERSHIP_IN_PROCESS_LABEL, NOT_CHURCH_MEMBER_LABEL, MEMBERSHIP_NOT_REQUIRED_LABEL } from '../../utils/membershipPipeline'

// Stage 2: Church Membership (not "on PCS"). `required` false (or the label to show)
// = that person is not from our church, so their membership isn't asked for.
const churchMembershipLabel = (member, inProcess, required = true) =>
  member ? CHURCH_MEMBER_LABEL : inProcess ? CHURCH_MEMBERSHIP_IN_PROCESS_LABEL
    : required === true ? NOT_CHURCH_MEMBER_LABEL : typeof required === 'string' ? required : MEMBERSHIP_NOT_REQUIRED_LABEL

const fmt = (d) => {
  const dt = typeof d?.toDate === 'function' ? d.toDate() : d instanceof Date ? d : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''
}
const today = () => new Date().toISOString().slice(0, 10)
const inp = 'w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300'
const PRIMARY = 'min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50'
const SECONDARY = 'min-h-[40px] px-4 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50'
const STATE_STYLE = {
  done: 'bg-emerald-500 border-emerald-500 text-white',
  waived: 'bg-amber-400 border-amber-400 text-white',
  skipped: 'bg-slate-200 border-slate-300 text-slate-500',
  current: 'bg-amber-50 border-amber-400 text-amber-700',
  blocked: 'bg-red-50 border-red-400 text-red-700',
  waiting: 'bg-white border-slate-200 text-slate-400',
}
const STATE_LABEL = { done: 'Done', waived: 'Waived', skipped: 'Not applicable', current: 'Current', blocked: 'On hold', waiting: 'Waiting' }

const Field = ({ label, children, hint }) => (
  <label className="block space-y-1">
    <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</span>
    {children}
    {hint && <span className="block text-[11px] text-slate-400">{hint}</span>}
  </label>
)

/** The applicant's row on the Marriage event (for the certificate's serial). */
function coupleRow(app, ev) {
  const rows = ev?.participants || []
  return rows.find((p) => p.applicationId === app.id)
    || rows.find((p) => app.pcsEntryId && (p.pcsEntryId === app.pcsEntryId || p.spouse?.pcsEntryId === app.pcsEntryId)) || null
}

/**
 * Marriage Lifecycle Pipeline (13 stages) for one marriage application — the
 * progress line, the current stage's action and a window per stage (click a number).
 * Used in the office Marriage Application modal (with `facts` from PCS, mirrored onto
 * the application) and, `compact`, in My Workspace → Marriage Applications rows.
 *
 * rights = { canCaring, canDecide, canPastor, canFirstLady }; `by` = who is acting.
 * cellGroup = { id, cellName, leader, leaderPersonId } for the Cell Leader request.
 */
// baptismApps = live Baptism Applications ("Baptism in process" for Stage 1);
// membershipApps / membershipPipelineEntries = live Membership Applications and
// onboarding pipelines ("Membership is in process" for Stage 2).
export default function MarriagePipelineTracker({ app, events = [], rights = {}, by = '', facts = null, cellGroup = null, compact = false, baptismApps = null, membershipApps = null, membershipPipelineEntries = null }) {
  const [openKey, setOpenKey] = useState(null)
  const live = {
    facts: facts || undefined, baptismApps: baptismApps || undefined,
    membershipApps: membershipApps || undefined, membershipPipelineEntries: membershipPipelineEntries || undefined,
  }
  const stages = resolveMarriageStages(app, events, live)
  const liveFacts = marriageLiveFacts(app, live)
  const cur = currentMarriageStage(stages)
  const doneCount = stages.filter((s) => s.finished).length

  // Mirror PCS baptism / membership onto the application (Workspace + other screens
  // read the application only). Written when out of date, by staff who can write it.
  const factsSig = facts ? JSON.stringify(facts) : ''
  const wrote = useRef('')
  useEffect(() => {
    if (!facts || !app?.id || !(rights.canCaring || rights.canPastor)) return
    const stored = app.pipeline?.facts || {}
    const same = Object.entries(facts).every(([k, v]) => (stored[k] ?? null) === (v ?? null))
    if (same || wrote.current === app.id + factsSig) return
    wrote.current = app.id + factsSig
    setMarriagePipelineFacts(app.id, facts).catch((e) => { console.error('Marriage pipeline facts', e); wrote.current = '' })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app?.id, factsSig, app?.pipeline?.facts])

  const block = cur ? marriageStageBlock(cur, stages, rights) : ''
  const openStage = stages.find((s) => s.key === openKey) || null
  return (
    <div className={compact ? 'space-y-2' : 'space-y-3'}>
      <div className="flex items-center" role="list" aria-label={`Marriage progress: ${marriageStageSummary(stages)}`}>
        {stages.map((s, i) => (
          <div key={s.key} className="flex items-center flex-1 last:flex-none" role="listitem">
            <button type="button" onClick={() => setOpenKey(s.key)}
              title={`${s.n}. ${s.label} — ${STATE_LABEL[s.state]}${s.note ? ` · ${s.note}` : ''}`}
              aria-label={`Stage ${s.n}: ${s.label}, ${STATE_LABEL[s.state]}`}
              className={`flex-shrink-0 ${compact ? 'w-5 h-5 text-[8px]' : 'w-6 h-6 text-[9px]'} rounded-full flex items-center justify-center font-bold border-2 hover:scale-110 transition-transform ${STATE_STYLE[s.state]}`}>
              {s.state === 'done' ? '✓' : s.state === 'waived' ? 'W' : s.state === 'skipped' ? '–' : s.n}
            </button>
            {i < stages.length - 1 && <span className={`h-0.5 flex-1 mx-px rounded ${s.finished ? 'bg-emerald-400' : 'bg-slate-200'}`} />}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <p className={`text-xs font-semibold ${!cur ? 'text-emerald-700' : cur.state === 'blocked' ? 'text-red-700' : 'text-amber-800'}`}>
          {marriageStageSummary(stages)}{cur?.note && <span className="font-normal text-slate-500"> · {cur.note}</span>}
        </p>
        <span className="text-[10px] text-slate-400">{doneCount}/{MARRIAGE_STAGE_COUNT} done</span>
      </div>
      {cur && (block
        ? <p className="text-[11px] text-slate-400">{block}</p>
        : <button type="button" onClick={() => setOpenKey(cur.key)} className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700">
            {cur.key === 'baptism' ? 'Baptism' :cur.key === 'membership' ? 'Check Membership' : cur.action || 'Open'}
          </button>)}
      {!compact && (
        <ol className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 pt-1">
          {stages.map((s) => (
            <li key={s.key}>
              <button type="button" onClick={() => setOpenKey(s.key)} className="w-full flex items-start gap-2 text-left text-xs rounded-lg px-1.5 py-1 hover:bg-slate-50">
                <span className={`mt-0.5 shrink-0 ${s.finished ? 'text-emerald-600' : s.state === 'current' ? 'text-amber-600' : s.state === 'blocked' ? 'text-red-600' : 'text-slate-300'}`}>
                  {s.state === 'done' ? '✓' : s.state === 'waived' ? '⚑' : s.state === 'skipped' ? '–' : '○'}
                </span>
                <span className={`min-w-0 ${s.finished || s.state === 'current' ? 'text-slate-800' : 'text-slate-400'}`}>
                  <b className="font-semibold">{s.n}. {s.label}</b>
                  {s.note && <span className="text-slate-500"> · {s.note}</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {!compact && rights.canPastor && <MarriageCompletePanel app={app} stages={stages} by={by} />}
      {openStage && (
        <StageWindow stage={openStage} stages={stages} app={app} events={events} rights={rights} by={by} facts={liveFacts}
          cellGroup={cellGroup} onClose={() => setOpenKey(null)} />
      )}
    </div>
  )
}

/** One stage's window: what it checks, its record, and (when it's this stage's turn) its form. */
function StageWindow({ stage, stages, app, events, rights, by, facts, cellGroup, onClose }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [certPreview, setCertPreview] = useState(false)
  const rec = stage.rec || {}
  const [form, setForm] = useState(() => ({ ...initialForm(stage.key, app, rec) }))
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))
  const sides = marriageSides(app)
  const ev = marriageEventFor(app, events)
  const engEv = engagementEventFor(app, events)
  const isCur = currentMarriageStage(stages)?.key === stage.key
  const turnBlock = marriageStageBlock(stage, stages, rights)
  const roleBlock = marriageRoleBlock(stage, rights)
  const canEdit = isCur && !turnBlock
  // Stage 4 is not held behind earlier stages: Caring can verify documents any time.
  const canVerify = stage.key === 'verification' && !stage.finished && !roleBlock && app?.status !== 'rejected'
  const undoKey = undoableMarriageStage(stages)
  const canUndo = undoKey === stage.key && !roleBlock

  useEffect(() => {
    // Escape closes the certificate preview first, not this window.
    const onKey = (e) => { if (e.key === 'Escape' && !certPreview) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, certPreview])

  const run = async (fn, done = '') => {
    setBusy(true); setError(''); setMsg('')
    try { const r = await fn(); setMsg(typeof done === 'function' ? done(r) : done); if (!done) onClose() } catch (e) {
      console.error('Marriage pipeline', e)
      setError(e?.code === 'permission-denied' ? 'You do not have permission to save this stage (or the database rules are not deployed yet).' : (e?.message || 'Could not save. Please try again.'))
    }
    setBusy(false)
  }
  const save = (value, extra, done = '') => run(() => setMarriageStage(app.id, stage.key, value, by, extra), done)
  const downloadBanns = async () => {
    setBusy(true); setError(''); setMsg('')
    try { await downloadMarriageBanns(app, ev, form.sundays) } catch (e) {
      console.error('Marriage banns PDF', e)
      setError('Could not create the PDF. Refresh the page and try again.')
    }
    setBusy(false)
  }
  const undo = () => {
    if (!window.confirm(`Undo “${stage.label}”?`)) return
    if (stage.key === 'pastoralApproval') run(() => recordMarriagePastoralApproval(app, null, by))
    else if (stage.key === 'directorMeeting') run(() => setMarriageStage(app.id, stage.key, null, by))
    else save(null)
  }

  const body = (() => {
    switch (stage.key) {
      case 'baptism': return (
        <div className="space-y-3">
          <Facts rows={[
            [sides.find((s) => s.side === 'applicant')?.label || 'Applicant', stage.baptismScope?.applicant === false ? 'Not required (not from our church)' : facts.baptised ? 'Baptised (PCS)' : facts.baptismInProcess ? 'Baptism in process (application submitted)' : 'No baptism on PCS'],
            [sides.find((s) => s.side === 'partner')?.label || 'Partner', stage.baptismScope?.partner === false ? 'Not required (partner not from our church)'
              : !facts.partnerInPcs ? (stage.baptismScope?.partner === true ? 'Not on PCS — add them to PCS to verify baptism' : 'Not on PCS — baptism proof checked at Verification')
              : facts.partnerBaptised ? 'Baptised (PCS)' : facts.partnerBaptismInProcess ? 'Baptism in process (application submitted)' : 'No baptism on PCS'],
          ]} />
          {stage.state === 'waived' && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">Baptism requirement waived{rec.reason ? `: ${rec.reason}` : ''}{rec.by ? ` — by ${rec.by}` : ''}{rec.completedAt ? `, ${fmt(rec.completedAt)}` : ''}.</p>}
          {stage.state !== 'done' && stage.state !== 'waived' && <p className="text-xs text-slate-500">Record the baptism on the PCS profile and this completes automatically.</p>}
        </div>
      )
      case 'membership': {
        // Same church-representation rule as Baptism: only our church's applicant(s).
        const scope = marriageMembershipScope(app, events, facts)
        const anyInProcess = (scope.applicant && facts.membershipInProcess && !facts.member)
          || (scope.partner && facts.partnerMembershipInProcess && !facts.partnerMember)
        return (
        <div className="space-y-3">
          <Facts rows={[
            [sides.find((s) => s.side === 'applicant')?.label || 'Applicant', scope.applicant
              ? churchMembershipLabel(facts.member, facts.membershipInProcess)
              : churchMembershipLabel(facts.member, facts.membershipInProcess, 'Not required (not from our church)')],
            [sides.find((s) => s.side === 'partner')?.label || 'Partner', !scope.partner
              ? churchMembershipLabel(facts.partnerInPcs && facts.partnerMember, facts.partnerInPcs && facts.partnerMembershipInProcess, false)
              : !facts.partnerInPcs ? 'Not on PCS — add them to PCS to verify membership'
              : churchMembershipLabel(facts.partnerMember, facts.partnerMembershipInProcess)],
          ]} />
          {stage.state === 'done' && anyInProcess && (
            <p className="text-xs text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">Passed with <b>{CHURCH_MEMBERSHIP_IN_PROCESS_LABEL}</b> — the marriage application moves on to Stage 3 while the Church Membership process continues.</p>
          )}
          {stage.state !== 'done' && <p className="text-xs text-slate-500">{NOT_CHURCH_MEMBER_LABEL} yet? Start <b>Initiate Membership Process</b> on the PCS profile — this stage passes as soon as the Church Membership is in process.</p>}
          {canEdit && stage.state !== 'done' && (
            <div className="rounded-xl border border-slate-200 p-3 space-y-2">
              <Field label="Verified by Caring (e.g. member of a partner church)">
                <input value={form.note} onChange={(e) => set('note', e.target.value)} placeholder="How membership was verified" className={inp} />
              </Field>
              <button type="button" disabled={busy || !form.note.trim()} onClick={() => save({ note: form.note.trim() })} className={PRIMARY}>Mark Membership Verified</button>
            </div>
          )}
        </div>
        )
      }
      case 'application': return (
        <div className="space-y-3">
          <Facts rows={[
            ['Marriage event', ev ? [ev.batchCode, fmt(ev.date)].filter(Boolean).join(' · ') || 'Linked' : 'Not linked — add the couple in Caring → Events'],
            ['Form', app.status === 'pending' ? 'Link sent — not submitted yet' : `Submitted ${fmt(app.submittedAt)}`],
            ['Suggested changes', `${(app.changeRequests || []).filter((r) => r.status === 'pending').length} pending review`],
            ...sides.map((s) => [`${s.label} (Official Name)`, s.name]),
          ]} />
          {/* Accept / Reject each suggestion; 0 pending completes Stage 3 by itself. */}
          <MarriageChangeReview app={app} canDecide={!!rights.canCaring} by={by} />
        </div>
      )
      case 'verification': {
        // Editable at any time (documents can be brought to the office before the form
        // is submitted); PCS records pre-fill what is already known. Partner-only
        // baptism proof is not asked when that person is not from our church.
        const bScope = stages[0]?.baptismScope || {}
        const mScope = marriageMembershipScope(app, events, facts)
        const auto = verificationDefaults(stages, facts, mScope)
        const vf = { ...auto, ...form }
        const baptismNeeded = (side) => (side === 'partner' ? bScope.partner : bScope.applicant) !== false
        const notOursLabel = (side) => side === 'partner' ? 'Not required (partner not from our church)' : 'Not required (not from our church)'
        const missing = [
          ...sides.flatMap((s) => [
            ...idCheckMissing(marriageIdCheck(vf, s.side), s.name).map((m) => `${s.label}: ${m}`),
            !vf[`${s.side}IdOk`] ? `${s.label}'s Legal ID seen` : '',
            baptismNeeded(s.side) && (!vf[`${s.side}Baptism`] || !vf[`${s.side}BaptismOk`]) ? `${s.label}'s baptism proof` : '',
          ]),
          !vf.membershipProof || !vf.membershipOk ? 'Membership' : '',
        ].filter(Boolean)
        const record = () => ({
          ...pick(vf, VERIFY_KEYS),
          ...Object.fromEntries(sides.filter((s) => !baptismNeeded(s.side)).map((s) => [`${s.side}Baptism`, notOursLabel(s.side)])),
        })
        return (
        <div className="space-y-3">
          {sides.map((s) => (
            <div key={s.side} className="rounded-xl border border-slate-200 p-3 space-y-2">
              <p className="text-xs font-extrabold uppercase tracking-wider text-slate-600">{s.label} — {s.name}</p>
              <IdCheckFields name={s.name} value={marriageIdCheck(vf, s.side)} disabled={!canVerify}
                onChange={(patch) => setForm((f) => ({ ...f, ...marriageIdPatch(s.side, patch) }))}
                mismatchHelp="Correct the Official Name on their PCS profile (or accept their suggested change) before verifying." />
              <div>
                {baptismNeeded(s.side) ? (
                  <Field label="Baptism proof">
                    <select disabled={!canVerify} value={vf[`${s.side}Baptism`]} onChange={(e) => set(`${s.side}Baptism`, e.target.value)} className={inp}>
                      <option value="">Select…</option>
                      {[...new Set([IN_HOUSE_BAPTISM_PROOF, 'Baptism Certificate', 'Baptism Declaration', 'PCS baptism record', ...(stages[0].state === 'waived' ? ['Baptism Waiver (Stage 1)'] : []), ...(vf[`${s.side}Baptism`] ? [vf[`${s.side}Baptism`]] : [])])].map((t) => <option key={t}>{t}</option>)}
                    </select>
                  </Field>
                ) : (
                  <Field label="Baptism proof"><p className="min-h-[40px] px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-500">{notOursLabel(s.side)}</p></Field>
                )}
              </div>
              <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input type="checkbox" disabled={!canVerify} checked={!!vf[`${s.side}IdOk`]} onChange={(e) => set(`${s.side}IdOk`, e.target.checked)} className="w-4 h-4 accent-indigo-600" />
                Legal ID seen &amp; verified
              </label>
              {baptismNeeded(s.side) && (
                <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input type="checkbox" disabled={!canVerify} checked={!!vf[`${s.side}BaptismOk`]} onChange={(e) => set(`${s.side}BaptismOk`, e.target.checked)} className="w-4 h-4 accent-indigo-600" />
                  Baptism proof verified
                  {auto[`${s.side}BaptismOk`] && form[`${s.side}BaptismOk`] === undefined && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">From PCS</span>}
                </label>
              )}
            </div>
          ))}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <p className="text-xs font-extrabold uppercase tracking-wider text-slate-600">Membership Verification</p>
            <Field label="Checked against">
              <select disabled={!canVerify} value={vf.membershipProof} onChange={(e) => set('membershipProof', e.target.value)} className={inp}>
                <option value="">Select…</option>{[...new Set([CHURCH_MEMBER_LABEL, CHURCH_MEMBERSHIP_IN_PROCESS_LABEL, 'Membership card', 'Membership verified at Stage 2', ...(vf.membershipProof ? [vf.membershipProof] : [])])].map((t) => <option key={t}>{t}</option>)}
              </select>
            </Field>
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input type="checkbox" disabled={!canVerify} checked={!!vf.membershipOk} onChange={(e) => set('membershipOk', e.target.checked)} className="w-4 h-4 accent-indigo-600" />
              Membership verified
              {auto.membershipOk && form.membershipOk === undefined && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">From PCS</span>}
            </label>
          </div>
          {MARRIAGE_DOCUMENTS.filter((d) => marriageInHouseBaptism(app, d)).map((d) => (
            <p key={d.key} className="text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              ✓ {sides.find((s) => s.role === d.role)?.name || sides[d.role === 'bride' ? 0 : 1]?.name}: {marriageInHouseBaptism(app, d)} · certificate not required
            </p>
          ))}
          <Attachments app={app} sides={sides} />
          <SharedDocumentsPanel app={app} compact />
          {canVerify && <>
            {missing.length > 0 && <p className="text-[11px] text-amber-700">Still to verify: {missing.join(', ')}</p>}
            {!isCur && <p className="text-[11px] text-slate-500">Earlier stages are still open — you can verify the documents now; the pipeline moves on to Stage 5 once they are done.</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => save({ ...record(), status: 'scheduled' }, undefined, 'Progress saved.')} className={SECONDARY}>Save progress</button>
              <button type="button" disabled={busy || missing.length > 0} onClick={() => save(record())} className={PRIMARY}>Mark Verified</button>
            </div>
          </>}
        </div>
        )
      }
      case 'directorMeeting': return (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Field label="Meeting date"><input type="date" disabled={!canEdit} value={form.date} onChange={(e) => set('date', e.target.value)} className={inp} /></Field>
            <Field label="Caring Director"><input disabled={!canEdit} value={form.director} onChange={(e) => set('director', e.target.value)} className={inp} /></Field>
          </div>
          <div className="rounded-xl border border-violet-200 bg-violet-50/50 p-3 space-y-2">
            <p className="text-xs font-extrabold uppercase tracking-wider text-violet-800">Agenda (required): Schedule Premarital Counselling</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Field label="Premarital Counsellor"><input disabled={!canEdit} value={form.counsellorName} onChange={(e) => set('counsellorName', e.target.value)} className={inp} /></Field>
              <Field label="Counselling Centre"><input disabled={!canEdit} value={form.counsellingCentre} onChange={(e) => set('counsellingCentre', e.target.value)} className={inp} /></Field>
            </div>
            <Field label="Counselling schedule / dates" hint="e.g. 4 sessions: 12, 19, 26 Jan & 2 Feb, 7 pm">
              <input disabled={!canEdit} value={form.counsellingSchedule} onChange={(e) => set('counsellingSchedule', e.target.value)} className={inp} />
            </Field>
            <p className="text-[11px] text-violet-700">Saved onto the application form (counsellor &amp; centre).</p>
          </div>
          <Field label="Meeting notes"><textarea rows={3} disabled={!canEdit} value={form.notes} onChange={(e) => set('notes', e.target.value)} className={`${inp} resize-none`} /></Field>
          {canEdit && (() => {
            const agendaOk = form.counsellorName.trim() && form.counsellingCentre.trim() && form.counsellingSchedule.trim()
            const rec2 = pick(form, ['date', 'director', 'counsellorName', 'counsellingCentre', 'counsellingSchedule', 'notes'])
            return <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || !form.date} onClick={() => save({ ...rec2, status: 'scheduled' })} className={SECONDARY}>Save as scheduled</button>
              <button type="button" disabled={busy || !form.date || !agendaOk} onClick={() => run(() => recordMarriageDirectorMeeting(app, rec2, by))} className={PRIMARY}>Meeting held · Counselling scheduled</button>
              {!agendaOk && <p className="w-full text-[11px] text-amber-700">Fill the counsellor, centre and schedule to complete this meeting.</p>}
            </div>
          })()}
        </div>
      )
      case 'cellLeaderSigning': {
        const endorse = app.cellLeaderEndorsement || {}
        const req = app.cellLeaderRequest || {}
        const cellName = marriageFieldValue(app, 'cellName') || cellGroup?.cellName || ''
        const leader = marriageFieldValue(app, 'cellLeaderName') || cellGroup?.leader || ''
        return (
          <div className="space-y-3">
            <Facts rows={[['Cell', cellName || '—'], ['Cell Leader', leader || '—'],
              ['Request', req.status ? `${req.status}${req.recipientName ? ` · ${req.recipientName}` : ''}${req.requestedAt ? ` · ${fmt(req.requestedAt)}` : ''}` : 'Not sent']]} />
            {endorse.status === 'endorsed' && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800 space-y-1">
                <p className="font-bold">✓ {endorse.method === 'digital' ? 'Signed digitally' : 'Physical signature recorded'}{endorse.leaderName ? ` by ${endorse.leaderName}` : ''} · {fmt(endorse.at)}</p>
                {endorse.notes && <p className="text-xs">{endorse.notes}</p>}
                {endorse.recordedBy && <p className="text-xs text-emerald-700">Recorded by {endorse.recordedBy}</p>}
                {(endorse.signatureDataUrl || endorse.signedPageDataUrl) && <img src={endorse.signatureDataUrl || endorse.signedPageDataUrl} alt="Cell Leader signature" className="max-h-24 bg-white border border-emerald-200 rounded" />}
                {!roleBlock && <button type="button" disabled={busy} onClick={() => { if (window.confirm('Clear the Cell Leader signature?')) run(() => recordMarriageCellSignoffByStaff(app, { endorsed: false, by })) }} className="text-xs font-bold text-red-600 hover:underline">Clear signature</button>}
              </div>
            )}
            {canEdit && endorse.status !== 'endorsed' && <>
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-2">
                <p className="text-xs font-bold text-indigo-900">Digital signature</p>
                <p className="text-[11px] text-slate-600">Sends a request to the Cell Leader's My Workspace; they sign there.</p>
                <button type="button" disabled={busy || !leader} onClick={() => run(() => requestMarriageCellSignoff(app, {
                  coupleName: sides.map((s) => s.name).filter(Boolean).join(' & '), cellName,
                  cellGroup: cellGroup?.id || app.prefill?.cellGroupId ? { id: cellGroup?.id || app.prefill?.cellGroupId, cellId: cellGroup?.cellId || '', cellName } : null,
                  cellLeaderName: leader, leaderPersonId: cellGroup?.leaderPersonId || app.prefill?.cellLeaderPersonId || '', by,
                }), ({ account }) => (account ? `Sent to ${leader}'s My Workspace.` : `Saved, but ${leader} has no app account we could match — ask them directly, or record the physical signature below.`))}
                  className={PRIMARY}>{req.status === 'Requested' ? 'Re-send to Cell Leader' : 'Send to Cell Leader'}</button>
              </div>
              <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                <p className="text-xs font-bold text-slate-800">Physical signature on the printed form</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Field label="Signed by"><input value={form.leaderName} onChange={(e) => set('leaderName', e.target.value)} placeholder={leader} className={inp} /></Field>
                  <Field label="Signed on"><input type="date" value={form.signedOn} onChange={(e) => set('signedOn', e.target.value)} className={inp} /></Field>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-700 cursor-pointer">
                  {form.image ? 'Replace photo of signed page' : 'Attach photo of signed page (optional)'}
                  <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
                    const file = e.target.files?.[0]; if (!file) return
                    try { set('image', await imageFileToDataUrl(file, 1000, 0.6)) } catch { setError('Could not read that image.') }
                  }} />
                </label>
                {form.image && <img src={form.image} alt="" className="max-h-24 border border-slate-200 rounded" />}
                <button type="button" disabled={busy} onClick={() => run(() => recordMarriageCellSignoffByStaff(app, {
                  leaderName: form.leaderName.trim() || leader, signedOn: form.signedOn, imageDataUrl: form.image, by,
                }))} className={SECONDARY}>Record physical signature</button>
              </div>
            </>}
          </div>
        )
      }
      case 'boardApproval': return (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Field label="Decision">
              <select disabled={!canEdit} value={form.decision} onChange={(e) => set('decision', e.target.value)} className={inp}>
                <option value="">Select…</option>{BOARD_DECISIONS.map((d) => <option key={d}>{d}</option>)}
              </select>
            </Field>
            <Field label="Board meeting date"><input type="date" disabled={!canEdit} value={form.date} onChange={(e) => set('date', e.target.value)} className={inp} /></Field>
          </div>
          <Field label="Remarks"><textarea rows={3} disabled={!canEdit} value={form.remarks} onChange={(e) => set('remarks', e.target.value)} className={`${inp} resize-none`} /></Field>
          {canEdit && <button type="button" disabled={busy || !form.decision || !form.date || (form.decision === 'Deferred' && !form.remarks.trim())}
            onClick={() => save({ ...pick(form, ['decision', 'date', 'remarks']), status: form.decision === 'Approved' ? 'completed' : 'deferred' })}
            className={PRIMARY}>Save Board Decision</button>}
          {canEdit && form.decision === 'Deferred' && <p className="text-[11px] text-amber-700">Deferred keeps the pipeline on this stage; add remarks on what's needed.</p>}
        </div>
      )
      case 'firstLadyMeeting': return (
        <div className="space-y-3">
          <Field label="Meet-up date"><input type="date" disabled={!canEdit} value={form.date} onChange={(e) => set('date', e.target.value)} className={inp} /></Field>
          <Field label="Notes"><textarea rows={3} disabled={!canEdit} value={form.notes} onChange={(e) => set('notes', e.target.value)} className={`${inp} resize-none`} /></Field>
          {canEdit && <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || !form.date} onClick={() => save({ ...pick(form, ['date', 'notes']), status: 'scheduled' })} className={SECONDARY}>Save as scheduled</button>
            <button type="button" disabled={busy || !form.date} onClick={() => save(pick(form, ['date', 'notes']))} className={PRIMARY}>Mark Meet-up Completed</button>
          </div>}
        </div>
      )
      case 'pastoralApproval': return (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Field label="Approved by"><input disabled={!canEdit} value={form.approvedBy} onChange={(e) => set('approvedBy', e.target.value)} className={inp} /></Field>
            <Field label="Date"><input type="date" disabled={!canEdit} value={form.date} onChange={(e) => set('date', e.target.value)} className={inp} /></Field>
          </div>
          <Field label="Remarks"><textarea rows={2} disabled={!canEdit} value={form.remarks} onChange={(e) => set('remarks', e.target.value)} className={`${inp} resize-none`} /></Field>
          {canEdit && <button type="button" disabled={busy || !form.approvedBy.trim()} onClick={() => run(() => recordMarriagePastoralApproval(app, pick(form, ['approvedBy', 'date', 'remarks']), by))} className={PRIMARY}>Give Pastoral Approval</button>}
        </div>
      )
      case 'engagement': return (
        <Facts rows={engEv ? [
          ['Engagement event', engEv.batchCode || 'Linked'], ['Date', fmt(engEv.date) || 'To be fixed'], ['Venue', engEv.venue || '—'],
          ['Status', engEv.status === 'completed' ? 'Completed' : 'Scheduled'],
        ] : [['Engagement', marriageFieldValue(app, 'preferredEngagementDate')
          ? `Preferred ${fmt(marriageFieldValue(app, 'preferredEngagementDate'))} — create a Marriage Engagement event in Caring → Events`
          : 'Not applicable — no engagement event or preferred date']]} />
      )
      case 'banns': {
        const missing = marriageBannsMissing(app, ev)
        const noName = sides.some((s) => !s.name)
        return (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">Banns of marriage for <b>{sides.map((s) => s.name).filter(Boolean).join(' & ')}</b> (Official Names).</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {['1st', '2nd', '3rd'].map((label, i) => (
              <Field key={label} label={`${label} Sunday`}>
                <input type="date" disabled={!canEdit} value={form.sundays[i] || ''} onChange={(e) => set('sundays', form.sundays.map((d, j) => (j === i ? e.target.value : d)))} className={inp} />
              </Field>
            ))}
          </div>
          {(isCur || stage.finished) && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
              <p className="text-xs text-slate-600">One-page notice to read out or display, filled in from the application. Sundays left empty above are blank on it.</p>
              {missing.length > 0 && <p className="text-xs text-amber-800">Not on the application, so left out: {missing.join(', ')}.</p>}
              <button type="button" disabled={busy || noName} onClick={downloadBanns} className={`${SECONDARY} bg-white`}>Download Banns (PDF)</button>
              {noName && <p className="text-xs text-red-600">Both names are needed before the banns can be downloaded.</p>}
            </div>
          )}
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" disabled={!canEdit} checked={!!form.cleared} onChange={(e) => set('cleared', e.target.checked)} className="w-4 h-4 accent-indigo-600" />
            Banns cleared — no objections raised
          </label>
          <Field label="Notes"><input disabled={!canEdit} value={form.notes} onChange={(e) => set('notes', e.target.value)} className={inp} /></Field>
          {canEdit && <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || !form.sundays.some(Boolean)} onClick={() => save({ ...pick(form, ['sundays', 'cleared', 'notes']), status: 'scheduled' })} className={SECONDARY}>Save progress</button>
            <button type="button" disabled={busy || form.sundays.filter(Boolean).length < 3 || !form.cleared} onClick={() => save(pick(form, ['sundays', 'cleared', 'notes']))} className={PRIMARY}>Banns Cleared</button>
          </div>}
        </div>
        )
      }
      case 'marriage': return (
        <Facts rows={ev ? [
          ['Marriage event', ev.batchCode || 'Linked'], ['Solemnization date', fmt(ev.date) || 'To be fixed'], ['Venue', ev.venue || '—'],
          ['Officiating pastor', ev.officiant || '—'], ['Status', ev.status === 'completed' ? 'Completed' : 'Scheduled'],
        ] : [['Marriage event', 'Not linked — add the couple in Caring → Events']]} />
      )
      case 'certificate': {
        const row = coupleRow(app, ev)
        const certNo = form.certificateNo || [ev?.batchCode, row?.serialNo ? serialLabel(row.serialNo) : ''].filter(Boolean).join('-')
        return (
          <div className="space-y-3">
            <Facts rows={[['Couple (Official Names)', sides.map((s) => s.name).filter(Boolean).join(' & ')],
              ['Solemnized', [fmt(ev?.date), ev?.venue].filter(Boolean).join(' · ') || '—'], ['Officiating pastor', ev?.officiant || '—'],
              ['Event / serial', [ev?.batchCode, row?.serialNo ? serialLabel(row.serialNo) : ''].filter(Boolean).join(' · ') || '—']]} />
            <button type="button" disabled={!ev} onClick={() => setCertPreview(true)} className={SECONDARY}>
              Preview Certificate
            </button>
            {!ev && <p className="text-[11px] text-slate-400">Add the couple to a Marriage event to fill the date, venue and minister.</p>}
            {certPreview && <MarriageCertificatePreview certificates={marriageCertificateData(app, ev)} onClose={() => setCertPreview(false)} />}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Field label="Certificate No."><input disabled={!canEdit} value={form.certificateNo} placeholder={certNo} onChange={(e) => set('certificateNo', e.target.value)} className={inp} /></Field>
              <Field label="Issue date"><input type="date" disabled={!canEdit} value={form.issuedAt} onChange={(e) => set('issuedAt', e.target.value)} className={inp} /></Field>
              <Field label="Handed over to"><input disabled={!canEdit} value={form.handedTo} onChange={(e) => set('handedTo', e.target.value)} className={inp} /></Field>
            </div>
            {canEdit && <button type="button" disabled={busy || !form.issuedAt} onClick={() => save({ certificateNo: form.certificateNo.trim() || certNo, issuedAt: form.issuedAt, handedTo: form.handedTo.trim() })} className={PRIMARY}>Record Certificate Issued</button>}
          </div>
        )
      }
      default: return null
    }
  })()

  return createPortal(
    <div className="fixed inset-0 z-[95] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="w-full sm:max-w-xl max-h-[90vh] overflow-y-auto bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-[#1e3a5f] text-white px-5 py-3 flex items-center gap-3">
          <span className="w-7 h-7 rounded-full bg-white/15 flex items-center justify-center text-xs font-black">{stage.n}</span>
          <div className="flex-1 min-w-0">
            <p className="font-bold truncate">{stage.label}</p>
            <p className="text-[11px] text-blue-100 truncate">{STATE_LABEL[stage.state]}{stage.note ? ` · ${stage.note}` : ''}</p>
          </div>
          <button type="button" onClick={onClose} className="px-2 py-1 rounded-lg text-white/80 hover:bg-white/15 text-sm font-bold" aria-label="Close">✕</button>
        </div>
        <div className="p-5 space-y-3">
          <p className="text-xs text-slate-500">{stage.detail}</p>
          {body}
          {!isCur && !stage.finished && !canVerify && <p className="text-[11px] text-slate-400">{turnBlock}</p>}
          {isCur && turnBlock && <p className="text-[11px] text-slate-400">{turnBlock}</p>}
          {msg && <p className="text-xs font-semibold text-emerald-700">{msg}</p>}
          {error && <p className="text-xs font-semibold text-red-600">{error}</p>}
          {canUndo && <button type="button" disabled={busy} onClick={undo} className="text-xs font-semibold text-slate-500 hover:text-red-600">Undo this stage</button>}
        </div>
      </div>
    </div>,
    document.body,
  )
}

const VERIFY_KEYS = ['applicantIdType', 'applicantIdNumber', 'applicantNameMatch', 'applicantCheckedName', 'applicantIdOk', 'applicantBaptism', 'applicantBaptismOk', 'partnerIdType', 'partnerIdNumber', 'partnerNameMatch', 'partnerCheckedName', 'partnerIdOk', 'partnerBaptism', 'partnerBaptismOk', 'membershipProof', 'membershipOk']
const IN_HOUSE_BAPTISM_PROOF = 'Baptised at River of Life Christian Church (PCS)'

/**
 * Stage 4 pre-fill from what PCS already shows: baptism (ours → no certificate needed;
 * elsewhere but recorded on PCS → PCS baptism record) and Church Membership (member or
 * in process, for whoever Stage 2 requires). Staff can change any of it.
 */
function verificationDefaults(stages, facts = {}, mScope = {}) {
  const d = {}
  const baptism = (side, baptised, inHouse) => {
    if (inHouse) { d[`${side}Baptism`] = IN_HOUSE_BAPTISM_PROOF; d[`${side}BaptismOk`] = true }
    else if (baptised) { d[`${side}Baptism`] = 'PCS baptism record'; d[`${side}BaptismOk`] = true }
  }
  baptism('applicant', !!facts.baptised, !!facts.baptisedInHouse)
  if (facts.partnerInPcs) baptism('partner', !!facts.partnerBaptised, !!facts.partnerBaptisedInHouse)
  const want = [mScope.applicant && [facts.member, facts.membershipInProcess], mScope.partner && [facts.partnerInPcs && facts.partnerMember, facts.partnerInPcs && facts.partnerMembershipInProcess]].filter(Boolean)
  const stage2 = stages.find((s) => s.key === 'membership')
  if (want.length && want.every(([m]) => m)) { d.membershipProof = CHURCH_MEMBER_LABEL; d.membershipOk = true }
  else if (want.length && want.every(([m, p]) => m || p)) { d.membershipProof = CHURCH_MEMBERSHIP_IN_PROCESS_LABEL; d.membershipOk = true }
  else if (stage2?.rec?.status === 'completed') { d.membershipProof = 'Membership verified at Stage 2'; d.membershipOk = true }
  return d
}
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k] ?? '']))

function initialForm(key, app, rec) {
  const ans = (k) => marriageFieldValue(app, k)
  switch (key) {
    case 'baptism': return { reason: rec.reason || '' }
    case 'membership': return { note: rec.note || '' }
    // Only what was saved; blanks fall back to the PCS defaults (verificationDefaults).
    case 'verification': return Object.fromEntries(VERIFY_KEYS.filter((k) => rec[k] !== undefined && rec[k] !== '').map((k) => [k, rec[k]]))
    case 'directorMeeting': return {
      date: rec.date || '', director: rec.director || '', notes: rec.notes || '',
      counsellorName: rec.counsellorName || ans('counsellorName') || '', counsellingCentre: rec.counsellingCentre || ans('counsellingCentre') || '',
      counsellingSchedule: rec.counsellingSchedule || ans('counsellingSchedule') || '',
    }
    case 'cellLeaderSigning': return { leaderName: '', signedOn: today(), image: '' }
    case 'boardApproval': return { decision: rec.decision || '', date: rec.date || today(), remarks: rec.remarks || '' }
    case 'firstLadyMeeting': return { date: rec.date || '', notes: rec.notes || '' }
    case 'pastoralApproval': return { approvedBy: rec.approvedBy || '', date: rec.date || today(), remarks: rec.remarks || '' }
    case 'banns': return { sundays: [0, 1, 2].map((i) => rec.sundays?.[i] || ''), cleared: !!rec.cleared, notes: rec.notes || '' }
    case 'certificate': return { certificateNo: rec.certificateNo || '', issuedAt: rec.issuedAt || today(), handedTo: rec.handedTo || '' }
    default: return {}
  }
}

function Facts({ rows }) {
  return (
    <dl className="rounded-xl border border-slate-200 divide-y divide-slate-100">
      {rows.map(([k, v]) => (
        <div key={k} className="flex gap-3 px-3 py-2 text-sm">
          <dt className="w-40 shrink-0 text-[11px] font-bold uppercase tracking-wider text-slate-400 pt-0.5">{k}</dt>
          <dd className="min-w-0 text-slate-800 break-words">{v || '—'}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Documents the applicant attached on the form (copies). */
function Attachments({ app, sides }) {
  const docs = app.applicant?.documents || {}
  const list = [
    ['identityCard', 'Identity card'], ['membershipCard', 'Membership card'],
    ['baptismBride', `Baptism certificate — ${sides.find((s) => s.role === 'bride')?.label || 'Bride'}`],
    ['baptismGroom', `Baptism certificate — ${sides.find((s) => s.role === 'groom')?.label || 'Groom'}`],
  ].filter(([k]) => docs[k])
  // Documents taken from the shared vault show in SharedDocumentsPanel below.
  if (!list.length && Object.keys(app.sharedDocuments || {}).length) return null
  if (!list.length) return <p className="text-[11px] text-slate-400">No documents attached on the form — check the copies brought to the office.</p>
  return (
    <div className="flex flex-wrap gap-3">
      {list.map(([k, label]) => (
        <a key={k} href={docs[k]} download={`${k}.jpg`} className="w-24 text-center text-[10px] font-semibold text-slate-600 hover:text-indigo-700">
          <img src={docs[k]} alt="" className="w-24 h-20 object-cover rounded-lg border border-slate-200" />
          {label}
        </a>
      ))}
    </div>
  )
}
