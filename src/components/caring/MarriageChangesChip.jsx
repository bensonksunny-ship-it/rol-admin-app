import { useEffect, useState } from 'react'
import { subscribeMarriageApplicationsForEntry } from '../../services/firestore'
import { pendingChangeRequests } from '../../utils/marriageCouple'

/** "N changes to review": the applicant's Suggest Change requests waiting for Caring. */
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
