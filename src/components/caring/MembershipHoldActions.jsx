import { withholdMembershipPipeline, cancelMembershipPipeline } from '../../services/firestore'
import ApplicationHoldPanel from './ApplicationHoldPanel'

/**
 * "Withhold Application" / "Cancel Application" for one person's membership
 * pipeline — on the Membership Onboarding Pipeline rows and the Full Application
 * Record (same panel as every other application type: ApplicationHoldPanel).
 *  - Withhold: pauses it where it is (status 'withheld'); it leaves the pipeline,
 *    Applications Progress and the ribbons, and comes back from the PCS profile.
 *  - Cancel: deletes the application and takes the pipeline off the profile.
 * `onDone(kind)` runs after a successful write ('withheld' | 'cancelled').
 */
export default function MembershipHoldActions({ entry, stageLabel = '', canHold, canCancel, by, onDone, className = '' }) {
  if (!canHold || !entry?.membershipPipeline || entry.membershipPipeline.status !== 'in_progress') return null
  return (
    <ApplicationHoldPanel
      noun="membership application" stageLabel={stageLabel} canCancel={canCancel} className={className}
      onWithhold={(reason) => withholdMembershipPipeline(entry, { by, reason, stageLabel })}
      onCancel={() => cancelMembershipPipeline(entry, { by })}
      onDone={onDone}
    />
  )
}
