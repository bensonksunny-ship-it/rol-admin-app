import { useEffect, useState } from 'react'
import { subscribeMarriageApplicationsForEntry } from '../../services/firestore'
import { pendingChangeRequests } from '../../utils/marriageCouple'
import { resolveMarriageStages, marriageStageSummary } from '../../utils/marriagePipeline'

/** "N changes to review": the applicant's Suggest Change requests waiting for Caring. */
/**
 * PCS profile → marriage action: "Initiate Marriage Application" until one exists,
 * then "Open Marriage Application" with its status (link sent / expired / submitted)
 * and the count of name changes waiting for Caring. Event details live in the form.
 */
export function MarriageApplicationAction({ pcsEntryId }) {
  const [apps, setApps] = useState([])
  useEffect(() => subscribeMarriageApplicationsForEntry(pcsEntryId, setApps, () => setApps([])), [pcsEntryId])
  const latest = apps[0] || null
  const n = apps.reduce((sum, a) => sum + pendingChangeRequests(a).length, 0)
  const expired = latest?.status === 'pending' && latest.expiresAt && latest.expiresAt < new Date()
  const status = !latest ? '' : expired ? 'Link expired' : latest.status === 'pending' ? 'Link sent' : 'Submitted'
  return (
    <>
      {latest ? 'Open Marriage Application' : 'Initiate Marriage Application'}
      {status && (
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
          expired ? 'bg-red-100 text-red-700 border-red-200' : latest.status === 'pending' ? 'bg-amber-100 text-amber-800 border-amber-200' : 'bg-emerald-100 text-emerald-700 border-emerald-200'
        }`}>{status}</span>
      )}
      {n > 0 && (
        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-600 text-white">
          {n} change{n > 1 ? 's' : ''} to review
        </span>
      )}
    </>
  )
}

/**
 * PCS profile → Personal: the marriage slot. Before an application exists (or once
 * the Marriage event is Completed / the application rejected) it is the usual
 * Initiate / Open Marriage Application button (`buttonProps` from PcsTab: disabled
 * gate, onClick). Once an application has been opened and the Marriage event is
 * not Completed (`inProcess`), it becomes a "Marriage in Process" card with the
 * status / current stage and View Application · Track Progress. No internal ids.
 */
export function MarriageApplicationSlot({ pcsEntryId, inProcess, events = [], buttonProps = {}, onView, onTrack }) {
  const [apps, setApps] = useState([])
  useEffect(() => subscribeMarriageApplicationsForEntry(pcsEntryId, setApps, () => setApps([])), [pcsEntryId])
  const latest = apps[0] || null
  if (!latest || !inProcess || latest.status === 'rejected') {
    return (
      <button type="button" {...buttonProps}
        className="w-full flex items-center justify-center gap-2 min-h-[40px] rounded-xl text-sm font-bold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 transition-colors">
        <MarriageApplicationAction pcsEntryId={pcsEntryId} />
      </button>
    )
  }
  const n = apps.reduce((sum, a) => sum + pendingChangeRequests(a).length, 0)
  const expired = latest.status === 'pending' && latest.expiresAt && latest.expiresAt < new Date()
  const status = latest.withheld ? 'Withheld'
    : expired ? 'Link expired'
    : latest.status === 'pending' ? 'Link sent'
    : latest.status === 'info_requested' ? 'Info requested'
    : latest.status === 'approved' ? 'Approved' : 'Submitted'
  const stage = marriageStageSummary(resolveMarriageStages(latest, events))
  const statusCls = latest.withheld || expired ? 'bg-red-50 text-red-700 border-red-200'
    : latest.status === 'pending' || latest.status === 'info_requested' ? 'bg-amber-50 text-amber-800 border-amber-200'
    : 'bg-emerald-50 text-emerald-700 border-emerald-200'
  const btn = 'min-h-[36px] px-3 rounded-lg text-xs font-bold border transition-colors disabled:opacity-45 disabled:cursor-not-allowed'
  return (
    <div className="rounded-xl border border-rose-200 bg-gradient-to-br from-rose-50 to-amber-50 px-3 py-2.5 space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-full bg-rose-600 text-white shadow-sm">
          <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />Marriage in Process
        </span>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${statusCls}`}>{status}</span>
        {n > 0 && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-600 text-white">
            {n} change{n > 1 ? 's' : ''} to review
          </span>
        )}
      </div>
      <p className="text-[11px] font-semibold text-slate-600">{stage}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={buttonProps.disabled} title={buttonProps.title} onClick={onView}
          className={`${btn} bg-white text-rose-700 border-rose-200 hover:bg-rose-50`}>View Application</button>
        <button type="button" disabled={buttonProps.disabled} title={buttonProps.title} onClick={onTrack}
          className={`${btn} bg-rose-600 text-white border-rose-600 hover:bg-rose-700`}>Track Progress</button>
      </div>
    </div>
  )
}

export default function MarriageChangesChip({ pcsEntryId }) {
  const [apps, setApps] = useState([])
  useEffect(() => subscribeMarriageApplicationsForEntry(pcsEntryId, setApps, () => setApps([])), [pcsEntryId])
  const n = apps.reduce((sum, a) => sum + pendingChangeRequests(a).length, 0)
  if (!n) return null
  return (
    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-600 text-white">
      {n} change{n > 1 ? 's' : ''} to review
    </span>
  )
}
