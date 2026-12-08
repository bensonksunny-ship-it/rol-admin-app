import { useEffect, useMemo, useState } from 'react'
import { subscribeApplicationsByStatus, subscribeMembershipPipelineEntries } from '../services/firestore'

// Every live (initiated or submitted, not rejected) Membership Application status.
const INITIATED_STATUSES = ['pending', 'submitted', 'info_requested', 'declaration_requested', 'revision_requested', 'approved']

/**
 * Live sources of "Membership is in process" for Marriage Stage 2: initiated /
 * submitted Membership Applications and PCS entries on the Membership Onboarding
 * Pipeline. `enabled` false = no subscriptions (returns empty lists).
 * → { membershipApps, membershipPipelineEntries } — spread into MarriagePipelineTracker
 *   or the `live` argument of applicationLevels.
 */
export default function useMembershipInProcessLive(enabled = true) {
  const [membershipApps, setMembershipApps] = useState([])
  const [membershipPipelineEntries, setEntries] = useState([])
  useEffect(() => {
    if (!enabled) return
    return subscribeApplicationsByStatus('membership', INITIATED_STATUSES, setMembershipApps, () => setMembershipApps([]))
  }, [enabled])
  useEffect(() => {
    if (!enabled) return
    return subscribeMembershipPipelineEntries(setEntries, () => setEntries([]))
  }, [enabled])
  return useMemo(() => ({ membershipApps, membershipPipelineEntries }), [membershipApps, membershipPipelineEntries])
}
