import { useEffect, useState } from 'react'
import { subscribeMarriageApplicationsForEntry } from '../../services/firestore'
import { pendingChangeRequests } from '../../utils/marriageCouple'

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
