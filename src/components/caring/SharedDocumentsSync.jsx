import { useEffect, useRef } from 'react'
import { subscribeApplicationsByStatus, syncApplicationSharedDocuments } from '../../services/firestore'

// Submitted (or later) applications: their photo / ID proof / certificate are the
// person's to share. Pending links hold at most a copy from the vault.
const SYNC_STATUSES = ['submitted', 'info_requested', 'declaration_requested', 'revision_requested', 'approved']
const TYPES = ['baptism', 'membership', 'marriage']

/**
 * Headless: keeps the member-level shared document vault (person_documents) in step
 * with Baptism / Membership / Marriage applications, and links what is on file to
 * each person's other open applications (utils/sharedDocuments.js). Mounted once
 * for Caring staff and the Founder — the signed-out applicant can't write the vault,
 * so a staff session does it. Each application is synced once per change
 * (sharedDocsFingerprint), so this costs nothing once everything is in step; the
 * first run backfills existing applications.
 */
export default function SharedDocumentsSync() {
  const queue = useRef(Promise.resolve())
  const seen = useRef(new Map()) // app id → fingerprint already handled this session

  useEffect(() => {
    const unsubs = TYPES.map((type) => subscribeApplicationsByStatus(type, SYNC_STATUSES, (apps) => {
      for (const app of apps) {
        if (!app.pcsEntryId) continue
        const key = `${type}:${app.id}`
        const mark = `${app.sharedDocsFingerprint || ''}|${app.submittedAt?.getTime?.() || ''}|${app.revisionResponse?.submittedAt || ''}|${app.attachments?.idProofPurgedAt || ''}`
        if (seen.current.get(key) === mark) continue
        seen.current.set(key, mark)
        // One at a time: two applications of the same person must not race on the vault.
        queue.current = queue.current
          .then(() => syncApplicationSharedDocuments(type, app))
          .catch((e) => console.error('SharedDocumentsSync:', type, e?.code || e))
      }
    }, () => {}))
    return () => unsubs.forEach((u) => u())
  }, [])

  return null
}
