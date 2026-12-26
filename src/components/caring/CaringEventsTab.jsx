import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Eye } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { createPortal } from 'react-dom'
import { useAuth } from '../../context/AuthContext'
import { canMakeCaringDecisions } from '../../utils/access'
import {
  subscribeCaringEvents, saveCaringEvent, deleteCaringEvent, getPCSEntries, getDepartmentChildren,
  setCaringEventStatus, subscribeSubmittedDedicationApplications, revealDedicationApplication, getDedicationSecretName,
  getMemberProfile, withApplicationCertificateFields, subscribeDelightVisitors, updateCaringEventParticipants, subscribeApplicationsByStatus,
} from '../../services/firestore'
import { renameEventParticipants, liveNameLookup } from '../../utils/caringEventNames'
import { printOrDownloadBaptismCertificates, downloadBaptismCertificates, baptismRegNo } from '../../utils/baptismCertificate'
import BaptismCertificatePreview from './BaptismCertificatePreview'
import BaptismCertificateDetailsModal from './BaptismCertificateDetailsModal'
import BaptismRecordActions from './BaptismRecordActions'
import { dedicationFieldValue } from '../../constants/dedicationForm'
import {
  CARING_EVENT_TYPES, caringEventType, suggestBatchCode, serialLabel, participantTitle, CARING_EVENT_DEFAULT_VENUE,
  numberBaptismBatch, baptismSerialRenumbering, isCoupleEvent, CHURCH_ROLES, churchRoleOf, CHURCH_SIDES, churchSideOf,
} from '../../constants/caringEvents'
import { openCaringEventCertificates } from '../../utils/caringEventCertificates'
import { marriageCertificatesForEvent } from '../../utils/marriageCertificate'
import MarriageCertificatePreview from './MarriageCertificatePreview'
import { linkEventParticipants } from '../../utils/marriageCouple'
import { formatShortDate } from '../../utils/date'
import DateInput from '../DateInput'
import EventApplicationProgress from './EventApplicationProgress'
import { findApplication } from '../../utils/eventApplicationMatch'

// Every status, so the event card can show where each participant's application is.
const APP_STATUSES = ['pending', 'submitted', 'info_requested', 'declaration_requested', 'revision_requested', 'approved', 'rejected']
const EVENT_APP_TYPE = { baptism: 'baptism', dedication: 'dedication', marriage: 'marriage', engagement: 'marriage' }

const TYPE_CLS = {
  baptism: 'bg-sky-100 text-sky-800 border-sky-200',
  marriage: 'bg-rose-100 text-rose-800 border-rose-200',
  engagement: 'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-200',
  dedication: 'bg-amber-100 text-amber-800 border-amber-200',
  burial: 'bg-slate-200 text-slate-700 border-slate-300',
}

// Registry Bento colours per event type ('pair' = a linked Marriage & Engagement).
const THEME = {
  baptism: { pill: 'from-sky-500 to-blue-600', accent: 'border-l-sky-500', tint: 'bg-sky-50/70', hover: 'hover:bg-sky-50/60', tab: 'bg-sky-600 border-sky-600 text-white' },
  marriage: { pill: 'from-rose-500 to-pink-600', accent: 'border-l-rose-500', tint: 'bg-rose-50/70', hover: 'hover:bg-rose-50/60', tab: 'bg-rose-600 border-rose-600 text-white' },
  engagement: { pill: 'from-fuchsia-500 to-violet-600', accent: 'border-l-fuchsia-500', tint: 'bg-fuchsia-50/70', hover: 'hover:bg-fuchsia-50/60', tab: 'bg-violet-600 border-violet-600 text-white' },
  pair: { pill: 'from-violet-500 to-purple-600', accent: 'border-l-violet-500', tint: 'bg-violet-50/70', hover: 'hover:bg-violet-50/60' },
  dedication: { pill: 'from-amber-400 to-orange-500', accent: 'border-l-amber-500', tint: 'bg-amber-50/70', hover: 'hover:bg-amber-50/60', tab: 'bg-amber-500 border-amber-500 text-white' },
  burial: { pill: 'from-slate-500 to-teal-600', accent: 'border-l-teal-600', tint: 'bg-teal-50/50', hover: 'hover:bg-teal-50/50', tab: 'bg-teal-700 border-teal-700 text-white' },
  all: { tab: 'bg-slate-800 border-slate-800 text-white' },
}
const themeOf = (key) => THEME[key] || THEME.burial

const todayISO = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const newKey = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
// `isVisitor` rows are D-Light visitors with no PCS profile yet (see visitorPickEntries):
// they carry only a visitorId, which is all a baptism / marriage needs to write
// into member_profiles.
const personFromEntry = (e) => ({
  pcsEntryId: e.isVisitor ? '' : e.id, visitorId: e.visitorId || '', personId: e.personId || '',
  name: e.name || '', displayName: String(e.displayName || '').trim(), legalName: e.legalName || '', membershipNumber: e.membershipNumber || '',
})
// Everyday name on screen; Official Name (verified legal name, else profile name) on certificates.
const officialOf = (x) => String(x?.legalName || '').trim() || x?.name || ''
// Human-facing identifier only: the church membership number. Internal PCS /
// Firestore document ids are never shown (Dec 2026, user's call) — they stay in state.
const memberNoLabel = (p) => (p?.membershipNumber ? `Member No. ${p.membershipNumber}` : '')

