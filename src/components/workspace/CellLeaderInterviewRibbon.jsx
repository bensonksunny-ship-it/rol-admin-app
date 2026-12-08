import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import {
  subscribeMyBaptismSignoffs, subscribeMyCellLeaderApprovals, subscribeMyMarriageSignoffs, scheduleCellLeaderCall,
  getMyPendingInterviewRequests, submitCellLeaderInterview, submitBaptismCellSignoff, interviewTypeOfNotification,
} from '../../services/firestore'
import { RIBBON_BAR } from '../../constants/ribbon'
import { useAllApplicationReviewTemplates } from '../../hooks/useApplicationReviewTemplate'
import {
  INTERVIEW_TYPES, INTERVIEW_TYPE_LABEL, INTERVIEW_TEMPLATE_OF, fillInstructions, missingRequired, unifyInterviewQuestions, splitInterviewAnswers,
} from '../../constants/applicationReviewTemplates'
import { scheduleSummary, scheduleWhere } from '../../utils/meetingSchedule'
import ReviewQuestionFields from '../ReviewQuestionFields'
import SignaturePad from '../SignaturePad'
import ScheduleMeetingModal from './ScheduleMeetingModal'

// Unified Cell Leader Interview (Dec 2026, user's call): Baptism Stage 2, Membership
// Stage 5 and Marriage Stage 6 each asked the Cell Leader to meet / call the
// applicant. Now one ribbon per person and ONE form holding the questions of every
// application that person has open (repeated questions once). Submitting completes
// each request and saves an interview that Caring's later requests reuse for 3
// months (same cell) — see services/firestore.js → submitCellLeaderInterview.

const telHref = (phone) => {
  const digits = String(phone || '').replace(/[^\d+]/g, '')
  if (!digits) return ''
  if (digits.startsWith('+')) return `tel:${digits}`
  return `tel:${digits.length === 10 ? `+91${digits}` : digits}`
}
const fmtDay = (iso) => {
  const d = iso ? new Date(iso) : null
  return d && !isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}
const personKey = (n) => n.candidatePcsId || n.id
const personName = (ns) => ns.find((n) => n.candidateName)?.candidateName || ns.find((n) => n.coupleName)?.coupleName || 'the applicant'
const typesOf = (ns) => INTERVIEW_TYPES.filter((t) => ns.some((n) => interviewTypeOfNotification(n) === t))

