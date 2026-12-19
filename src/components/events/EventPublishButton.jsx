import { useState } from 'react'
import { Globe, EyeOff } from 'lucide-react'
import { setDepartmentEventPublished } from '../../services/firestore'

// Event Management: Publish Event / Unpublish. Published events show their Run of
// Show to every department and login (PublishedEventsBanner). `onChange(patch)` lets
// the page update its copy at once.

const fmt = (d) => (d instanceof Date && !isNaN(d.getTime())
  ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '')

export default function EventPublishButton({ event, by = '', onChange, tone = 'light', className = '' }) {
  const [busy, setBusy] = useState(false)
  const published = event?.isPublished === true
  const toggle = async () => {
    if (!event?.id) return
    const next = !published
    if (!next && !window.confirm(`Unpublish "${event.name || 'this event'}"? Other departments will stop seeing its program until you publish it again.`)) return
    setBusy(true)
    try {
      await setDepartmentEventPublished(event, next, by)
      onChange?.(next ? { isPublished: true, publishedAt: new Date(), publishedBy: by } : { isPublished: false })
    } catch (e) {
      console.error('Publish event', e)
      alert(e?.code === 'permission-denied' ? 'You do not have permission to publish this event.' : 'Could not update. Please try again.')
    }
    setBusy(false)
  }
  const dark = tone === 'dark' // on the coloured Live Control banner
  const title = published ? `Published${event.publishedBy ? ` by ${event.publishedBy}` : ''}${fmt(event.publishedAt) ? ` on ${fmt(event.publishedAt)}` : ''}` : ''

  return (
    <span className={`inline-flex flex-wrap items-center gap-2 ${className}`}>
      {published && (
        <span title={title} className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-full border ${dark ? 'bg-white/20 border-white/40 text-white' : 'bg-emerald-50 border-emerald-200 text-emerald-700'}`}>
          <Globe className="w-3.5 h-3.5" /> Published
        </span>
      )}
      <button type="button" disabled={busy || !event?.id} onClick={toggle} title={title || 'Show this event program to every department'}
        className={`inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-sm font-semibold disabled:opacity-60 ${
          published
            ? (dark ? 'border border-white/50 text-white hover:bg-white/15' : 'border border-slate-300 text-slate-700 hover:bg-slate-50')
            : (dark ? 'bg-white text-indigo-700 hover:bg-indigo-50 shadow-sm' : 'bg-emerald-600 text-white hover:bg-emerald-700')}`}>
        {published ? <EyeOff className="w-4 h-4" /> : <Globe className="w-4 h-4" />}
        {busy ? 'Saving…' : published ? 'Unpublish' : 'Publish Event'}
      </button>
    </span>
  )
}
