import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getMarriageApplicationByToken, submitMarriageApplication } from '../services/firestore'
import { applicationHasCell, APPLICATION_LOCKED_TITLE, APPLICATION_LOCKED_TEXT } from '../utils/applicationCellGuard'
import {
  MARRIAGE_CHURCH_NAME, MARRIAGE_FORM_TITLE, MARRIAGE_INTRO_POINTS, MARRIAGE_DECLARATION_TEXT,
  MARRIAGE_APPLICANT_EXTRA_FIELDS, MARRIAGE_WEDDING_FIELDS, MARRIAGE_CELL_FIELDS, MARRIAGE_DOCUMENTS,
  MARRIAGE_DOCUMENTS_NOTE, MARRIAGE_FORM_APPLICANT_RELATIONS, MARRIAGE_PERM_ADDRESS_LABEL,
  marriagePersonFields, marriagePersonKey, marriageAgeFrom, marriageInHouseBaptism, hasValue,
} from '../constants/marriageForm'
import { imageFileToDataUrl } from '../utils/imageDataUrl'
import SignaturePad from '../components/SignaturePad'
import SharedDocNote from '../components/caring/SharedDocNote'
import FamilyDetailsSection from '../components/FamilyDetailsSection'
import { legalNamePayload, splitName } from '../utils/legalName'
import { coupleNameFields, hasCoupleNames } from '../utils/marriageCouple'
import SuggestChangeSheet from '../components/SuggestChangeSheet'
import { initialFamilyState, familyPayload } from '../utils/familyDetails'
import DateInput from '../components/DateInput'
import { AdditionalQuestionsSection, InlineQuestion } from '../components/applications/AdditionalQuestions'
import { missingCustomAnswers, customAnswersPayload, customAnswersFileChars } from '../constants/applicationFormQuestions'
import { applyFieldLayout, sectionItems, questionsInSection, EXTRA_SECTION } from '../constants/applicationFormLayout'
import useApplicationFormConfig from '../hooks/useApplicationFormConfig'