/** One interview for one person. `group` = that person's pending requests to this leader. */
export function CellLeaderInterviewModal({ group, myName, uid, email, onClose }) {
  const [notifs, setNotifs] = useState(group)
  const [answers, setAnswers] = useState({})
  const [notes, setNotes] = useState('')
  const [signature, setSignature] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null) // { examLink } after submitting
  const [copied, setCopied] = useState(false)
  const templates = useAllApplicationReviewTemplates()
  const pcsId = group[0]?.candidatePcsId || ''

  // Opened with one request (e.g. from Action Required)? Pull in the person's others.
  useEffect(() => {
    if (!pcsId) return
    let live = true
    getMyPendingInterviewRequests({ uid, email }, pcsId).then((more) => {
      if (live && more.length) setNotifs((cur) => [...cur, ...more.filter((m) => !cur.some((c) => c.id === m.id))])
    })
    return () => { live = false }
  }, [pcsId, uid, email])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const requested = typesOf(notifs)
  const marriageNotif = notifs.find((n) => n.type === 'marriage_cell_signoff')
  const baptismNotif = notifs.find((n) => n.type === 'baptism_cell_signoff')
  const membershipNotif = notifs.find((n) => n.type === 'cell_leader_approval')
  // Questions: every open application of the person (Caring stamps them on each
  // request). A Marriage request covered by a still-valid interview asks none.
  const questionTypes = useMemo(() => {
    const all = new Set()
    notifs.forEach((n) => {
      if (n.type === 'marriage_cell_signoff' && n.interview?.id) return
      ;(n.interviewTypes?.length ? n.interviewTypes : [interviewTypeOfNotification(n)]).forEach((t) => all.add(t))
    })
    return INTERVIEW_TYPES.filter((t) => all.has(t))
  }, [notifs])
  const rows = useMemo(() => unifyInterviewQuestions(questionTypes, templates).map((r) => (questionTypes.length > 1
    ? { ...r, q: { ...r.q, hint: [r.q.hint, `For: ${r.refs.map((x) => INTERVIEW_TYPE_LABEL[x.type]).join(' · ')}`].filter(Boolean).join(' · ') } }
    : r)), [questionTypes, templates])
  const questions = rows.map((r) => r.q)
  const missing = missingRequired(questions, answers)
  const needsSignature = !!marriageNotif
  const canSubmit = missing.length === 0 && (!needsSignature || (agreed && signature))
  const name = personName(notifs)
  const first = String(name).split(/\s+/)[0]
  const phone = notifs.find((n) => n.candidatePhone)?.candidatePhone || ''
  const photo = notifs.find((n) => n.candidatePhotoUrl)?.candidatePhotoUrl || ''
  const cell = notifs.find((n) => n.candidateCell)?.candidateCell || ''
  const since = notifs.find((n) => n.attendingSince)?.attendingSince || ''
  const schedule = membershipNotif?.schedule
  const tel = telHref(phone)

  const permissionMsg = 'Could not save: this request was already answered, or it was sent to a different cell leader. Please contact the Caring team.'
  const submit = async () => {
    setBusy(true); setError('')
    try {
      const perType = splitInterviewAnswers(rows, answers, questionTypes, templates)
      const { failed } = await submitCellLeaderInterview({
        notifs, pcsEntryId: pcsId, candidateName: name, types: questionTypes, perType, notes,
        signatureDataUrl: signature, by: myName, uid, email,
      })
      if (failed.length) {
        setError(failed.some((f) => f.error?.code === 'permission-denied') ? permissionMsg
          : `Saved, but ${failed.map((f) => INTERVIEW_TYPE_LABEL[f.type]).join(' / ')} could not be updated. Please try again or tell the Caring team.`)
      } else if (baptismNotif) {
        setDone({ examLink: `${window.location.origin}/baptism-exam?token=${baptismNotif.applicationId}` })
      } else onClose()
    } catch (e) {
      console.error('submitCellLeaderInterview', e)
      setError(e?.code === 'permission-denied' ? permissionMsg : 'Could not submit. Please check your connection and try again.')
    }
    setBusy(false)
  }
  // Baptism only: "not ready yet" flags Stage 2 (note required); other requests stay open.
  const notReady = async () => {
    if (!notes.trim()) { setError('Please add a short note on what is still needed for baptism.'); return }
    setBusy(true); setError('')
    try {
      await submitBaptismCellSignoff(baptismNotif, { ready: false, notes, by: myName, uid })
      if (notifs.length === 1) onClose()
      else setNotifs((cur) => cur.filter((n) => n.id !== baptismNotif.id))
    } catch (e) {
      console.error('submitBaptismCellSignoff', e)
      setError(e?.code === 'permission-denied' ? permissionMsg : 'Could not submit. Please try again.')
    }
    setBusy(false)
  }

  const copy = async () => {
    try { await navigator.clipboard.writeText(done.examLink); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { window.prompt('Copy this link:', done.examLink) }
  }

  return createPortal(
    <div className="fixed inset-0 z-[90] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`Cell Leader Interview — ${name}`}
        className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 bg-indigo-700 text-white px-5 py-3 flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="font-bold truncate">Cell Leader Interview</p>
            <p className="text-[11px] text-white/80 truncate">{requested.map((t) => INTERVIEW_TYPE_LABEL[t]).join(' · ')}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full hover:bg-white/15 flex items-center justify-center text-lg">×</button>
        </div>

        {done ? (
          <div className="p-5 space-y-4 text-center">
            <div className="w-12 h-12 mx-auto rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center text-xl">✓</div>
            <p className="font-bold text-slate-800">Interview saved, thank you!</p>
            <p className="text-sm text-slate-600">{first}'s baptism exam is now open. Send them the link:</p>
            <div className="grid grid-cols-2 gap-2">
              <a href={`https://wa.me/?text=${encodeURIComponent(`Hi ${first}, you're ready for the next step towards baptism! Please take this short exam: ${done.examLink}`)}`}
                target="_blank" rel="noreferrer" className="min-h-[44px] rounded-xl bg-emerald-600 text-white text-sm font-bold flex items-center justify-center">Share on WhatsApp</a>
              <button type="button" onClick={copy} className="min-h-[44px] rounded-xl border border-slate-300 text-sm font-bold text-slate-700 hover:bg-slate-50">
                {copied ? 'Copied ✓' : 'Copy exam link'}
              </button>
            </div>
            <button type="button" onClick={onClose} className="text-xs font-semibold text-slate-500 hover:text-slate-700">Done</button>
          </div>
        ) : (
          <div className="p-5 space-y-4">
            <div className="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
              {photo
                ? <img src={photo} alt="" className="w-14 h-14 rounded-full object-cover flex-shrink-0" />
                : <span className="w-14 h-14 rounded-full bg-indigo-100 text-indigo-700 text-xl font-black flex items-center justify-center flex-shrink-0">{(name || '?')[0].toUpperCase()}</span>}
              <div className="min-w-0">
                <p className="font-bold text-slate-900">{name}</p>
                {tel ? <a href={tel} className="text-blue-600 font-bold underline">📞 {phone}</a> : <p className="text-sm text-slate-400">No phone number on record</p>}
                <p className="text-xs text-slate-500 mt-0.5">{[cell, since].filter(Boolean).join(' · ') || 'Cell attendance not recorded'}</p>
              </div>
            </div>

            {questionTypes.length > 1 && (
              <p className="text-xs text-indigo-900 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2">
                One meeting covers {questionTypes.map((t) => INTERVIEW_TYPE_LABEL[t]).join(', ')}. Questions asked for more than one application appear once.
              </p>
            )}
            {schedule?.at && (
              <p className="text-xs font-semibold text-sky-800 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
                🗓 {scheduleSummary(schedule)}{scheduleWhere(schedule) ? ` · ${scheduleWhere(schedule)}` : ''}
              </p>
            )}

            {rows.length > 0 ? (
              <div>
                <p className="text-sm font-bold text-slate-800">Interview questions</p>
                {questionTypes.map((t) => templates[INTERVIEW_TEMPLATE_OF[t]]?.instructions?.trim()).filter(Boolean)
                  .filter((x, i, a) => a.indexOf(x) === i)
                  .map((ins) => <p key={ins} className="text-xs text-slate-500 whitespace-pre-line">{fillInstructions(ins, first)}</p>)}
                <div className="mt-2">
                  <ReviewQuestionFields questions={questions} answers={answers} accent="indigo"
                    onChange={(key, value) => setAnswers((a) => ({ ...a, [key]: value }))} />
                </div>
              </div>
            ) : marriageNotif?.interview?.id && (
              <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                ✓ Interview already done{marriageNotif.interview.leaderName ? ` with ${marriageNotif.interview.leaderName}` : ''}{fmtDay(marriageNotif.interview.at) ? ` on ${fmtDay(marriageNotif.interview.at)}` : ''}. Only your signature is needed.
              </p>
            )}

            {needsSignature && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-3 space-y-3">
                <p className="text-sm font-bold text-rose-900">Marriage application: your signature</p>
                <label className="flex items-start gap-3 cursor-pointer">
                  <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 w-5 h-5 accent-rose-600 flex-shrink-0" />
                  <span className="text-sm text-slate-700 leading-relaxed">
                    As their Cell Leader, I know {marriageNotif.coupleName ? <b>{marriageNotif.coupleName}</b> : 'this applicant'} through our cell meeting and endorse their marriage application.
                  </span>
                </label>
                <SignaturePad onChange={setSignature} />
              </div>
            )}

            <label className="block">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Notes {baptismNotif ? '(needed if not ready for baptism yet)' : '(optional)'}</span>
              <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything the Caring team should know"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-200" />
            </label>

            {error && <p className="text-sm text-red-600">{error}</p>}
            <button type="button" disabled={busy || !canSubmit} onClick={submit}
              className="w-full min-h-[44px] rounded-xl bg-indigo-700 text-white text-sm font-bold hover:bg-indigo-800 disabled:opacity-50">
              {busy ? 'Saving…' : needsSignature && !rows.length ? '✓ Sign & endorse' : `✓ Submit interview${requested.length > 1 ? ` (${requested.map((t) => INTERVIEW_TYPE_LABEL[t]).join(' + ')})` : ''}`}
            </button>
            {!canSubmit && (
              <p className="text-[11px] text-slate-400 text-center">
                {missing.length ? 'Answer every required question' : ''}{missing.length && needsSignature ? ', then ' : ''}{needsSignature && (!agreed || !signature) ? 'tick the endorsement and sign' : ''} to submit.
              </p>
            )}
            {baptismNotif && (
              <button type="button" disabled={busy} onClick={notReady}
                className="w-full min-h-[40px] rounded-xl border border-amber-300 text-amber-800 text-sm font-semibold hover:bg-amber-50 disabled:opacity-50">
                Not ready for baptism yet
              </button>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

/**
 * My Workspace → Cell Leader: one indigo ribbon per person with pending Baptism /
 * Membership / Marriage requests. "Start Interview" opens the unified form. Live.
 */
export default function CellLeaderInterviewRibbon({ uid, email, myName }) {
  const [feeds, setFeeds] = useState({ baptism: [], membership: [], marriage: [] })
  const [open, setOpen] = useState(null) // group being interviewed
  const [scheduling, setScheduling] = useState(null) // membership request being scheduled
  useEffect(() => {
    const set = (k) => (list) => setFeeds((f) => ({ ...f, [k]: list }))
    const unsubs = [
      subscribeMyBaptismSignoffs({ uid, email }, set('baptism')),
      subscribeMyCellLeaderApprovals({ uid, email }, set('membership')),
      subscribeMyMarriageSignoffs({ uid, email }, set('marriage')),
    ]
    return () => unsubs.forEach((u) => u())
  }, [uid, email])

  const groups = useMemo(() => {
    const map = new Map()
    ;[...feeds.baptism, ...feeds.membership, ...feeds.marriage].forEach((n) => {
      const k = personKey(n)
      map.set(k, [...(map.get(k) || []), n])
    })
    return [...map.values()]
  }, [feeds])

  if (!groups.length && !open) return null
  const hello = String(myName || groups[0]?.[0]?.cellLeaderName || '').trim().split(/\s+/)[0] || 'there'
  return (
    <div>
      {groups.map((g) => {
        const types = typesOf(g)
        const membership = g.find((n) => n.type === 'cell_leader_approval')
        const signOnly = g.length === 1 && g[0].type === 'marriage_cell_signoff' && g[0].interview?.id
        const cell = g.find((n) => n.candidateCell)?.candidateCell
        return (
          <div key={personKey(g[0])} className={`${RIBBON_BAR} rounded-xl bg-indigo-700 text-white shadow-md justify-between my-3`}>
            <span className="min-w-0 text-sm font-medium tracking-wide">
              {membership?.schedule?.at
                ? <>Hello {hello}, your interview with <b>{personName(g)}</b> is set for {scheduleSummary(membership.schedule)}.</>
                : signOnly
                ? <>Hello {hello}, please sign the marriage application of <b>{personName(g)}</b>{cell ? ` (${cell})` : ''}.</>
                : <>Hello {hello}, Cell Leader Interview for <b>{personName(g)}</b>{cell ? ` (${cell})` : ''}: {types.map((t) => INTERVIEW_TYPE_LABEL[t]).join(' · ')}.</>}
            </span>
            <div className="flex-shrink-0 flex flex-col sm:flex-row gap-1.5">
              {membership && (
                <button type="button" onClick={() => setScheduling(membership)}
                  className="bg-white text-indigo-700 hover:bg-indigo-50 text-xs font-bold px-3 py-1.5 rounded-lg shadow-sm whitespace-nowrap">
                  {membership.schedule?.at ? '🗓 Reschedule' : '✔ Accept & Schedule'}
                </button>
              )}
              <button type="button" onClick={() => setOpen(g)}
                className={`${membership ? 'bg-indigo-900/60 hover:bg-indigo-900 text-white' : 'bg-white text-indigo-700 hover:bg-indigo-50'} text-xs font-bold px-3 py-1.5 rounded-lg flex items-center justify-center gap-1 whitespace-nowrap`}>
                {signOnly ? 'Sign' : 'Start Interview'} <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )
      })}
      {/* Kept mounted after the requests close so the exam-link step stays visible. */}
      {open && <CellLeaderInterviewModal group={open} myName={myName} uid={uid} email={email} onClose={() => setOpen(null)} />}
      {scheduling && (
        <ScheduleMeetingModal
          title={scheduling.schedule?.at ? 'Reschedule Interview' : 'Schedule Interview'}
          subtitle={`${scheduling.candidateName || 'Applicant'}${scheduling.candidateCell ? ` · ${scheduling.candidateCell}` : ''}`}
          initial={scheduling.schedule || null}
          defaultPhone={scheduling.candidatePhone || ''}
          onSave={(sched) => scheduleCellLeaderCall(scheduling, sched, myName)}
          onClose={() => setScheduling(null)}
        />
      )}
    </div>
  )
}