// Type-ahead over active PCS profiles. `exclude` = pcsEntryIds already chosen.
function PcsPersonPicker({ entries, exclude = [], onPick, placeholder = 'Search PCS by name or phone…', allowTyped = false }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const term = q.trim().toLowerCase()
  const matches = term.length < 2 ? [] : entries
    .filter((e) => !exclude.includes(e.id) && !(e.visitorId && exclude.includes(e.visitorId)))
    .filter((e) => String(e.name || '').toLowerCase().includes(term) || String(e.displayName || '').toLowerCase().includes(term) || String(e.phone || '').replace(/\s+/g, '').includes(term.replace(/\s+/g, '')))
    .slice(0, 8)
  const pick = (p) => { onPick(p); setQ(''); setOpen(false) }
  return (
    <div className="relative">
      <input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={placeholder}
        className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200" />
      {open && (matches.length > 0 || (allowTyped && term)) && (
        <div className="absolute z-10 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-64 overflow-y-auto">
          {matches.map((e) => (
            <button key={e.id} type="button" onMouseDown={(ev) => ev.preventDefault()} onClick={() => pick(personFromEntry(e))}
              className="w-full text-left px-3 py-2 text-sm hover:bg-indigo-50 flex justify-between gap-2">
              <span className="font-medium text-slate-800 truncate">{String(e.displayName || '').trim() || e.name}</span>
              <span className="text-xs text-slate-400 flex-shrink-0">
                {e.isVisitor && <span className="mr-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 font-semibold">D-Light visitor</span>}
                {e.membershipNumber ? `Member No. ${e.membershipNumber}` : e.phone || (e.isVisitor && e.year ? e.year : '')}
              </span>
            </button>
          ))}
          {allowTyped && term && (
            <button type="button" onMouseDown={(ev) => ev.preventDefault()} onClick={() => pick({ name: q.trim() })}
              className="w-full text-left px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 border-t border-slate-100">
              Use “{q.trim()}” (not in PCS)
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function EventFormModal({ initial, events, pcsEntries, visitorEntries = [], riverKids, dedicationApps, defaultOfficiant, savedBy, canDelete = false, onReopen, onDelete, onClose }) {
  const isEdit = !!initial?.id
  const [confirmDelete, setConfirmDelete] = useState(null) // event id awaiting "Yes, delete"
  const [actionBusy, setActionBusy] = useState('')
  const [form, setForm] = useState(() => initial || {
    type: 'baptism', date: todayISO(), time: '', batchCode: '', venue: CARING_EVENT_DEFAULT_VENUE,
    officiant: defaultOfficiant || '', notes: '', participants: [], status: 'scheduled',
  })
  const [codeTouched, setCodeTouched] = useState(isEdit)
  // "+ Also schedule / link Marriage Engagement event" (Marriage only, when it has none yet).
  const [withEngagement, setWithEngagement] = useState(false)
  // A wedding with a linked engagement edits both together (one modal, one save).
  const linkedEngagement = form.type === 'marriage' && form.engagementEventId ? events.find((e) => e.id === form.engagementEventId && e.type === 'engagement') || null : null
  const [engagement, setEngagement] = useState(() => (linkedEngagement
    ? { date: linkedEngagement.date || '', time: linkedEngagement.time || '', venue: linkedEngagement.venue || '', officiant: linkedEngagement.officiant || '' }
    : { date: '', time: '', venue: initial?.venue || CARING_EVENT_DEFAULT_VENUE, officiant: initial?.officiant || defaultOfficiant || '' }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = (patch) => setForm((f) => ({ ...f, ...patch }))
  const type = caringEventType(form.type)
  const participating = churchRoleOf(form) === 'participating'
  // Presiding fills in our pastor + church; Participating clears those defaults so
  // the outside officiant / venue can be typed (anything typed by hand is kept).
  const setChurchRole = (role) => setForm((f) => {
    const ours = { officiant: defaultOfficiant || '', venue: CARING_EVENT_DEFAULT_VENUE }
    // Side: Presiding defaults to Both; Participating to one side (Bride unless Groom was picked).
    if (role === 'presiding') return { ...f, churchRole: role, churchSide: 'both', officiant: f.officiant || ours.officiant, venue: f.venue || ours.venue }
    return {
      ...f, churchRole: role, churchSide: f.churchSide === 'groom' ? 'groom' : 'bride',
      officiant: f.officiant === ours.officiant ? '' : f.officiant,
      venue: f.venue === ours.venue ? '' : f.venue,
    }
  })

  // Keep the suggested batch code in step with type/date until it's edited by hand.
  useEffect(() => {
    if (!codeTouched) set({ batchCode: suggestBatchCode(form.type, form.date, events.filter((e) => e.id !== initial?.id)) })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.type, form.date, codeTouched])

  const participants = form.participants
  const setParticipants = (fn) => setForm((f) => ({ ...f, participants: fn(f.participants) }))
  const updateRow = (key, patch) => setParticipants((list) => list.map((p) => p.key === key ? { ...p, ...patch } : p))
  const removeRow = (key) => setParticipants((list) => list.filter((p) => p.key !== key))
  const moveRow = (idx, dir) => setParticipants((list) => {
    const next = [...list]; const j = idx + dir
    if (j < 0 || j >= next.length) return list
    ;[next[idx], next[j]] = [next[j], next[idx]]
    return next
  })
  // What the serials will be on save (baptism: continuing from the other batches).
  const baptismPreview = form.type === 'baptism' ? numberBaptismBatch(participants, events, { id: initial?.id, date: form.date, batchCode: form.batchCode }) : []
  const chosenIds = participants.flatMap((p) => [
    p.pcsEntryId, p.spouse?.pcsEntryId, ...(p.parents || []).map((x) => x.pcsEntryId),
    p.visitorId, p.spouse?.visitorId,
  ]).filter(Boolean)

  const save = async () => {
    setError('')
    if (!form.date) { setError('Choose the event date.'); return }
    if (!participants.length) { setError('Add at least one participant.'); return }
    if (form.type === 'dedication' && participants.some((p) => !String(p.childName || '').trim())) { setError('Every dedication row needs the child\'s name.'); return }
    if (form.type === 'marriage' && withEngagement && !engagement.date) { setError('Choose the engagement date, or turn off the engagement section.'); return }
    if (linkedEngagement && !engagement.date) { setError('Choose the engagement date.'); return }
    setSaving(true)
    try {
      // Baptism: serials continue across all batches; other events number 1..n in row order.
      // Marriage / Engagement we only participate in: no serial in our register.
      const numbered = form.type === 'baptism'
        ? numberBaptismBatch(participants, events, { id: initial?.id, date: form.date, batchCode: form.batchCode })
        : participating ? participants.map((p) => ({ ...p, serialNo: null }))
        : participants.map((p, i) => ({ ...p, serialNo: i + 1 }))
      // Optional companion Marriage Engagement for the same couple(s): created first,
      // then the wedding records its id (engagementEventId).
      let engagementEventId = form.engagementEventId || ''
      if (form.type === 'marriage' && withEngagement) {
        const res = await saveCaringEvent({
          type: 'engagement', date: engagement.date, time: engagement.time, venue: engagement.venue,
          officiant: engagement.officiant, notes: '', status: 'scheduled', churchRole: churchRoleOf(form), churchSide: form.churchSide || 'both',
          batchCode: suggestBatchCode('engagement', engagement.date, events),
          participants: numbered.map((p) => ({ ...p, key: newKey() })),
        }, { savedBy })
        engagementEventId = res.id
      } else if (linkedEngagement) {
        // Edited together: engagement takes its own date / time / venue / officiant
        // from this modal, the wedding's role + side, and the same couple(s) — rows
        // already on the engagement keep their key.
        const ids = (p) => [p.pcsEntryId || p.visitorId || p.name, p.spouse?.pcsEntryId || p.spouse?.visitorId || p.spouse?.name].sort().join('+')
        const engRows = numbered.map((p) => {
          const prev = (linkedEngagement.participants || []).find((x) => ids(x) === ids(p))
          return { ...p, key: prev?.key || newKey() }
        })
        await saveCaringEvent({
          ...linkedEngagement, date: engagement.date, time: engagement.time, venue: engagement.venue, officiant: engagement.officiant,
          churchRole: churchRoleOf(form), churchSide: form.churchSide || 'both', participants: engRows,
        }, { previous: linkedEngagement, savedBy })
      }
      const { warnings } = await saveCaringEvent({ ...form, ...(isCoupleEvent(form.type) ? { churchRole: churchRoleOf(form), churchSide: form.churchSide || 'both' } : {}), id: initial?.id, participants: linkEventParticipants(numbered, pcsEntries, form.type) || numbered, ...(engagementEventId ? { engagementEventId } : {}) }, { previous: isEdit ? initial : null, savedBy })
      if (warnings.length) {
        const names = numbered.filter((p) => warnings.includes(p.key)).map((p) => participantTitle(form.type, p))
        alert(`Saved. These participants have no linked profile record, so nothing was written to PCS for them:\n\n${names.join('\n')}`)
      }
      onClose()
    } catch (err) {
      console.error('saveCaringEvent failed:', err)
      setError(err?.code === 'permission-denied'
        ? 'Not allowed: the database rules for Events may not be deployed yet.'
        : 'Could not save the event. Please try again.')
    } finally { setSaving(false) }
  }

  const inp = 'w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200'
  const label = (t) => <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">{t}</span>

  // Submitted dedication applications not yet on any event (or already on this one).
  const usedAppIds = new Set(events.filter((e) => e.id !== initial?.id).flatMap((e) => (e.participants || []).map((p) => p.applicationId).filter(Boolean)))
  const thisAppIds = new Set(participants.map((p) => p.applicationId).filter(Boolean))
  const openApps = (dedicationApps || []).filter((a) => !usedAppIds.has(a.id) && !thisAppIds.has(a.id))
  const addFromApplication = (a) => {
    const hidden = a.isSurpriseName && !a.revealed
    const parentEntry = pcsEntries.find((e) => e.id === a.pcsEntryId)
    setParticipants((l) => [...l, {
      key: newKey(),
      childName: hidden ? a.publicDisplayName : (a.childName || ''),
      riverKidsChildId: '', applicationId: a.id, isSurprise: hidden,
      parents: parentEntry ? [personFromEntry(parentEntry)] : [],
    }])
  }

  const addPicker = (() => {
    if (form.type === 'dedication') {
      return (
        <div className="space-y-2">
          {openApps.length > 0 && (
            <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-2 space-y-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-teal-800 px-1">From submitted applications</p>
              {openApps.map((a) => (
                <button key={a.id} type="button" onClick={() => addFromApplication(a)}
                  className="w-full text-left px-2 py-1.5 rounded-lg text-sm hover:bg-white flex justify-between gap-2">
                  <span className="text-slate-800">
                    {a.isSurpriseName && !a.revealed ? `${a.publicDisplayName} 🔒` : a.childName}
                    <span className="text-xs text-slate-400"> · {[dedicationFieldValue(a, 'fatherName'), dedicationFieldValue(a, 'motherName')].filter(Boolean).join(' & ')}</span>
                  </span>
                  <span className="text-xs font-bold text-teal-700 flex-shrink-0">+ Add</span>
                </button>
              ))}
            </div>
          )}
          <PcsChildAdder riverKids={riverKids} onAdd={(child) => setParticipants((l) => [...l, { key: newKey(), ...child, parents: [] }])} />
        </div>
      )
    }
    return (
      <PcsPersonPicker entries={form.type === 'baptism' || isCoupleEvent(form.type) ? [...pcsEntries, ...visitorEntries] : pcsEntries} exclude={chosenIds}
        placeholder={isCoupleEvent(form.type) ? 'Add participant: search PCS or D-Light visitors by name or phone…'
          : form.type === 'baptism' ? 'Add participant: search PCS or D-Light visitors by name or phone…'
          : 'Add participant: search PCS by name or phone…'}
        onPick={(person) => setParticipants((l) => [...l, { key: newKey(), ...person }])} />
    )
  })()

  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={isEdit ? 'Edit event' : 'Create new event'}
        className="w-full sm:max-w-2xl max-h-[92dvh] overflow-y-auto bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-20 bg-[#1e3a5f] text-white px-5 py-4 flex items-center gap-3">
          <p className="flex-1 font-bold">{isEdit ? (linkedEngagement ? `Edit Marriage & Engagement · ${[linkedEngagement.batchCode, initial.batchCode].filter(Boolean).join(' + ')}` : `Edit ${type.short} · ${initial.batchCode || ''}`) : 'Create New Event'}</p>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full hover:bg-white/15 text-lg">×</button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block sm:col-span-2">{label('Event type')}
              <select value={form.type} disabled={isEdit} onChange={(e) => set({ type: e.target.value, participants: [], churchRole: isCoupleEvent(e.target.value) ? (form.churchRole || 'presiding') : undefined, churchSide: isCoupleEvent(e.target.value) ? (form.churchSide || 'both') : undefined })} className={`${inp} disabled:bg-slate-50`}>
                {CARING_EVENT_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </label>
            {isCoupleEvent(form.type) && (
              <fieldset className="sm:col-span-2">
                <legend className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Church Role</legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {['presiding', 'participating'].map((role) => {
                    const on = churchRoleOf(form) === role
                    return (
                      <button key={role} type="button" aria-pressed={on} onClick={() => setChurchRole(role)}
                        className={`min-h-[44px] px-3 rounded-xl border-2 text-sm font-bold text-left transition-colors ${on
                          ? (role === 'presiding' ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-sky-500 bg-sky-50 text-sky-800')
                          : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'}`}>
                        {on ? '● ' : '○ '}{CHURCH_ROLES[role].option}
                      </button>
                    )
                  })}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {participating
                    ? 'Officiated elsewhere: enter the outside officiant and venue. No serial number in our register; the member partner(s) are still linked in PCS.'
                    : 'Our pastor officiates: recorded in our register with a serial number and certificate.'}
                </p>
              </fieldset>
            )}
            {isCoupleEvent(form.type) && (
              <fieldset className="sm:col-span-2">
                <legend className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Church Representation / Side</legend>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {['bride', 'groom', 'both'].map((side) => {
                    const on = (form.churchSide || 'both') === side
                    return (
                      <button key={side} type="button" aria-pressed={on} onClick={() => set({ churchSide: side })}
                        className={`min-h-[44px] px-3 py-1.5 rounded-xl border-2 text-left transition-colors ${on ? `${CHURCH_SIDES[side].cls} border-current` : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'}`}>
                        <span className="block text-sm font-bold">{on ? '● ' : '○ '}{CHURCH_SIDES[side].option}</span>
                        <span className="block text-[10px] opacity-80">{CHURCH_SIDES[side].hint}</span>
                      </button>
                    )
                  })}
                </div>
              </fieldset>
            )}
            <label className="block">{label('Date')}<DateInput value={form.date} onChange={(e) => set({ date: e.target.value })} className={inp} /></label>
            <label className="block">{label('Time (optional)')}<input type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} className={inp} /></label>
            <label className="block">{label('Batch / Event code')}
              <input value={form.batchCode} onChange={(e) => { setCodeTouched(true); set({ batchCode: e.target.value }) }} className={inp} />
            </label>
            <label className="block">{label(participating ? 'Officiating Pastor / Minister (outside)' : 'Officiating Pastor / Minister')}<input value={form.officiant} onChange={(e) => set({ officiant: e.target.value })} placeholder={participating ? 'e.g. Rev. … (officiating church)' : ''} className={inp} /></label>
            <label className="block sm:col-span-2">{label(participating ? 'Venue / Church location (outside)' : 'Venue / Church location')}<input value={form.venue} onChange={(e) => set({ venue: e.target.value })} placeholder={participating ? 'Church / venue where the ceremony is held' : ''} className={inp} /></label>
          </div>
          {isEdit && <p className="text-xs text-slate-400">The event type can't be changed after saving. Delete the event and create a new one instead.</p>}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-bold text-slate-800">Participants <span className="text-slate-400 font-normal">({participants.length})</span></p>
              <p className="text-[11px] text-slate-400">{form.type === 'baptism' ? 'Serials continue from the earlier baptism batches, in this order' : 'Serial numbers follow this order'}</p>
            </div>
            {participants.map((p, i) => (
              <div key={p.key} className="rounded-xl border border-slate-200 p-3 space-y-2">
                <div className="flex items-start gap-2">
                  <span className="text-xs font-black text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-md px-1.5 py-0.5 mt-0.5">{participating ? '—' : serialLabel(form.type === 'baptism' ? baptismPreview[i].serialNo : i + 1)}</span>
                  <div className="flex-1 min-w-0">
                    {form.type === 'dedication' ? (
                      p.isSurprise
                        ? <p className="text-sm font-semibold text-slate-800">{p.childName} <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 border border-violet-200">🔒 Surprise name</span></p>
                        : <input value={p.childName || ''} onChange={(e) => updateRow(p.key, { childName: e.target.value })} placeholder="Child's name" className={inp} />
                    ) : (
                      <p className="text-sm font-semibold text-slate-800">{String(p.displayName || '').trim() || p.name}</p>
                    )}
                  </div>
                  <div className="flex gap-1 flex-shrink-0">
                    <button type="button" aria-label="Move up" onClick={() => moveRow(i, -1)} disabled={i === 0} className="w-7 h-7 rounded-lg text-slate-400 hover:bg-slate-100 disabled:opacity-30">↑</button>
                    <button type="button" aria-label="Move down" onClick={() => moveRow(i, 1)} disabled={i === participants.length - 1} className="w-7 h-7 rounded-lg text-slate-400 hover:bg-slate-100 disabled:opacity-30">↓</button>
                    <button type="button" aria-label="Remove" onClick={() => removeRow(p.key)} className="w-7 h-7 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50">×</button>
                  </div>
                </div>

                {isCoupleEvent(form.type) && p.spouse && (
                  <p className="text-sm text-slate-700 pl-9">& <b>{p.spouse.name}</b> {!p.spouse.pcsEntryId && <span className="text-xs text-slate-400">not in PCS</span>}</p>
                )}

                {form.type === 'dedication' && (
                  <div className="pl-9 space-y-1.5">
                    <div className="flex flex-wrap gap-1.5">
                      {(p.parents || []).map((par) => (
                        <span key={par.pcsEntryId} className="inline-flex items-center gap-1 text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200 rounded-full pl-2.5 pr-1 py-0.5">
                          {par.name}
                          <button type="button" aria-label={`Remove ${par.name}`} onClick={() => updateRow(p.key, { parents: p.parents.filter((x) => x.pcsEntryId !== par.pcsEntryId) })} className="w-4 h-4 rounded-full hover:bg-slate-300">×</button>
                        </span>
                      ))}
                    </div>
                    {(p.parents || []).length < 2 && (
                      <PcsPersonPicker entries={pcsEntries} exclude={(p.parents || []).map((x) => x.pcsEntryId)} placeholder="Link parent from PCS…"
                        onPick={(par) => updateRow(p.key, { parents: [...(p.parents || []), par] })} />
                    )}
                  </div>
                )}
              </div>
            ))}
            {addPicker}
          </div>

          <label className="block">{label('Notes (optional)')}<textarea rows={2} value={form.notes} onChange={(e) => set({ notes: e.target.value })} className={`${inp} resize-none`} /></label>

          {form.type === 'marriage' && (linkedEngagement ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3 space-y-3">
              <p className="text-sm font-bold text-rose-800">
                💍 Engagement: {linkedEngagement.batchCode || 'Engagement'}
                <span className="ml-2 text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-rose-200">{linkedEngagement.status === 'completed' ? 'Completed' : 'Scheduled'}</span>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block">{label('Engagement date')}<DateInput value={engagement.date} onChange={(e) => setEngagement((x) => ({ ...x, date: e.target.value }))} className={inp} /></label>
                <label className="block">{label('Time (optional)')}<input type="time" value={engagement.time} onChange={(e) => setEngagement((x) => ({ ...x, time: e.target.value }))} className={inp} /></label>
                <label className="block">{label(participating ? 'Officiating Pastor / Minister (outside)' : 'Officiating Pastor / Minister')}<input value={engagement.officiant} onChange={(e) => setEngagement((x) => ({ ...x, officiant: e.target.value }))} className={inp} /></label>
                <label className="block">{label(participating ? 'Venue / Church location (outside)' : 'Venue / Church location')}<input value={engagement.venue} onChange={(e) => setEngagement((x) => ({ ...x, venue: e.target.value }))} className={inp} /></label>
                <p className="sm:col-span-2 text-[11px] text-rose-700">Saved together with this wedding. Church Role, Side and the couple(s) above apply to the engagement too.</p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3 space-y-3">
              <label className="flex items-center gap-2 text-sm font-semibold text-rose-800 cursor-pointer">
                <input type="checkbox" checked={withEngagement} onChange={(e) => setWithEngagement(e.target.checked)} className="w-4 h-4 accent-rose-600" />
                + Also schedule / link Marriage Engagement event
              </label>
              {withEngagement && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block">{label('Engagement date')}<DateInput value={engagement.date} onChange={(e) => setEngagement((x) => ({ ...x, date: e.target.value }))} className={inp} /></label>
                  <label className="block">{label('Time (optional)')}<input type="time" value={engagement.time} onChange={(e) => setEngagement((x) => ({ ...x, time: e.target.value }))} className={inp} /></label>
                  <label className="block">{label('Officiating Pastor / Minister')}<input value={engagement.officiant} onChange={(e) => setEngagement((x) => ({ ...x, officiant: e.target.value }))} className={inp} /></label>
                  <label className="block">{label('Venue / Church location')}<input value={engagement.venue} onChange={(e) => setEngagement((x) => ({ ...x, venue: e.target.value }))} className={inp} /></label>
                  <p className="sm:col-span-2 text-[11px] text-rose-700">Saving creates a separate Marriage Engagement event for the same couple(s) and links it to this wedding
                    {engagement.date ? <> as <b>{suggestBatchCode('engagement', engagement.date, events)}</b></> : ''}.</p>
                </div>
              )}
            </div>
          ))}

          <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
            {form.type === 'baptism' && 'Saving shows each participant as "Baptism is in process" in PCS, with this scheduled date. They become Baptised (with this date, venue, batch code and their serial number) only when the event is marked Completed.'}
            {form.type === 'marriage' && 'Saving shows the couple as "Marriage in Process" in PCS, with this proposed date and each other as bride / groom. They become Married (with Marriage Date and Spouse) only when the event is marked Completed.'}
            {form.type === 'engagement' && 'Saving records the engagement date and fiancé(e) on both partners\' profiles and links their marriage application. Marital status is not changed.'}
            {form.type === 'dedication' && 'Saving records the dedication date and pastor on each child, inside the linked parents\' PCS profiles. Link a parent to each child: the Baby Dedication Application then appears on the parent\'s PCS profile.'}
            {form.type === 'burial' && 'Saving marks each participant as Promoted to Glory in PCS. They stay in PCS and drop out of all absence warnings.'}
            {isEdit && ' Participants removed here have what this event wrote taken back out of their profile.'}
          </p>

          {isEdit && (onReopen || onDelete) && (() => {
            // Reopen / Delete for this event (and its linked engagement), kept here
            // rather than on the registry card so they can't be clicked by accident.
            const live = events.find((e) => e.id === initial.id) || initial
            const targets = [linkedEngagement, { ...live, status: form.status }].filter(Boolean)
              .filter((ev) => ev.status === 'completed' || canDelete)
            if (!targets.length) return null
            const run = async (key, fn) => { setActionBusy(key); try { return await fn() } finally { setActionBusy('') } }
            return (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Event status & removal</p>
                {targets.map((ev) => {
                  const label = `${caringEventType(ev.type).short} ${ev.batchCode || ''}`.trim()
                  const isMain = ev.id === initial.id
                  return (
                    <div key={ev.id} className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-700 min-w-0 flex-1">{label}</span>
                      {ev.status === 'completed' && (
                        <button type="button" disabled={!!actionBusy || saving}
                          onClick={() => run(`reopen:${ev.id}`, async () => { if (await onReopen(ev) && isMain) set({ status: 'scheduled' }) })}
                          className="min-h-[40px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                          {actionBusy === `reopen:${ev.id}` ? 'Reopening…' : 'Reopen'}
                        </button>
                      )}
                      {canDelete && (confirmDelete === ev.id ? (
                        <span className="flex flex-wrap items-center gap-2 text-xs text-red-700">
                          Delete {label}? What it wrote into {ev.participants?.length || 0} PCS profile(s) is taken back out.
                          <button type="button" disabled={!!actionBusy || saving}
                            onClick={() => run(`delete:${ev.id}`, async () => {
                              const ok = await onDelete(ev)
                              setConfirmDelete(null)
                              if (ok && isMain) onClose()
                            })}
                            className="min-h-[40px] px-3 rounded-xl bg-red-600 text-white font-bold hover:bg-red-700 disabled:opacity-50">
                            {actionBusy === `delete:${ev.id}` ? 'Deleting…' : 'Yes, delete'}
                          </button>
                          <button type="button" disabled={!!actionBusy} onClick={() => setConfirmDelete(null)}
                            className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white font-semibold text-slate-600">Keep</button>
                        </span>
                      ) : (
                        <button type="button" disabled={!!actionBusy || saving} onClick={() => setConfirmDelete(ev.id)}
                          className="min-h-[40px] px-4 rounded-xl border border-red-200 bg-white text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50">Delete</button>
                      ))}
                    </div>
                  )
                })}
              </div>
            )
          })()}

          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={saving} onClick={save} className="flex-1 min-h-[44px] rounded-xl bg-[#1e3a5f] text-white text-sm font-bold disabled:opacity-60">
              {saving ? 'Saving & updating PCS…' : isEdit ? 'Save changes' : 'Save event'}
            </button>
            <button type="button" disabled={saving} onClick={onClose} className="px-4 min-h-[44px] rounded-xl border border-slate-300 text-sm font-semibold text-slate-600">Cancel</button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

// Dedication: add a child by name, or pick one from the River Kids register.
function PcsChildAdder({ riverKids, onAdd }) {
  const [name, setName] = useState('')
  const term = name.trim().toLowerCase()
  const kidMatches = term.length < 2 ? [] : riverKids.filter((k) => String(k.name || '').toLowerCase().includes(term)).slice(0, 6)
  const add = (child) => { onAdd(child); setName('') }
  return (
    <div className="relative">
      <div className="flex gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a child: type their name (River Kids matches appear)"
          className="flex-1 px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200" />
        <button type="button" disabled={!term} onClick={() => add({ childName: name.trim(), riverKidsChildId: '' })}
          className="px-3 rounded-xl bg-slate-800 text-white text-sm font-semibold disabled:opacity-40">Add</button>
      </div>
      {kidMatches.length > 0 && (
        <div className="absolute z-10 left-0 right-16 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg">
          {kidMatches.map((k) => (
            <button key={k.id} type="button" onClick={() => add({ childName: k.name, riverKidsChildId: k.id })}
              className="w-full text-left px-3 py-2 text-sm hover:bg-amber-50">
              {k.name} <span className="text-xs text-slate-400">River Kids{[k.fatherName, k.motherName].filter(Boolean).length ? ` · ${[k.fatherName, k.motherName].filter(Boolean).join(' & ')}` : ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Caring → Events: pastoral lifecycle registry that syncs into PCS profiles. */
export default function CaringEventsTab({ canEdit, canReveal, savedBy, defaultOfficiant }) {
  // Deleting an event (and unwinding what it wrote into PCS) is the Caring Director's call.
  const { userProfile: authProfile } = useAuth()
  const canDelete = canMakeCaringDecisions(authProfile)
  const [rawEvents, setEvents] = useState(null) // as stored; `events` below shows current names
  const [loadError, setLoadError] = useState('')
  const [pcsEntries, setPcsEntries] = useState([])
  const [delightVisitors, setDelightVisitors] = useState([])
  const [riverKids, setRiverKids] = useState([])
  const [filter, setFilter] = useState('all')
  const [openId, setOpenId] = useState(null)
  const [editing, setEditing] = useState(null) // null | 'new' | event
  const [busyId, setBusyId] = useState(null)
  const [dedicationApps, setDedicationApps] = useState([])
  const [revealedNames, setRevealedNames] = useState({}) // participant key → name (this viewer only)
  const [certBusy, setCertBusy] = useState('') // event id or participant key being generated
  const [certPreview, setCertPreview] = useState(null) // { certs, filename } — Preview Certificate
  const [certGate, setCertGate] = useState(null) // { certs, filename, action } — missing details before Print / Download
  const [marriageCerts, setMarriageCerts] = useState(null) // Certificate Of Marriage pages for one event
  // Application Form Progression on each expanded event card (live).
  const navigate = useNavigate()
  const [eventApps, setEventApps] = useState({ baptism: [], dedication: [], marriage: [] })
  useEffect(() => {
    const unsubs = ['baptism', 'dedication', 'marriage'].map((type) => subscribeApplicationsByStatus(type, APP_STATUSES,
      (list) => setEventApps((prev) => ({ ...prev, [type]: list })), () => setEventApps((prev) => ({ ...prev, [type]: [] }))))
    return () => unsubs.forEach((u) => u())
  }, [])
  const baptismInProcess = useMemo(() => eventApps.baptism.filter((a) => ['submitted', 'info_requested', 'approved'].includes(a.status)), [eventApps.baptism])
  // Opens the person's PCS profile (where the application and its Suggest Change
  // requests are reviewed) by name — ids never go in the URL.
  const openApplicationProfile = (app, fallbackName) => {
    const entry = pcsEntries.find((e) => e.id === app.pcsEntryId)
    navigate(`/department/caring?tab=pcs&pcsSearch=${encodeURIComponent(entry?.name || fallbackName || '')}`)
  }

  // Certificate of Baptism data for baptism-event participants: name/serial from the
  // event, Native Place from PCS, parents from linked parent profiles (adult-child
  // links on member_profiles). Unknown values leave the template's line blank.
  // Parents, date of birth and certificate number: the Baptism application first,
  // then profile / PCS (withApplicationCertificateFields → resolveCertificateFields).
  const baptismCerts = async (ev, list) => withApplicationCertificateFields(await Promise.all(list.map(async (p) => {
    const pcs = pcsEntries.find((e) => e.id === p.pcsEntryId)
    const vid = pcs?.visitorId || p.visitorId
    const profile = vid ? await getMemberProfile(vid).catch(() => null) : null
    return {
      inHouse: true, // a Caring Events baptism service is performed by ROLCC
      name: officialOf(pcs) || officialOf(p),
      // Not printed: shown in the missing-details prompt / used to save it to PCS.
      displayName: String(pcs?.displayName || '').trim() || pcs?.name || p.displayName || p.name || '',
      pcsEntryId: pcs?.id || p.pcsEntryId || '', visitorId: vid || '',
      applicationId: findApplication(ev, p, eventApps.baptism, new Set()).app?.id || '',
      certificateNo: profile?.baptismCertificateNo || '',
      fatherName: profile?.fatherName || pcs?.fatherName || '',
      motherName: profile?.motherName || pcs?.motherName || '',
      parents: (profile?.parents || []).map((x) => x?.name).filter(Boolean).join(' & '),
      dob: profile?.dob || pcs?.dob || '',
      gender: profile?.gender || '',
      birthplace: pcs?.nativity || '',
      baptismDate: ev.date,
      officiant: ev.officiant || '',
      regNo: baptismRegNo(ev.batchCode, p.serialNo),
    }
  })), list.map((p) => findApplication(ev, p, eventApps.baptism, new Set()).app || null))
  const runCerts = async (busyKey, ev, list, action) => {
    setCertBusy(busyKey)
    try {
      const certs = await baptismCerts(ev, list)
      const filename = list.length > 1 ? `${ev.batchCode || 'Baptism'}_Baptism_Certificates.pdf` : undefined
      // Print / Download: always "Complete the certificate" first — parents, date of birth
      // and certificate number confirmed (pre-filled from the Baptism application, then
      // PCS) and saved back to both (BaptismCertificateDetailsModal), then the PDF.
      // 'preview-download' (a row's ⋮ menu): the preview offers just Download PDF.
      if (action === 'preview' || action === 'preview-download') setCertPreview({ certs, filename, downloadOnly: action === 'preview-download' })
      else setCertGate({ certs, filename, action })
    } catch (e) {
      console.error('Baptism certificates', e)
      alert('Could not create the certificate. Please try again.')
    }
    setCertBusy('')
  }

  useEffect(() => subscribeCaringEvents(setEvents, (err) => {
    setEvents([])
    setLoadError(err?.code === 'permission-denied' ? 'Events could not be loaded: the database rules for Events are not deployed yet.' : 'Events could not be loaded right now.')
  }), [])
  useEffect(() => {
    getPCSEntries().then(setPcsEntries).catch(() => setPcsEntries([]))
    getDepartmentChildren('River Kids').then((kids) => setRiverKids(kids.filter((k) => k.active !== false))).catch(() => setRiverKids([]))
  }, [])
  useEffect(() => subscribeSubmittedDedicationApplications(setDedicationApps, () => setDedicationApps([])), [])
  // Live D-Light visitors, so someone just added at Visitor Entry can be put on a
  // baptism event straight away, before they have a PCS profile.
  useEffect(() => subscribeDelightVisitors(setDelightVisitors), [])
  const visitorPickEntries = useMemo(() => {
    const inPcs = new Set(pcsEntries.map((e) => e.visitorId).filter(Boolean))
    const seen = new Set()
    return delightVisitors.filter((v) => {
      if (v.mergedInto || v.isArchived || inPcs.has(v.id) || seen.has(v.id)) return false
      seen.add(v.id)
      return true
    }).map((v) => ({ id: `dl_${v.id}`, isVisitor: true, visitorId: v.id, name: v.name, phone: v.phone, year: v.year }))
  }, [delightVisitors, pcsEntries])

  // Names on an event are copies taken when each person was added. Show everyone
  // under their current PCS / D-Light name (a rename in Visitors / PCS / People
  // Directory applies here too), and — for Caring, who may write events — correct
  // the stored copies once, for renames made by someone who couldn't.
  const nameFor = useMemo(() => liveNameLookup(pcsEntries, delightVisitors), [pcsEntries, delightVisitors])
  // Baptism serials run continuously across batches (oldest first) — see
  // baptismSerialRenumbering. Batches whose stored serials are off (older per-batch
  // numbering, a batch added out of date order, a removed participant) SHOW the
  // correct numbers straight away, and Caring's open of this tab re-saves them,
  // which also rewrites the serial in each participant's PCS profile.
  const renumbering = useMemo(() => baptismSerialRenumbering(rawEvents || []), [rawEvents])
  const events = useMemo(() => {
    if (rawEvents === null) return null
    const fixed = new Map(renumbering.map((r) => [r.event.id, r.participants]))
    return rawEvents.map((ev) => {
      const base = fixed.get(ev.id) || ev.participants
      const renamed = renameEventParticipants(base, nameFor) || base
      const participants = linkEventParticipants(renamed, pcsEntries, ev.type) || renamed
      return participants !== ev.participants ? { ...ev, participants } : ev
    })
  }, [rawEvents, nameFor, renumbering, pcsEntries])
  // Current Display Name + verified Official Name from PCS on every person ref
  // (participant, partner, dedication parents), so rosters show today's everyday
  // name and certificates today's official one.
  const pcsById = useMemo(() => new Map(pcsEntries.map((e) => [e.id, e])), [pcsEntries])
  const withOfficialNames = (list) => (list || []).map((p) => {
    const live = (ref) => {
      const pcs = ref?.pcsEntryId && pcsById.get(ref.pcsEntryId)
      return pcs ? { ...ref, displayName: String(pcs.displayName || '').trim(), legalName: pcs.legalName || ref.legalName || '' } : ref
    }
    return { ...live(p), ...(p.spouse ? { spouse: live(p.spouse) } : {}), ...(p.parents ? { parents: p.parents.map(live) } : {}) }
  })
  const shownEvents = useMemo(() => events && events.map((ev) => {
    const refs = (ev.participants || []).flatMap((p) => [p, p.spouse, ...(p.parents || [])]).filter(Boolean)
    const stale = refs.some((r) => { const pcs = r.pcsEntryId && pcsById.get(r.pcsEntryId); return pcs && String(pcs.displayName || '').trim() !== String(r.displayName || '').trim() })
    if (!stale) return ev
    return { ...ev, participants: (ev.participants || []).map((p) => {
      const live = (r) => { const pcs = r?.pcsEntryId && pcsById.get(r.pcsEntryId); return pcs ? { ...r, displayName: String(pcs.displayName || '').trim() } : r }
      return { ...live(p), ...(p.spouse ? { spouse: live(p.spouse) } : {}), ...(p.parents ? { parents: p.parents.map(live) } : {}) }
    }) }
  }), [events, pcsById])
  const healed = useRef(new Set())
  useEffect(() => {
    if (!canEdit || !pcsEntries.length || !rawEvents) return
    const pendingSerials = new Set(renumbering.map((x) => x.event.id))
    rawEvents.forEach((ev) => {
      // A batch waiting for its serial re-save (below) is name-fixed after it, so
      // this plain write can't put the old serials back.
      if (pendingSerials.has(ev.id)) return
      const renamed = renameEventParticipants(ev.participants, nameFor)
      // Marriage / Engagement rows not yet tied to a PCS profile get linked too.
      const next = linkEventParticipants(renamed || ev.participants, pcsEntries, ev.type) || renamed
      if (!next || healed.current.has(ev.id)) return
      healed.current.add(ev.id)
      updateCaringEventParticipants(ev.id, next).catch((err) => console.error('updateCaringEventParticipants', err))
    })
  }, [canEdit, pcsEntries, rawEvents, nameFor, renumbering])

  // Marriage events saved before Dec 2026 wrote "Married" into PCS while still
  // scheduled. A Marriage event whose PCS writes don't match its status (Married
  // writes on a scheduled event, or in-process writes on a completed one) is
  // re-saved once, which undoes them and writes the right set: "Marriage in
  // Process" + bride/groom until Completed, Married + spouse after.
  const marriageResynced = useRef(new Set())
  useEffect(() => {
    if (!canEdit || !rawEvents) return
    ;(async () => {
      for (const ev of rawEvents) {
        // Baptism events likewise (Dec 2026): saved before the rule, they marked every
        // participant Baptised while still scheduled → back to "Baptism is in process".
        if (!['marriage', 'baptism'].includes(ev.type) || marriageResynced.current.has(ev.id)) continue
        const fields = (ev.syncLog || []).filter((r) => r?.kind === 'field').map((r) => r.fields || {})
        const wroteMarried = ev.type === 'baptism' ? fields.some((f) => f.baptised === 'yes') : fields.some((f) => f.maritalStatus === 'Married')
        const wroteInProcess = ev.type === 'baptism' ? fields.some((f) => !!f.baptismScheduledEventId) : fields.some((f) => f.marriageInProcess === true)
        const done = ev.status === 'completed'
        if (!(done ? wroteInProcess : wroteMarried)) continue
        marriageResynced.current.add(ev.id)
        try { await saveCaringEvent(ev, { previous: ev, savedBy: ev.updatedBy || savedBy }) }
        catch (err) { console.error('marriage status resync', ev.id, err) }
      }
    })()
  }, [canEdit, rawEvents, savedBy])

  // A wedding and its engagement show as ONE registry entry. Linked by the wedding's
  // engagementEventId; otherwise an unlinked wedding + engagement of exactly the same
  // couple(s) are paired too (opening that pair's editor saves the link).
  const rows = useMemo(() => {
    const events = shownEvents // with live Display Names
    if (!events) return []
    const byId = new Map(events.map((e) => [e.id, e]))
    const coupleKey = (ev) => {
      // Everyone on the event (couple rows or individual rows), as one id set.
      const people = (ev.participants || []).flatMap((p) => [p, ...(p.spouse ? [p.spouse] : [])])
      const ids = people.map((x) => x.pcsEntryId || x.visitorId)
      if (people.length < 2 || ids.some((x) => !x)) return ''
      return ids.sort().join('|')
    }
    const engOf = new Map()
    const claimed = new Set()
    events.forEach((m) => {
      const e = m.type === 'marriage' && m.engagementEventId ? byId.get(m.engagementEventId) : null
      if (e?.type === 'engagement' && !claimed.has(e.id)) { engOf.set(m.id, e); claimed.add(e.id) }
    })
    events.forEach((m) => {
      if (m.type !== 'marriage' || m.engagementEventId) return
      const k = coupleKey(m)
      const e = k && events.find((x) => x.type === 'engagement' && !claimed.has(x.id) && coupleKey(x) === k)
      if (e) { engOf.set(m.id, e); claimed.add(e.id) }
    })
    return events.filter((e) => !claimed.has(e.id)).map((e) => (engOf.has(e.id)
      ? { key: `pair:${e.id}`, event: e, engagement: engOf.get(e.id) }
      : { key: e.id, event: e }))
  }, [shownEvents])
  const rowHasType = (r, type) => r.event.type === type || (type === 'engagement' && !!r.engagement)
  const shown = rows.filter((r) => filter === 'all' || rowHasType(r, filter))

  const [renumberBusy, setRenumberBusy] = useState(false)
  // "Sync / Link Existing Events": tie Marriage / Engagement rows to PCS profiles and
  // re-save those events, which also writes Married / Engaged into each profile.
  const [syncMsg, setSyncMsg] = useState('') // '' | 'busy' | message ('!' prefix = problem)
  const syncEventLinks = async () => {
    if (!rawEvents || syncMsg === 'busy') return
    setSyncMsg('busy')
    let linked = 0
    let failed = 0
    for (const ev of rawEvents) {
      const next = linkEventParticipants(ev.participants, pcsEntries, ev.type)
      if (!next) continue
      try {
        await saveCaringEvent({ ...ev, participants: next }, { previous: ev, savedBy })
        healed.current.add(ev.id)
        linked += 1
      } catch (err) {
        console.error('syncEventLinks', ev.id, err)
        failed += 1
      }
    }
    setSyncMsg(failed ? `!Linked ${linked} event${linked === 1 ? '' : 's'}; ${failed} could not be saved. Please try again.`
      : linked ? `Linked ${linked} event${linked === 1 ? '' : 's'} to PCS profiles.`
      : 'All Marriage & Engagement events are already linked to PCS profiles.')
  }

  const renumberTried = useRef('')
  const renumberRunning = useRef(false) // each save re-fires this effect via the live snapshot
  useEffect(() => {
    if (!canEdit || !renumbering.length || renumberRunning.current) return
    // One attempt per distinct set of corrections (no retry loop on a failure).
    const sig = JSON.stringify(renumbering.map((r) => [r.event.id, r.participants.map((p) => p.serialNo)]))
    if (renumberTried.current === sig) return
    renumberTried.current = sig
    renumberRunning.current = true
    ;(async () => {
      setRenumberBusy(true)
      try {
        for (const { event, participants } of renumbering) {
          await saveCaringEvent({ ...event, participants }, { previous: event, savedBy })
        }
      } catch (err) { console.error('renumber baptism serials failed:', err) }
      renumberRunning.current = false
      setRenumberBusy(false)
    })()
  }, [canEdit, renumbering, savedBy])

  // Called from the Edit modal, which has already asked for confirmation.
  const remove = async (event) => {
    setBusyId(event.id)
    let ok = true
    try { await deleteCaringEvent(event) } catch (err) { console.error(err); alert('Could not delete the event.'); ok = false }
    setBusyId(null)
    return ok
  }

  // Mark Completed. For a dedication this also reveals surprise names: the event is
  // completed first (rules only allow revealing for a completed dedication event),
  // then each surprise application is revealed and the event is re-saved with the
  // real names, which rewrites them into the parents' PCS profiles.
  const complete = async (ev) => {
    const surprises = (ev.participants || []).filter((p) => p.isSurprise && p.applicationId)
    if (!window.confirm(`Mark ${ev.batchCode || 'this event'} as completed?${surprises.length ? ` The ${surprises.length} surprise name(s) will be revealed in PCS.` : ''}`)) return
    setBusyId(ev.id)
    try {
      await setCaringEventStatus(ev.id, 'completed', savedBy)
      if (surprises.length) {
        const names = {}
        for (const p of surprises) names[p.key] = await revealDedicationApplication(p.applicationId, ev.id, savedBy)
        const participants = ev.participants.map((p) => names[p.key] ? { ...p, childName: names[p.key], isSurprise: false } : p)
        await saveCaringEvent({ ...ev, participants, status: 'completed', completedAt: new Date().toISOString(), completedBy: savedBy }, { previous: ev, savedBy })
      }
    } catch (err) {
      console.error('complete event failed:', err)
      alert('Could not complete the event. Please try again.')
    }
    setBusyId(null)
  }
  const reopen = async (ev) => {
    setBusyId(ev.id)
    let ok = true
    try { await setCaringEventStatus(ev.id, 'scheduled') } catch { alert('Could not reopen the event.'); ok = false }
    setBusyId(null)
    return ok
  }
  const revealFor = async (p) => {
    const name = await getDedicationSecretName(p.applicationId).catch(() => null)
    if (name) setRevealedNames((m) => ({ ...m, [p.key]: name }))
    else alert('The confidential name could not be read.')
  }

  const statusPill = (done) => (done
    ? <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200">Completed</span>
    : <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200">Scheduled</span>)
  const roleSideBadges = (ev) => (
    <>
      {churchRoleOf(ev) && (
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${CHURCH_ROLES[churchRoleOf(ev)].cls}`}>{CHURCH_ROLES[churchRoleOf(ev)].label}</span>
      )}
      {churchSideOf(ev) && (
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${CHURCH_SIDES[churchSideOf(ev)].cls}`}>{CHURCH_SIDES[churchSideOf(ev)].label}</span>
      )}
    </>
  )
  // The expanded body of one event (participants table + actions).
  const eventDetails = (ev, inPair = false) => {
    const t = caringEventType(ev.type)
    const warnings = ev.syncWarnings || []
    const isBap = ev.type === 'baptism'
    return (
      <>
          <p className="text-xs text-slate-500">
            {t.label}{ev.officiant ? ` · Officiated by ${ev.officiant}` : ''}{ev.notes ? ` · ${ev.notes}` : ''}
          </p>
          {/* Baptism Service (Dec 2026, user's call): ONE list per candidate — Serial · Name +
              application progress · View stages / Open application · ⋮ (certificate, form,
              exam) — the participant table and Application Form Progression merged. */}
          {isBap && (
            <EventApplicationProgress merged ev={ev} apps={eventApps.baptism} events={events || []} baptismApps={baptismInProcess}
              rights={{ canCaring: canEdit, canDecide: canDelete, by: savedBy }} onOpenProfile={openApplicationProfile}
              serialOf={(p) => (p.serialNo ? serialLabel(p.serialNo) : '—')}
              loadCert={(p) => baptismCerts(ev, [p]).then(([c]) => c)}
              nameOf={(p) => revealedNames[p.key] || participantTitle(ev.type, p)}
              badgesOf={(p) => (
                <>
                  {p.isSurprise && !revealedNames[p.key] && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-700 border border-violet-200">🔒 Surprise name</span>}
                  {p.isSurprise && canReveal && !revealedNames[p.key] && (
                    <button type="button" onClick={() => revealFor(p)} className="text-xs font-bold text-violet-700 hover:underline">Reveal Confidential Name</button>
                  )}
                  {warnings.includes(p.key) && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">No profile record</span>}
                </>
              )}
              menuItems={(p) => [
                { label: 'Preview Certificate', icon: <Eye className="w-4 h-4" />, onClick: () => runCerts(p.key, ev, [p], 'preview-download'), disabled: !!certBusy, busy: certBusy === p.key },
              ]} />
          )}
          {!isBap && (
          <div className="overflow-x-auto -mx-3 px-3 sm:-mx-5 sm:px-5">
            {/* Baptism Service (Dec 2026, user's call): Serial · Name · Certificate · ⋮ only —
                the batch is on the event header and PCS syncs silently (a problem still shows). */}
            <table className={`w-full text-sm ${isBap ? 'table-fixed' : 'min-w-[520px]'}`}>
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-200">
                  <th className={`py-1.5 pr-3 ${isBap ? 'w-20' : ''}`}>Serial</th>
                  <th className="py-1.5 pr-3">Name</th>
                  {!isBap && <th className="py-1.5 pr-3">Membership No.</th>}
                  {!isBap && <th className="py-1.5 pr-3">Batch</th>}
                  {!isBap && <th className="py-1.5">Status</th>}
                  {isBap && <th className="py-1.5 pl-1 w-11"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {(ev.participants || []).map((p) => {
                  const shown = revealedNames[p.key] || participantTitle(ev.type, p)
                  return (
                  <tr key={p.key} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-3 font-bold text-indigo-700">{p.serialNo ? serialLabel(p.serialNo) : '—'}</td>
                    <td className="py-2 pr-3 text-slate-800 min-w-0 break-words">
                      {shown}
                      {p.isSurprise && !revealedNames[p.key] && <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-700 border border-violet-200">🔒 Surprise name</span>}
                      {p.isSurprise && canReveal && !revealedNames[p.key] && (
                        <button type="button" onClick={() => revealFor(p)} className="ml-2 text-xs font-bold text-violet-700 hover:underline">Reveal Confidential Name</button>
                      )}
                      {isBap && warnings.includes(p.key) && <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">No profile record</span>}
                      {ev.type === 'dedication' && (p.parents || []).length > 0 && <span className="block text-xs text-slate-400">Parents: {p.parents.map((x) => x.name).join(', ')}</span>}
                    </td>
                    {!isBap && (
                      <td className="py-2 pr-3 text-slate-500">
                        {(ev.type === 'dedication' ? (p.parents || []).map(memberNoLabel).filter(Boolean).join(', ')
                          : isCoupleEvent(ev.type) ? [memberNoLabel(p), memberNoLabel(p.spouse)].filter(Boolean).join(' / ')
                          : memberNoLabel(p)) || '—'}
                      </td>
                    )}
                    {!isBap && <td className="py-2 pr-3 text-slate-500">{ev.batchCode || '—'}</td>}
                    {!isBap && (
                      <td className="py-2">
                        {warnings.includes(p.key)
                          ? <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">No profile record</span>
                          : <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200">PCS updated</span>}
                      </td>
                    )}
                    {isBap && (
                      <td className="py-2 pl-1 w-11 text-right align-middle">
                        <BaptismRecordActions variant="menu" name={shown} canEdit={canEdit}
                          app={findApplication(ev, p, eventApps.baptism, new Set()).app}
                          extraItems={[
                            { label: 'Preview Certificate', icon: <Eye className="w-4 h-4" />, onClick: () => runCerts(p.key, ev, [p], 'preview-download'), disabled: !!certBusy, busy: certBusy === p.key },
                          ]} />
                      </td>
                    )}
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          )}
          {/* Inside a Marriage & Engagement pair the wedding shows the couple's application once. */}
          {!isBap && EVENT_APP_TYPE[ev.type] && !(inPair && ev.type === 'engagement') && (
            <EventApplicationProgress ev={ev} apps={eventApps[EVENT_APP_TYPE[ev.type]]} events={events || []} baptismApps={baptismInProcess}
              rights={{ canCaring: canEdit, canDecide: canDelete, by: savedBy }} onOpenProfile={openApplicationProfile} />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {ev.type === 'baptism' && (ev.participants || []).length > 0 ? (
              <>
                {/* Official Certificate of Baptism template — one page per participant.
                    Print / Download is offered inside the preview only (Dec 2026, user's call). */}
                <button type="button" disabled={!!certBusy} onClick={() => runCerts(ev.id, ev, ev.participants, 'preview')}
                  className="px-2.5 py-1 text-xs rounded-lg font-bold bg-[#1e3a5f] text-white hover:bg-[#16304f] disabled:opacity-60">
                  {certBusy === ev.id ? 'Preparing…' : 'Preview Certificates'}
                </button>
              </>
            ) : churchRoleOf(ev) === 'participating' ? (
              <span className="text-xs text-slate-500">Officiated elsewhere: no church certificate.</span>
            ) : (
              <button type="button" onClick={() => {
                if (ev.type !== 'marriage') { openCaringEventCertificates(ev, withOfficialNames(ev.participants)); return }
                // Certificate Of Marriage: fathers' names and bride / groom come from each couple's application.
                const apps = eventApps.marriage || []
                const appsById = Object.fromEntries(apps.map((a) => [a.id, a]))
                const rows = withOfficialNames(ev.participants).map((p) => {
                  if (p.applicationId && appsById[p.applicationId]) return p
                  const found = apps.find((a) => a.linkedEventId === ev.id && a.pcsEntryId && (a.pcsEntryId === p.pcsEntryId || a.pcsEntryId === p.spouse?.pcsEntryId))
                  return found ? { ...p, applicationId: found.id } : p
                })
                const certs = marriageCertificatesForEvent(ev, rows, appsById)
                if (certs.length) setMarriageCerts(certs)
              }} className="px-2.5 py-1 text-xs rounded-lg font-bold bg-[#92400e] text-white hover:bg-[#7c3510]">
                {ev.type === 'marriage' ? 'Preview Certificate' : 'Print Event Certificates'}
              </button>
            )}
            {canEdit && (
              <>
                {/* Reopen / Delete live in the Edit modal (Dec 2026, user's call: no accidental clicks here). */}
                {ev.status !== 'completed' && <button type="button" disabled={busyId === ev.id} onClick={() => complete(ev)} className="px-2.5 py-1 text-xs rounded-lg font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">{busyId === ev.id ? 'Working…' : 'Mark Completed'}</button>}
                {!inPair && <button type="button" onClick={() => setEditing(ev)} className="px-2.5 py-1 text-xs rounded-lg font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50">Edit Event</button>}
              </>
            )}
          </div>
      </>
    )
  }
  const countLabel = (n) => `${n} participant${n === 1 ? '' : 's'}`
  const when = (x) => [formatShortDate(x.date), x.time].filter(Boolean).join(' · ')
  // A Bento summary tile inside an expanded card (skipped when empty).
  const tile = (label, value, wide = false) => (value ? (
    <div key={label} className={`min-w-0 rounded-xl bg-white border border-white shadow-sm px-3 py-2 ${wide ? 'col-span-2' : ''}`}>
      <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
      <div className="mt-0.5 text-sm font-semibold text-slate-800 break-words">{value}</div>
    </div>
  ) : null)
  const roleSideTile = (ev) => ((churchRoleOf(ev) || churchSideOf(ev))
    ? tile('Church role & side', <span className="flex flex-wrap gap-1.5">{roleSideBadges(ev)}</span>, true) : null)
  // Collapsed header: type pill + code + chevron only.
  const header = (rowKey, open, theme, typeLabel, code) => (
    <button type="button" onClick={() => setOpenId(open ? null : rowKey)} aria-expanded={open}
      className={`w-full text-left p-4 sm:p-5 flex items-center gap-3 ${theme.hover}`}>
      <span className={`text-xs font-bold px-3 py-1 rounded-full text-white shadow-sm bg-gradient-to-r ${theme.pill}`}>{typeLabel}</span>
      <span className="text-base font-black tracking-tight text-slate-800 min-w-0 flex-1 truncate">{code || '—'}</span>
      <ChevronDown className={`w-5 h-5 text-slate-400 flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  )

  return (
    <div className="w-full space-y-5 pb-24 lg:pb-0">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-800">Pastoral Events & Lifecycle Registry</h2>
          <p className="text-xs text-slate-500">Baptisms, weddings, dedications and burials. Saving an event updates each participant's PCS profile.</p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2 flex-shrink-0">
            <button type="button" onClick={syncEventLinks} disabled={syncMsg === 'busy' || !rawEvents || !pcsEntries.length}
              title="Link people on existing Marriage & Engagement events to their PCS profiles"
              className="min-h-[44px] px-4 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-bold hover:bg-slate-50 disabled:opacity-60">
              {syncMsg === 'busy' ? 'Linking…' : 'Sync / Link Existing Events'}
            </button>
            <button type="button" onClick={() => setEditing('new')} className="min-h-[44px] px-4 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold hover:bg-[#16304f]">
              + Create New Event
            </button>
          </div>
        )}
      </div>
      {syncMsg && syncMsg !== 'busy' && (
        <p role="status" className={`text-xs font-semibold rounded-lg px-3 py-2 border ${syncMsg.startsWith('!') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'}`}>
          {syncMsg.replace(/^!/, '')}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {[{ key: 'all', short: 'All' }, ...CARING_EVENT_TYPES].map((t) => {
          const on = filter === t.key
          return (
            <button key={t.key} type="button" aria-pressed={on} onClick={() => setFilter(t.key)}
              className={`min-h-[36px] px-4 rounded-full border text-xs font-bold shadow-sm transition-colors ${on ? themeOf(t.key).tab : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'}`}>
              {t.short}{t.key !== 'all' && events ? ` (${rows.filter((r) => rowHasType(r, t.key)).length})` : ''}
            </button>
          )
        })}
      </div>

      {renumberBusy && (filter === 'all' || filter === 'baptism') && (
        <p className="text-xs text-slate-500">Updating baptism serial numbers across all batches…</p>
      )}

      {loadError && <p className="text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">{loadError}</p>}

      {events === null ? (
        <p className="text-sm text-slate-400 text-center py-10">Loading…</p>
      ) : shown.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-12 text-center text-sm text-slate-400">
          No {filter === 'all' ? '' : caringEventType(filter).short.toLowerCase() + ' '}events yet.
        </div>
      ) : (
        <div className="space-y-3">
          {shown.map((row) => {
            const ev = row.event
            const t = caringEventType(ev.type)
            const open = openId === row.key
            if (row.engagement) {
              const eng = row.engagement
              const both = [eng, ev]
              const theme = THEME.pair
              return (
                <div key={row.key} className={`bg-white rounded-2xl border border-slate-200 border-l-4 ${theme.accent} shadow-sm overflow-hidden`}>
                  {header(row.key, open, theme, 'Marriage & Engagement', [eng.batchCode, ev.batchCode].filter(Boolean).join(' + '))}
                  {open && (
                    <div className={`border-t border-slate-100 ${theme.tint} p-4 sm:p-5 space-y-4`}>
                      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                        {tile('Status', statusPill(both.every((x) => x.status === 'completed')))}
                        {tile('Participants', countLabel(ev.participants?.length || 0))}
                        {roleSideTile(ev)}
                        {tile('Engagement', when(eng) || '—')}
                        {tile('Marriage', when(ev) || '—')}
                        {tile('Venue', eng.venue && eng.venue !== ev.venue ? `${eng.venue} • ${ev.venue || '—'}` : ev.venue, true)}
                      </div>
                      {both.map((x) => (
                        <section key={x.id} className={`rounded-2xl bg-white border border-slate-200 border-l-4 ${themeOf(x.type).accent} p-4 sm:p-5 space-y-3 shadow-sm`}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full text-white bg-gradient-to-r ${themeOf(x.type).pill}`}>{caringEventType(x.type).short}</span>
                            <span className="text-sm font-black text-slate-800">{x.batchCode || '—'}</span>
                            {statusPill(x.status === 'completed')}
                            <span className="text-sm text-slate-600">{when(x)}</span>
                            {x.venue && <span className="text-xs text-slate-400">{x.venue}</span>}
                          </div>
                          {eventDetails(x, true)}
                        </section>
                      ))}
                      {canEdit && (
                        <button type="button" onClick={() => setEditing({ ...ev, engagementEventId: eng.id })}
                          className="min-h-[44px] px-5 rounded-xl bg-gradient-to-r from-violet-600 to-purple-600 text-white text-sm font-bold shadow-sm hover:from-violet-700 hover:to-purple-700">Edit Marriage & Engagement</button>
                      )}
                    </div>
                  )}
                </div>
              )
            }
            const theme = themeOf(ev.type)
            return (
              <div key={row.key} className={`bg-white rounded-2xl border border-slate-200 border-l-4 ${theme.accent} shadow-sm overflow-hidden`}>
                {header(row.key, open, theme, t.short, ev.batchCode)}
                {open && (
                  <div className={`border-t border-slate-100 ${theme.tint} p-2 sm:p-5 space-y-3 sm:space-y-4`}>
                    {/* One summary line (Dec 2026, user's call): Status · Date & time · Participants · Venue */}
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 px-1 text-sm text-slate-700">
                      {statusPill(ev.status === 'completed')}
                      {[when(ev), countLabel(ev.participants?.length || 0), ev.venue].filter(Boolean).map((s) => (
                        <span key={s} className="min-w-0 break-words"><span className="text-slate-300" aria-hidden>· </span>{s}</span>
                      ))}
                      {(churchRoleOf(ev) || churchSideOf(ev)) && <span className="flex flex-wrap gap-1.5">{roleSideBadges(ev)}</span>}
                    </div>
                    <div className="rounded-2xl bg-white border border-slate-200 p-3 sm:p-5 space-y-3 shadow-sm">
                      {eventDetails(ev)}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {editing && (
        <EventFormModal
          initial={editing === 'new' ? null : editing}
          events={events || []}
          pcsEntries={pcsEntries}
          visitorEntries={visitorPickEntries}
          riverKids={riverKids}
          dedicationApps={dedicationApps}
          defaultOfficiant={defaultOfficiant}
          savedBy={savedBy}
          canDelete={canDelete}
          onReopen={reopen}
          onDelete={remove}
          onClose={() => setEditing(null)}
        />
      )}
      {certPreview && (
        <BaptismCertificatePreview certs={certPreview.certs} filename={certPreview.filename} downloadOnly={!!certPreview.downloadOnly} onClose={() => setCertPreview(null)} />
      )}
      {certGate && (
        <BaptismCertificateDetailsModal
          certs={certGate.certs}
          onCancel={() => setCertGate(null)}
          onSaved={async (updated) => {
            const { filename, action } = certGate
            setCertGate(null)
            setCertBusy('gate')
            try { await (action === 'download' ? downloadBaptismCertificates : printOrDownloadBaptismCertificates)(updated, filename) } catch (e) { console.error('Baptism certificates', e); alert('Could not create the certificate. Please try again.') }
            setCertBusy('')
          }}
        />
      )}
      {marriageCerts && <MarriageCertificatePreview certificates={marriageCerts} onClose={() => setMarriageCerts(null)} />}
    </div>
  )
}
