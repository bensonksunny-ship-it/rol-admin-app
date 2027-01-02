import { useState } from 'react'
import { Copy, Check, Link2, MessageCircle, RefreshCw, Share2, Trash2, Users, X } from 'lucide-react'
import {
  createEventLiveLink,
  updateEventLiveSettings,
  refreshEventLiveRoster,
  revokeEventLiveLink,
} from '../../services/firestore'
import { eventLiveUrl, liveLinkExpired, defaultLiveExpiry } from '../../utils/eventLiveLink'

// Event Management → Live Control header → Share Live Link. One link per event
// (/live/{eventId}?token=…) that volunteers open on their phones with no login to
// run the stage timer and/or mark attendance. Staff choose what it may do, an
// optional 4-digit PIN and the day after which it stops working.

const ddmmyyyy = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}

function Toggle({ label, hint, on, onChange, disabled }) {
  return (
    <label className={`flex items-start justify-between gap-3 rounded-xl border border-slate-200 p-3 ${disabled ? 'opacity-60' : 'cursor-pointer hover:bg-slate-50'}`}>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-800">{label}</span>
        <span className="block text-xs text-slate-500">{hint}</span>
      </span>
      <input type="checkbox" className="sr-only" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span aria-hidden="true" className={`relative mt-0.5 w-11 h-6 flex-shrink-0 rounded-full transition ${on ? 'bg-indigo-600' : 'bg-slate-300'}`}>
        <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
      </span>
    </label>
  )
}

