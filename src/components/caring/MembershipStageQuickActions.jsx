import { useState } from 'react'
import { updateApplication } from '../../services/firestore'
import { advanceBlockReason } from '../../utils/membershipPipeline'
import { getMemberDisplayName } from '../../utils/displayName'

const BTN = 'inline-flex items-center justify-center min-h-[34px] px-3 rounded-lg text-xs font-bold disabled:opacity-50 whitespace-nowrap'
const LINK_DAYS = 30
const tenDigits = (p) => String(p || '').replace(/\D/g, '').slice(-10)

/**
 * Inline controls for a membership candidate's CURRENT stage, inside the expanded
 * row of My Workspace → Membership Onboarding Pipeline:
 *
 *   Stage 3 Application → Send / Resend Application Link (re-opens an expired link) · Copy link
 *   Stages 4–8          → the stage's own action (Mark Verified, Notify Cell Leader, …),
 *                         opening the same stage window as the tracker (`onOpenStage`)
 *
 * `linkOnly` = just the Stage 3 link controls (the full tracker already shows the
 * stage action button itself).
 */
export default function MembershipStageQuickActions({ entry, stages, cur, application, canCaring, canPastor, canFirstLady = false, onOpenStage, linkOnly = false }) {
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  if (!cur) return null

  if (cur.key === 'applicationSubmitted') {
    if (!canCaring) return null
    if (!application) {
      return <p className="text-[11px] opacity-90">No application link yet. Create it from their PCS profile → Membership Application.</p>
    }
    const name = getMemberDisplayName(entry)
    const link = `${window.location.origin}/membership-apply?token=${application.id}`
    const phone = tenDigits(entry.phone || application.prefill?.phone)
    const expired = application.status === 'pending' && application.expiresAt instanceof Date && application.expiresAt < new Date()
    const copy = async () => {
      try { await navigator.clipboard.writeText(link); setMsg('✔ Application link copied.') } catch { window.prompt('Copy this link:', link) }
    }
    const send = async () => {
      setBusy(true); setMsg('')
      try {
        if (expired) await updateApplication('membership', application.id, { expiresAt: new Date(Date.now() + LINK_DAYS * 24 * 60 * 60 * 1000) })
        if (phone.length === 10) {
          window.open(`https://wa.me/91${phone}?text=${encodeURIComponent(`Hi ${name}, please complete your Membership Application here:\n${link}`)}`, '_blank', 'noopener,noreferrer')
          if (expired) setMsg(`✔ Link re-opened for ${LINK_DAYS} days.`)
        } else {
          await copy()
          setMsg(`✔ No phone number on file. Link copied: send it to ${name}.`)
        }
      } catch (e) {
        console.error('Membership link resend', e)
        setMsg('Could not re-open the link. Please try again.')
      }
      setBusy(false)
    }
    return (
      <div className="space-y-1.5" onClick={(ev) => ev.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} onClick={send}
            className={`${BTN} ${phone.length === 10 ? 'bg-green-600 hover:bg-green-700' : 'bg-indigo-600 hover:bg-indigo-700'} text-white`}>
            {busy ? 'Working…' : `Send / Resend Application Link${phone.length === 10 ? ' on WhatsApp' : ''}`}
          </button>
          <button type="button" onClick={copy} className={`${BTN} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>Copy link</button>
          {expired && <span className="text-[11px] text-red-600">Link expired, sending re-opens it.</span>}
        </div>
        {msg && <p className={`text-[11px] ${msg.startsWith('✔') ? 'text-emerald-700' : 'text-red-600'}`}>{msg}</p>}
      </div>
    )
  }

  if (linkOnly || cur.auto) return null
  if (advanceBlockReason(cur, stages, { canCaring, canPastor, canFirstLady })) return null
  const interviewToConduct = cur.key === 'membershipInterview' && ['Accepted', 'Follow-up Required'].includes(entry.membershipPipeline?.interview?.status)
  return (
    <div onClick={(ev) => ev.stopPropagation()}>
      <button type="button" onClick={() => onOpenStage?.(cur.key)} className={`${BTN} bg-indigo-600 text-white hover:bg-indigo-700`}>
        {interviewToConduct ? '📋 Conduct Membership Interview' : cur.action}
      </button>
    </div>
  )
}
