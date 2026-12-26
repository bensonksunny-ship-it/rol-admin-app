import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { saveMembershipIdCheck, subscribePersonDocuments, updateApplication } from '../services/firestore'
import { idCheckRecord, idNumberMissing, marriageIdCheck, marriageIdPatch } from '../utils/idVerification'
import { applicantFullName } from '../utils/baptismFormPrint'
import { membershipFullName } from '../constants/membershipForm'
import { marriageSides } from '../constants/marriageForm'
import { getOfficialName } from '../utils/displayName'
import IdNumberDialog from '../components/caring/IdNumberDialog'

const GATED = ['baptism', 'membership', 'marriage']

/** Who needs an ID number: [{ side, label, name, check }] (both partners on a marriage). */
function idPeople(type, app, entry) {
  if (type === 'marriage') {
    const rec = app?.pipeline?.stages?.verification
    return marriageSides(app).map((s) => ({ side: s.side, label: s.label, name: s.name, check: marriageIdCheck(rec, s.side) }))
  }
  const name = (type === 'baptism' ? applicantFullName(app) : app ? membershipFullName(app) : '') || (entry ? getOfficialName(entry) : '')
  return [{ side: 'applicant', label: '', name, check: app?.idVerification || {} }]
}

/** The application with these checks on it, as it will read back once saved. */
function withChecks(type, app, checks) {
  if (type !== 'marriage') return { ...app, idVerification: checks.applicant }
  const stages = app.pipeline?.stages || {}
  const patch = Object.assign({}, ...Object.entries(checks).map(([side, c]) => marriageIdPatch(side, c)))
  return { ...app, pipeline: { ...app.pipeline, stages: { ...stages, verification: { ...stages.verification, ...patch } } } }
}

/**
 * Dec 2026, user's rule: staff can't download or print a Baptism, Membership or Marriage
 * application until the government ID type and number are recorded (both partners for a
 * marriage). guard(fn) runs fn(app) when they are; otherwise it opens a window to add
 * them, then goes on. Render `gate`, and show the returned `app` (it carries a number
 * just added). Dedication has no ID check and passes straight through.
 * entry: the PCS entry, needed for a paper membership form (no application record).
 */
export default function useIdNumberGate(type, liveApp, { entry = null } = {}) {
  const { userProfile } = useAuth()
  const [saved, setSaved] = useState(null) // { for: liveApp, app }
  const [paperCheck, setPaperCheck] = useState(null)
  const [pending, setPending] = useState(null) // { fn }
  const paperId = type === 'membership' && !liveApp?.id ? entry?.id || '' : ''
  useEffect(() => {
    if (!paperId) return undefined
    return subscribePersonDocuments(paperId, (d) => setPaperCheck(d?.idVerification || null), () => {})
  }, [paperId])

  const base = paperId && paperCheck ? { ...liveApp, idVerification: paperCheck } : liveApp
  const app = saved && saved.for === liveApp ? saved.app : base
  const people = GATED.includes(type) && (app || paperId) ? idPeople(type, app, entry) : []
  const blocked = people.some((p) => idNumberMissing(p.check))

  const guard = (fn) => { if (blocked) setPending({ fn }); else return fn(app) }

  const save = async (edits) => {
    const by = userProfile?.displayName || userProfile?.email || ''
    const checks = Object.fromEntries(people.map((p) => [p.side, { ...p.check, ...edits[p.side] }]))
    if (type === 'marriage') {
      // Only the ID keys: the Verification stage itself is not completed by this.
      const patch = Object.assign({}, ...Object.entries(checks).map(([side, c]) => {
        const { idType, idNumber, nameMatch, checkedName } = idCheckRecord(c)
        return marriageIdPatch(side, { idType, idNumber, nameMatch, checkedName })
      }))
      await updateApplication('marriage', app.id, Object.fromEntries(Object.entries(patch).map(([k, v]) => [`pipeline.stages.verification.${k}`, v])))
    } else {
      checks.applicant = idCheckRecord(checks.applicant, by)
      if (type === 'baptism') await updateApplication('baptism', app.id, { idVerification: checks.applicant })
      else await saveMembershipIdCheck({ applicationId: liveApp?.id || '', pcsEntryId: entry?.id || '', check: checks.applicant })
    }
    const next = withChecks(type, app || {}, checks)
    const { fn } = pending
    setSaved({ for: liveApp, app: next }); setPending(null)
    await new Promise((r) => setTimeout(r, 300)) // on-screen documents redraw with the number first
    await fn(next)
  }

  return { app, guard, blocked, gate: pending ? <IdNumberDialog people={people} onSave={save} onClose={() => setPending(null)} /> : null }
}