export default function EventLiveShareButton({ event, link, live, userProfile, className = '' }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  // New-link form (also used for Regenerate).
  const [timer, setTimer] = useState(true)
  const [attendance, setAttendance] = useState(true)
  const [pin, setPin] = useState('')
  const [expiresOn, setExpiresOn] = useState('')
  const [pinEdit, setPinEdit] = useState('')

  const by = userProfile?.displayName || userProfile?.name || userProfile?.email || ''
  const token = link?.token || ''
  const url = token && event?.id ? eventLiveUrl(event.id, token) : ''
  const expired = liveLinkExpired(live?.expiresOn)
  // live: undefined while loading, null when the link's public record is gone.
  const broken = !!token && live === null
  const perms = live?.perms || { timer: true, attendance: true }

  const openPanel = () => {
    setError('')
    setPin('')
    setPinEdit('')
    setTimer(true)
    setAttendance(true)
    setExpiresOn(defaultLiveExpiry(event?.date))
    setOpen(true)
  }

  const run = async (key, fn) => {
    setBusy(key)
    setError('')
    try { await fn() } catch (e) { setError(e?.message || 'Something went wrong. Please try again.') }
    setBusy('')
  }
  const validPin = (p) => p === '' || /^\d{4}$/.test(p)

  const generate = () => run('create', async () => {
    if (!validPin(pin)) throw new Error('The PIN must be 4 digits (or leave it empty).')
    if (liveLinkExpired(expiresOn)) throw new Error('"Stops working after" is a past date. Choose today or later, or clear it.')
    await createEventLiveLink(event, { timer, attendance, pin, expiresOn }, by)
    setPin('')
  })
  const regenerate = () => {
    if (!window.confirm('Make a new link? The current link stops working at once; share the new one with your volunteers. Any PIN is cleared.')) return
    run('regen', () => createEventLiveLink(event, {
      timer: perms.timer, attendance: perms.attendance, pin: '', expiresOn: live && !expired ? live.expiresOn || '' : defaultLiveExpiry(event?.date),
    }, by))
  }
  const revoke = () => {
    if (!window.confirm('Revoke this link? Volunteers using it lose access immediately.')) return
    run('revoke', () => revokeEventLiveLink(event.id))
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch { window.prompt('Copy this link:', url) }
  }
  const whatsapp = () => {
    const text = `Live Control for ${event?.name || 'the event'}${event?.date ? ` (${ddmmyyyy(event.date)})` : ''}. Open on your phone, no login needed:\n${url}`
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener')
  }

  if (!event?.id) return null
  return (
    <>
      <button type="button" onClick={openPanel}
        className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-full text-sm font-bold transition ${className}`}>
        <Share2 size={16} /> {token ? 'Live Link' : 'Share Live Link'}
        {token && (expired || broken
          ? <span className="w-2 h-2 rounded-full bg-red-500" aria-label="link not working" />
          : <span className="w-2 h-2 rounded-full bg-emerald-400" aria-label="link active" />)}
      </button>

      {open && (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 sm:p-4" onClick={() => setOpen(false)}>
          <div className="rol-solid bg-white text-slate-900 w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] overflow-y-auto p-4 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-lg font-bold flex items-center gap-2"><Link2 size={18} className="text-indigo-600" /> Share Live Link</h3>
                <p className="text-xs text-slate-500">{event.name || 'Event'}{event.date ? ` · ${ddmmyyyy(event.date)}` : ''}. Volunteers open it on their phone with no login. They see only this event&apos;s programs and attendance.</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="w-10 h-10 flex-shrink-0 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100"><X size={18} /></button>
            </div>

            {!token ? (
              <div className="space-y-3">
                <Toggle label="Stage Timer Control" hint="START / NEXT PROGRAM and undo the last start." on={timer} onChange={setTimer} />
                <Toggle label="Attendance Marking" hint="Mark cell members present and add walk-in guests." on={attendance} onChange={setAttendance} />
                <label className="block">
                  <span className="block text-xs font-semibold text-slate-600 mb-1">PIN (optional, 4 digits)</span>
                  <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric" placeholder="No PIN"
                    className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm tracking-[0.3em]" />
                </label>
                <label className="block">
                  <span className="block text-xs font-semibold text-slate-600 mb-1">Stops working after</span>
                  <input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)}
                    className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm" />
                  <span className="block mt-1 text-xs text-slate-500">{expiresOn ? `Works until the end of ${ddmmyyyy(expiresOn)}.` : 'No expiry: works until you revoke it.'}</span>
                </label>
                <button type="button" disabled={!!busy || (!timer && !attendance)} onClick={generate}
                  className="w-full min-h-[48px] rounded-xl bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-500 text-white text-sm font-bold disabled:opacity-60">
                  {busy === 'create' ? 'Creating link…' : 'Create Live Link'}
                </button>
                {!timer && !attendance && <p className="text-xs text-amber-700">Turn on at least one permission.</p>}
              </div>
            ) : (
              <div className="space-y-3">
                {(expired || broken) && (
                  <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                    {expired
                      ? `This link stopped working after ${ddmmyyyy(live.expiresOn)}. Choose a later date below to turn it back on.`
                      : 'This link no longer works. Press Regenerate and share the new one.'}
                  </p>
                )}
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-500 mb-1">Link</p>
                  <p className="text-xs font-mono break-all text-slate-700">{url}</p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button type="button" onClick={copy} className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 text-white text-sm font-bold">
                      {copied ? <><Check size={16} /> Copied</> : <><Copy size={16} /> Copy Link</>}
                    </button>
                    <button type="button" onClick={whatsapp} className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 text-white text-sm font-bold">
                      <MessageCircle size={16} /> WhatsApp
                    </button>
                  </div>
                </div>

                {broken ? null : !live ? (
                  <p className="text-xs text-slate-500">Loading link settings…</p>
                ) : (
                  <>
                    <Toggle label="Stage Timer Control" hint="START / NEXT PROGRAM and undo the last start." on={!!perms.timer} disabled={!!busy}
                      onChange={(v) => run('perm', () => updateEventLiveSettings(token, { timer: v, attendance: !!perms.attendance }))} />
                    <Toggle label="Attendance Marking" hint="Mark cell members present and add walk-in guests." on={!!perms.attendance} disabled={!!busy}
                      onChange={(v) => run('perm', () => updateEventLiveSettings(token, { timer: !!perms.timer, attendance: v }))} />
                    <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                      <p className="text-sm font-semibold text-slate-800">PIN <span className="font-normal text-slate-500">· {live.pinHash ? 'set' : 'none'}</span></p>
                      <div className="flex gap-2">
                        <input value={pinEdit} onChange={(e) => setPinEdit(e.target.value.replace(/\D/g, '').slice(0, 4))} inputMode="numeric"
                          placeholder={live.pinHash ? 'New 4-digit PIN' : '4-digit PIN'} className="min-w-0 flex-1 min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm tracking-[0.3em]" />
                        <button type="button" disabled={!!busy || !/^\d{4}$/.test(pinEdit)}
                          onClick={() => run('pin', async () => { await updateEventLiveSettings(token, { pin: pinEdit }); setPinEdit('') })}
                          className="min-h-[44px] px-4 rounded-lg bg-slate-800 text-white text-sm font-semibold disabled:opacity-50">Save</button>
                        {live.pinHash && (
                          <button type="button" disabled={!!busy} onClick={() => run('pin', () => updateEventLiveSettings(token, { pin: '' }))}
                            className="min-h-[44px] px-3 rounded-lg text-sm font-semibold text-red-600 hover:bg-red-50">Remove</button>
                        )}
                      </div>
                    </div>
                    <label className="block rounded-xl border border-slate-200 p-3">
                      <span className="block text-sm font-semibold text-slate-800 mb-1">Stops working after</span>
                      <input type="date" value={live.expiresOn || ''} disabled={!!busy}
                        onChange={(e) => run('exp', () => updateEventLiveSettings(token, { expiresOn: e.target.value }))}
                        className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm" />
                      <span className="block mt-1 text-xs text-slate-500">{expired ? `Stopped working after ${ddmmyyyy(live.expiresOn)}.` : live.expiresOn ? `Works until the end of ${ddmmyyyy(live.expiresOn)}.` : 'No expiry: works until you revoke it.'}</span>
                    </label>
                    <button type="button" disabled={!!busy} onClick={() => run('roster', () => refreshEventLiveRoster(token))}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                      <Users size={16} /> {busy === 'roster' ? 'Updating cell lists…' : 'Update cell member lists'}
                    </button>
                  </>
                )}

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button type="button" disabled={!!busy} onClick={regenerate}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-indigo-200 text-indigo-700 text-sm font-semibold hover:bg-indigo-50">
                    <RefreshCw size={15} /> {busy === 'regen' ? 'Making…' : 'Regenerate'}
                  </button>
                  <button type="button" disabled={!!busy} onClick={revoke}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-200 text-red-600 text-sm font-semibold hover:bg-red-50">
                    <Trash2 size={15} /> {busy === 'revoke' ? 'Revoking…' : 'Revoke'}
                  </button>
                </div>
              </div>
            )}
            {error && <p className="text-sm text-red-600">{error}</p>}
          </div>
        </div>
      )}
    </>
  )
}