const fmtDate = (d) => {
  if (!d) return ''
  const dt = d instanceof Date ? d : new Date(d)
  return isNaN(dt.getTime()) ? String(d) : dt.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

// Everything is stored inside one Firestore doc (1 MB cap): photo + signature + documents.
const MAX_TOTAL_CHARS = 850_000

// Each side's fields on the official form (Bride / Groom): the applicant's side also
// keeps gender / marital status / email from PCS.
const SIDE_FIELDS = {
  applicant: [...MARRIAGE_APPLICANT_EXTRA_FIELDS, ...marriagePersonFields('applicant')],
  partner: marriagePersonFields('partner'),
}
const CELL_KEYS = MARRIAGE_CELL_FIELDS.map((f) => f.key)

// Public, signed-out page opened from the PCS marriage QR code — the church's official
// Marriage Application Form. Pre-filled values (PCS for the applicant, PCS for a partner
// who is on PCS, the linked Marriage event, the PCS cell) are locked with "Suggest
// Change"; everything else is asked.
export default function MarriageApply() {
  const [params] = useSearchParams()
  const token = params.get('token') || ''
  const [app, setApp] = useState(null)
  const [state, setState] = useState('loading') // loading | ready | locked | notReady | notFound | submitted
  const [answers, setAnswers] = useState({})
  const [photo, setPhoto] = useState('')
  const [signature, setSignature] = useState('')
  const [docs, setDocs] = useState({})
  const [agreed, setAgreed] = useState(false)
  const [extra, setExtra] = useState({}) // answers to the form's additional questions
  // "Suggest Change" requests on locked / pre-filled details (Pending Caring Review).
  const [changes, setChanges] = useState([])
  const [suggestFor, setSuggestFor] = useState(null) // { field, label, current, type }
  // Read-only snapshot of the PCS family (spouse / children) — shown and submitted as-is.
  const [family, setFamily] = useState({ spouse: {}, children: [] })
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!token) { setState('notFound'); return }
    getMarriageApplicationByToken(token)
      .then((a) => {
        if (!a) { setState('notFound'); return }
        setApp(a)
        setPhoto(a.photoDataUrl || '')
        // Documents already on file for this person (another application) are
        // pre-attached; the applicant only adds what is still missing.
        const shared = a.sharedDocuments || {}
        const ownCertKey = a.prefill?.applicantRole === 'bride' ? 'baptismBride' : a.prefill?.applicantRole === 'groom' ? 'baptismGroom' : ''
        setDocs({
          ...(shared.idProof?.url ? { identityCard: shared.idProof.url } : {}),
          ...(ownCertKey && a.prefill?.baptisedInHouse !== 'yes' && shared.baptismCertificate?.url ? { [ownCertKey]: shared.baptismCertificate.url } : {}),
        })
        setFamily(initialFamilyState(a.prefill))
        setAnswers({ formApplicantRelation: 'Self', preferredEngagementDate: a.prefill?.preferredEngagementDate || '' })
        // Opened only once the couple is on a Marriage event (the office stamps both
        // names on the link); older links wait until the office reopens them.
        setState(a.status !== 'pending' ? 'submitted' : !applicationHasCell(a) ? 'locked' : !hasCoupleNames(a.prefill) ? 'notReady' : 'ready')
      })
      // Permission-denied here means the link expired (rules stop serving it).
      .catch(() => setState('notFound'))
  }, [token])

  // Live Application Questions settings: added questions + built-in field edits / order
  // (a Bride / Groom field edit applies to both sides).
  const { questions: formQuestions, layout } = useApplicationFormConfig('marriage', app)
  const sideFields = (side) => applyFieldLayout('marriage', SIDE_FIELDS[side], layout)
  const weddingFields = applyFieldLayout('marriage', MARRIAGE_WEDDING_FIELDS, layout)
  const cellFields = applyFieldLayout('marriage', MARRIAGE_CELL_FIELDS, layout)
  const pre = app?.prefill || {}
  const partnerInPcs = hasValue(pre.partnerInPcs)
  // Locked = pre-filled: the applicant's side from PCS, the partner's only when the
  // partner is on PCS, the wedding date / place / church / pastor from the Marriage
  // event, the cell from PCS. Age and the counselling / notes answers are always asked.
  const isLocked = (f, side = '') => {
    if (f.age || !hasValue(pre[f.key])) return false
    if (side === 'partner') return partnerInPcs
    if (side === 'applicant') return true
    return !!f.event || CELL_KEYS.includes(f.key)
  }
  const sideAsk = (side) => sideFields(side).filter((f) => !isLocked(f, side))
  const askFields = [
    ...sideAsk('applicant'), ...sideAsk('partner'),
    ...weddingFields.filter((f) => !isLocked(f)), ...cellFields.filter((f) => !isLocked(f)),
  ].filter((f) => !f.age)
  const relation = answers.formApplicantRelation || 'Self'
  const missingRequired = [
    ...askFields.filter((f) => f.required && !hasValue(answers[f.key])).map((f) => f.label),
    ...(relation !== 'Self' && !hasValue(answers.formApplicantName) ? ['Name of the Applicant'] : []),
  ]
  // Both names are locked: they come from the Marriage event + PCS (Official Names).
  const nameFields = coupleNameFields(pre)
  const fullName = String(nameFields.find((f) => f.side === 'applicant')?.value || '').trim()
  const partnerName = String(nameFields.find((f) => f.side === 'partner')?.value || '').trim()
  const sideTitle = (f) => f.label.replace(/\s*\(Official Name\)\s*$/, '')
  const roleLabel = (role) => {
    if (pre.applicantRole) return role === 'bride' ? 'Bride' : 'Groom'
    return role === 'bride' ? 'Applicant' : 'Partner'
  }
  const docLabel = (d) => (d.role ? `${d.label} — ${roleLabel(d.role)}` : d.label)
  // The applicant's own documents already on file (shared across their applications).
  const sharedFor = (d) => {
    const shared = app?.sharedDocuments || {}
    if (d.key === 'identityCard') return shared.idProof || null
    if (d.role && d.role === pre.applicantRole) return shared.baptismCertificate || null
    return null
  }
  // Age: typed (override), else worked out from the date of birth shown on the form.
  const valueOf = (key) => (hasValue(answers[key]) ? answers[key] : pre[key] || '')
  const computedAge = (side) => marriageAgeFrom(valueOf(marriagePersonKey(side, 'dob')))

  const changeFor = (field) => changes.find((c) => c.field === field)
  const saveSuggestion = ({ suggested, note }) => {
    const f = suggestFor
    setChanges((list) => [
      ...list.filter((c) => c.field !== f.field),
      { id: `cr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, field: f.field, label: f.label,
        current: String(f.current || ''), suggested, note, status: 'pending', requestedAt: new Date().toISOString() },
    ])
    setSuggestFor(null)
  }
  const setAnswer = (key, v) => setAnswers((a) => ({ ...a, [key]: v }))
  // Attached documents that are just the shared copy (unchanged) vs. new uploads.
  const isSharedCopy = (k) => { const d = MARRIAGE_DOCUMENTS.find((x) => x.key === k); const sd = d && sharedFor(d); return !!sd?.url && docs[k] === sd.url }
  const ownDocs = () => Object.fromEntries(Object.entries(docs).filter(([k]) => !isSharedCopy(k)))
  const onFileDocKeys = () => Object.keys(docs).filter(isSharedCopy)
  const totalChars = () => (photo?.length || 0) + (signature?.length || 0) + Object.values(ownDocs()).reduce((n, v) => n + (v?.length || 0), 0)
    + customAnswersFileChars(formQuestions, extra)

  const submit = async () => {
    setError('')
    if (!fullName || !partnerName) { setError('This application is not ready yet. Please contact the church office.'); return }
    if (missingRequired.length) { setError(`Please fill: ${missingRequired.join(', ')}`); return }
    const extraMissing = missingCustomAnswers(formQuestions, extra)
    if (extraMissing.length) { setError(`Please answer: ${extraMissing.join(', ')}`); return }
    if (!agreed) { setError('Please tick the declaration.'); return }
    if (!signature) { setError('Please sign, or upload a signature image.'); return }
    if (totalChars() > MAX_TOTAL_CHARS) { setError('The photo, signature or document images are too large together. Please remove one or use smaller images.'); return }
    setSubmitting(true)
    try {
      // Only the applicant's own answers are sent; pre-filled values stay as they are.
      const applicant = Object.fromEntries(askFields.filter((f) => hasValue(answers[f.key])).map((f) => [f.key, String(answers[f.key]).trim()]))
      for (const side of ['applicant', 'partner']) {
        const k = marriagePersonKey(side, 'age')
        const age = String(answers[k] ?? '').trim() || computedAge(side)
        if (age) applicant[k] = age
      }
      // Names as locked on the link; a suggested correction waits for Caring.
      const myField = nameFields.find((f) => f.side === 'applicant')?.key
      const partnerField = nameFields.find((f) => f.side === 'partner')?.key
      Object.assign(applicant, legalNamePayload(splitName(fullName)), { legalNameConfirmed: !changeFor(myField) })
      const p = legalNamePayload(splitName(partnerName))
      Object.assign(applicant, {
        partnerFirstName: p.firstName, partnerMiddleName: p.middleName, partnerLastName: p.lastName,
        partnerLegalFullName: p.legalFullName, partnerNameConfirmed: !changeFor(partnerField),
        // Who filled in the form (Self → the applicant's Official Name).
        formApplicantRelation: relation,
        formApplicantName: relation === 'Self' ? fullName : String(answers.formApplicantName || '').trim(),
        // Documents pre-attached from the shared vault are not stored twice (1 MB doc cap):
        // they stay in sharedDocuments and are listed in documentsOnFile.
        documents: ownDocs(),
        ...(onFileDocKeys().length ? { documentsOnFile: onFileDocKeys() } : {}),
        // Children only — the partner becomes the spouse once the wedding is recorded.
        family: familyPayload(family, { includeSpouse: false }),
      })
      if (formQuestions.length) applicant.customAnswers = customAnswersPayload(formQuestions, extra)
      await submitMarriageApplication(token, { applicant, photoDataUrl: photo, signatureDataUrl: signature, changeRequests: changes })
      setApp((a) => ({ ...a, applicant, changeRequests: changes, photoDataUrl: photo, signatureDataUrl: signature, status: 'submitted', submittedAt: new Date() }))
      setState('submitted')
    } catch {
      setError('Could not submit. The link may have expired. Please contact the church office.')
    } finally {
      setSubmitting(false)
    }
  }

  const shell = (children) => (
    <div className="min-h-screen bg-slate-100 py-6 px-4">
      <div className="max-w-[720px] mx-auto bg-white rounded-2xl shadow-lg border border-slate-200 overflow-hidden">{children}</div>
    </div>
  )

  if (state === 'loading') return shell(<p className="p-10 text-center text-slate-400 text-sm">Loading your application…</p>)
  if (state === 'locked') return shell(
    <div className="p-10 text-center">
      <div className="w-12 h-12 mx-auto rounded-full bg-amber-100 text-amber-700 flex items-center justify-center text-xl">🔒</div>
      <p className="text-lg font-bold text-slate-800 mt-3">{APPLICATION_LOCKED_TITLE}</p>
      <p className="text-sm text-slate-500 mt-2">{APPLICATION_LOCKED_TEXT}</p>
    </div>
  )
  if (state === 'notReady') return shell(
    <div className="p-10 text-center">
      <div className="w-12 h-12 mx-auto rounded-full bg-amber-100 text-amber-700 flex items-center justify-center text-xl">🔒</div>
      <p className="text-lg font-bold text-slate-800 mt-3">Application not open yet</p>
      <p className="text-sm text-slate-500 mt-2">The church office is still setting up your wedding details. Please try this link again later, or contact the church office.</p>
    </div>
  )
  if (state === 'notFound') return shell(
    <div className="p-10 text-center">
      <p className="text-lg font-bold text-slate-800">This link isn't available</p>
      <p className="text-sm text-slate-500 mt-2">It may have expired or been withdrawn. Please contact the church office for a new link.</p>
    </div>
  )

  const input = (f, { placeholder } = {}) => {
    const needs = f.required && !hasValue(answers[f.key])
    const cls = `w-full px-3 py-2.5 rounded-xl border text-sm focus:outline-none focus:ring-2 focus:ring-blue-300 ${needs ? 'border-amber-400 bg-amber-50' : 'border-slate-300 bg-white'}`
    if (f.options) {
      return (
        <select value={answers[f.key] || ''} onChange={(e) => setAnswer(f.key, e.target.value)} className={cls}>
          <option value="">Select…</option>
          {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      )
    }
    if (f.multiline) return <textarea rows={3} value={answers[f.key] || ''} onChange={(e) => setAnswer(f.key, e.target.value)} className={`${cls} resize-none`} />
    return <DateInput type={f.type || 'text'} placeholder={placeholder ?? f.placeholder ?? ''} value={answers[f.key] || ''} onChange={(e) => setAnswer(f.key, e.target.value)} className={cls} />
  }
  const fieldBox = (f, node, hint) => (
    <div key={f.key} className={f.wide ? 'sm:col-span-2' : ''}>
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">{f.label}{f.required && <span className="text-amber-600"> *</span>}</p>
      {node}
      {hint && <p className="text-[11px] text-slate-500 mt-1">{hint}</p>}
    </div>
  )
  // A locked value (names from the Marriage event, details from PCS) with "Suggest Change".
  const lockedCard = ({ field, label, value, type, wide, tone = 'emerald', hint = '' }) => {
    const pending = changeFor(field)
    const tones = { emerald: 'bg-emerald-50/60 border-emerald-200 text-emerald-700', slate: 'bg-slate-50 border-slate-300 text-slate-600' }
    return (
      <div key={field} className={`rounded-xl border px-3 py-2 ${tones[tone]} ${wide ? 'sm:col-span-2' : ''}`}>
        <div className="flex items-start justify-between gap-2">
          <p className="text-[10px] font-bold uppercase tracking-wider">🔒 {label}</p>
          <button type="button" onClick={() => setSuggestFor({ field, label, current: value, type })}
            className="shrink-0 text-[11px] font-bold text-blue-700 hover:underline">
            {pending ? 'Edit suggestion' : 'Suggest Change'}
          </button>
        </div>
        <p className="text-sm font-semibold text-slate-800 break-words">{type === 'date' ? fmtDate(value) : value}</p>
        {hint && <p className="text-[11px] text-slate-500">{hint}</p>}
        {pending && (
          <div className="mt-1.5 rounded-lg bg-amber-50 border border-amber-200 px-2 py-1.5">
            <p className="text-[11px] font-bold text-amber-800">Suggested: {type === 'date' ? fmtDate(pending.suggested) : pending.suggested} · Pending Caring review</p>
            {pending.note && <p className="text-[11px] text-amber-700 break-words">{pending.note}</p>}
            <button type="button" onClick={() => setChanges((list) => list.filter((c) => c.field !== field))}
              className="text-[11px] font-semibold text-slate-500 hover:text-slate-700">Remove suggestion</button>
          </div>
        )}
      </div>
    )
  }
  // One field: locked card when pre-filled, else an input. Age shows the worked-out value.
  const field = (f, side = '') => {
    if (isLocked(f, side)) return lockedCard({ field: f.key, label: f.label, value: pre[f.key], type: f.type, wide: f.wide, hint: f.hint })
    if (f.age) {
      const auto = computedAge(side)
      return fieldBox(f, input({ ...f, type: 'number' }, { placeholder: auto ? `${auto} years` : 'Years' }),
        auto ? (hasValue(answers[f.key]) ? `From date of birth: ${auto}. Clear to use it.` : 'Worked out from the date of birth. Type to change.') : '')
    }
    return fieldBox(f, input(f), f.hint)
  }
  // A section's fields + the added questions placed in it, in the saved order.
  const sectionNodes = (sectionKey, list) => sectionItems('marriage', sectionKey, list, formQuestions, layout).map((it) => (it.kind === 'field'
    ? field(it.f)
    : <InlineQuestion key={it.id} q={it.q} answers={extra} onChange={(k, v) => setExtra((m) => ({ ...m, [k]: v }))} />))
  const sectionTitle = (text, color = 'text-blue-700 border-blue-700') => (
    <h2 className={`text-[11px] font-extrabold uppercase tracking-[0.15em] border-b-2 pb-1 ${color}`}>{text}</h2>
  )

  // Bride / Groom block — the same fields for both, permanent address grouped.
  const personSection = (nf) => {
    const side = nf.side
    const fields = sideFields(side)
    const main = fields.filter((f) => f.group !== 'perm')
    const perm = fields.filter((f) => f.group === 'perm')
    const isPartner = side === 'partner'
    const rose = nf.label.startsWith('Bride')
    return (
      <section key={nf.key}>
        {sectionTitle(`${sideTitle(nf)}${side === 'applicant' ? ' (you)' : ''}`, rose ? 'text-rose-700 border-rose-700' : 'text-sky-700 border-sky-700')}
        <p className="text-xs text-slate-500 mt-3">
          {!isPartner
            ? <>Details from the church's records are locked. If anything is wrong, tap <b>Suggest Change</b>: the Caring team will check it before it is changed.</>
            : partnerInPcs
              ? <>Your partner is in the church's records, so their details are locked. If anything is wrong, tap <b>Suggest Change</b>: the Caring team will check it before it is changed.</>
              : <>Your partner's name comes from the church's Marriage event and is locked. Please fill in their other details.</>}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
          {lockedCard({ field: nf.key, label: `Official Name of the ${sideTitle(nf)}`, value: nf.value, wide: true, tone: 'slate' })}
          {main.map((f) => field(f, side))}
        </div>
        <p className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 mt-4">{MARRIAGE_PERM_ADDRESS_LABEL}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2">
          {perm.map((f) => field(f, side))}
        </div>
      </section>
    )
  }

  return shell(<>
    {suggestFor && (
      <SuggestChangeSheet label={suggestFor.label} current={suggestFor.type === 'date' ? fmtDate(suggestFor.current) : suggestFor.current}
        type={suggestFor.type} initial={changeFor(suggestFor.field)} onCancel={() => setSuggestFor(null)} onSave={saveSuggestion} />
    )}
    <div className="bg-[#1e3a5f] px-5 py-5 text-white">
      <p className="text-[11px] font-black tracking-[0.12em] text-blue-200">{MARRIAGE_CHURCH_NAME}</p>
      <h1 className="text-xl font-extrabold mt-1">{MARRIAGE_FORM_TITLE}</h1>
      {(fullName || partnerName) && <p className="text-sm text-blue-100 mt-1">{[fullName, partnerName].filter(Boolean).join(' & ')}</p>}
    </div>

    {state === 'submitted' ? (
      <div className="p-6 text-center space-y-3">
        <div className="w-14 h-14 mx-auto rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center text-2xl">✓</div>
        <p className="text-lg font-bold text-slate-800">Application submitted</p>
        <p className="text-sm text-slate-500">Thank you{fullName ? `, ${fullName}` : ''}. The Pastoral Office will contact you about counselling and the wedding date.</p>
      </div>
    ) : (
      <div className="p-5 space-y-6">
        {/* Applicant & photo header */}
        <div className="flex gap-4 items-start">
          <label className="w-24 h-28 flex-shrink-0 rounded-xl border-2 border-dashed border-slate-300 flex items-center justify-center overflow-hidden cursor-pointer bg-slate-50 hover:border-slate-400">
            {photo ? <img src={photo} alt="" className="w-full h-full object-cover" /> : <span className="text-[11px] text-slate-400 text-center px-2">Tap to add a passport-size photo</span>}
            <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
              const file = e.target.files?.[0]; if (!file) return
              try { setPhoto(await imageFileToDataUrl(file)) } catch { setError('Could not read that photo.') }
            }} />
          </label>
          <div className="flex-1 min-w-0 space-y-3">
            <SharedDocNote doc={app?.sharedDocuments?.photo} current={photo} what="photo" />
            {fieldBox({ key: 'formApplicantRelation', label: 'Applicant Relationship', required: true },
              <div className="flex flex-wrap gap-2">
                {MARRIAGE_FORM_APPLICANT_RELATIONS.map((r) => (
                  <button key={r} type="button" onClick={() => setAnswer('formApplicantRelation', r)}
                    className={`min-h-[40px] px-4 rounded-xl border text-sm font-semibold ${relation === r ? 'bg-[#1e3a5f] border-[#1e3a5f] text-white' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                    {r}
                  </button>
                ))}
              </div>)}
            {relation === 'Self'
              ? <div className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-2">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-600">🔒 Name of the Applicant</p>
                  <p className="text-sm font-semibold text-slate-800 break-words">{fullName}</p>
                </div>
              : fieldBox({ key: 'formApplicantName', label: 'Name of the Applicant', required: true }, input({ key: 'formApplicantName', label: 'Name of the Applicant', required: true }))}
          </div>
        </div>
        <ul className="list-disc pl-4 space-y-1.5 text-[13px] text-slate-700 leading-snug">
          {MARRIAGE_INTRO_POINTS.map((p) => <li key={p}>{p}</li>)}
        </ul>

        {nameFields.map((nf) => personSection(nf))}

        <section>
          {sectionTitle('Marriage, Engagement & Counselling', 'text-violet-700 border-violet-700')}
          <p className="text-xs text-slate-500 mt-3">The wedding date, place, presiding church and pastor come from the church's Marriage event when it has them.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            {sectionNodes('wedding', weddingFields)}
          </div>
        </section>

        <section>
          {sectionTitle('Cell Meeting', 'text-teal-700 border-teal-700')}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            {sectionNodes('cell', cellFields)}
          </div>
          <p className="text-xs text-slate-500 mt-2">Your cell leader's signature / approval is collected by the Caring team after you submit.</p>
        </section>

        <FamilyDetailsSection value={family} showSpouse={false} title="Your children (if any)" />

        <section>
          {sectionTitle('Documents', 'text-amber-700 border-amber-700')}
          <p className="text-xs text-slate-500 mt-3">Attach a photo or scan of each (optional — you can also bring copies to the office). <b>{MARRIAGE_DOCUMENTS_NOTE}</b></p>
          <ol className="mt-3 space-y-2">
            {MARRIAGE_DOCUMENTS.map((d, i) => (marriageInHouseBaptism(app, d) ? (
              // Baptised at our church: the church has the record, nothing to attach.
              <li key={d.key} className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                <span className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 bg-emerald-100 text-emerald-700">✓</span>
                <span className="flex-1 min-w-0 text-sm text-slate-800">
                  {roleLabel(d.role)}: <b>{marriageInHouseBaptism(app, d)}</b>
                  <span className="block text-xs text-emerald-800">No baptism certificate needed.</span>
                </span>
              </li>
            ) : (
              <li key={d.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-200 px-3 py-2">
                <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${docs[d.key] ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{docs[d.key] ? '✓' : i + 1}</span>
                <span className="flex-1 min-w-0 text-sm text-slate-800">{docLabel(d)}</span>
                {docs[d.key] && <img src={docs[d.key]} alt="" className="w-10 h-10 object-cover rounded border border-slate-200" />}
                <label className="shrink-0 min-h-[36px] px-3 inline-flex items-center rounded-lg border border-slate-300 text-xs font-bold text-blue-700 cursor-pointer hover:bg-slate-50">
                  {docs[d.key] ? 'Replace' : 'Attach'}
                  <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
                    const file = e.target.files?.[0]; if (!file) return
                    try { const url = await imageFileToDataUrl(file, 1000, 0.6); setDocs((x) => ({ ...x, [d.key]: url })) } catch { setError('Could not read that image.') }
                  }} />
                </label>
                {docs[d.key] && (
                  <button type="button" onClick={() => setDocs((x) => { const n = { ...x }; delete n[d.key]; return n })}
                    className="shrink-0 text-xs font-semibold text-slate-500 hover:text-red-600">Remove</button>
                )}
                {sharedFor(d) && (
                  <SharedDocNote doc={sharedFor(d)} current={docs[d.key]} what={d.key === 'identityCard' ? 'ID card' : 'baptism certificate'} replaceHint={false} className="basis-full" />
                )}
              </li>
            )))}
          </ol>
        </section>

        <AdditionalQuestionsSection questions={questionsInSection('marriage', formQuestions, EXTRA_SECTION, layout)} answers={extra} onChange={(k, v) => setExtra((m) => ({ ...m, [k]: v }))} />

        <section>
          {sectionTitle('Declaration', 'text-emerald-800 border-emerald-800')}
          <label className="flex items-start gap-3 mt-3 cursor-pointer">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 w-5 h-5 accent-emerald-600 flex-shrink-0" />
            <span className="text-sm text-slate-700 leading-relaxed">
              {MARRIAGE_DECLARATION_TEXT.replace('{name}', fullName || '________').replace('{partner}', partnerName || '________')}
            </span>
          </label>
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mt-4 mb-1">Signature of the Applicant</p>
          <SignaturePad onChange={setSignature} />
          <label className="inline-block mt-2 text-xs font-semibold text-blue-700 cursor-pointer hover:underline">
            Or upload a signature image
            <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
              const file = e.target.files?.[0]; if (!file) return
              try { setSignature(await imageFileToDataUrl(file, 600, 0.85)) } catch { setError('Could not read that image.') }
            }} />
          </label>
          {signature && signature.startsWith('data:image/jpeg') && <img src={signature} alt="Uploaded signature" className="mt-2 max-h-16 border border-slate-200 rounded" />}
        </section>

        {changes.length > 0 && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
            {changes.length} suggested change{changes.length > 1 ? 's' : ''} will be sent with your application. Nothing is changed until the Caring team confirms.
          </p>
        )}
        {error && <p className="text-sm font-medium text-red-600">{error}</p>}
        <button type="button" disabled={submitting} onClick={submit}
          className="w-full min-h-[48px] rounded-xl bg-[#1e3a5f] text-white font-bold text-sm hover:bg-[#16304f] disabled:opacity-60">
          {submitting ? 'Submitting…' : 'Submit Application'}
        </button>
      </div>
    )}
  </>)
}
