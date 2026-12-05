// Marriage applications are opened only for a couple already on a Marriage event
// (Caring → Events). The bride's and groom's names come from that event + PCS and
// are locked on the application; the applicant can only "Suggest Change", which
// waits for Caring to confirm (decideMarriageChangeRequest in services/firestore.js).
import { couplePartnerOf } from '../constants/caringEvents'
import { getOfficialName } from './displayName'

// Official Name of an event participant ref: live PCS (verified legal name, else the
// profile name) when the person has a PCS entry, else the name on the event.
export function officialNameOfRef(ref, pcsById) {
  if (!ref) return ''
  const pcs = ref.pcsEntryId && pcsById?.get?.(ref.pcsEntryId)
  return pcs ? getOfficialName(pcs) : (String(ref.legalName || '').trim() || ref.name || String(ref.displayName || '').trim())
}

const genderOf = (ref, pcsById) => {
  const pcs = ref?.pcsEntryId && pcsById?.get?.(ref.pcsEntryId)
  return String(pcs?.gender || ref?.gender || '').trim().toLowerCase()
}

/**
 * The Marriage event this PCS person is on, with their row and their partner's
 * ref. Newest event first (subscribeCaringEvents sorts newest date first); an event
 * whose partner is missing is returned too (`partner: null`) so the caller can say
 * what is still needed.
 */
export function findMarriageEventFor(events, pcsEntryId) {
  if (!pcsEntryId) return null
  let incomplete = null
  for (const ev of events || []) {
    if (ev.type !== 'marriage' || ev.status === 'cancelled') continue
    for (const row of ev.participants || []) {
      let me = null
      let partner = null
      if (row.pcsEntryId === pcsEntryId) { me = row; partner = couplePartnerOf(ev, row) }
      else if (row.spouse?.pcsEntryId === pcsEntryId) { me = row.spouse; partner = row }
      if (!me) continue
      if (partner) return { event: ev, me, partner }
      incomplete = incomplete || { event: ev, me, partner: null }
    }
  }
  return incomplete
}

/**
 * Bride / Groom for an application from the event hit: by gender (this person's
 * PCS gender first, else the partner's). Unknown gender → this person is shown as
 * "Applicant" and the other as "Partner" (role ''), still locked.
 */
export function coupleForApplication(hit, { pcsById, myOfficialName = '', myGender = '' } = {}) {
  if (!hit?.partner) return null
  const meName = String(myOfficialName || '').trim() || officialNameOfRef(hit.me, pcsById)
  const partnerName = officialNameOfRef(hit.partner, pcsById)
  if (!meName || !partnerName) return null
  const mine = String(myGender || '').trim().toLowerCase() || genderOf(hit.me, pcsById)
  const theirs = genderOf(hit.partner, pcsById)
  const applicantRole = mine === 'female' ? 'bride' : mine === 'male' ? 'groom'
    : theirs === 'male' ? 'bride' : theirs === 'female' ? 'groom' : ''
  return {
    eventId: hit.event.id,
    applicantRole,
    applicantName: meName,
    partnerName,
    brideName: applicantRole === 'groom' ? partnerName : applicantRole === 'bride' ? meName : '',
    groomName: applicantRole === 'bride' ? partnerName : applicantRole === 'groom' ? meName : '',
  }
}

/** Locked-name fields on the application (prefill keys), in display order. */
export function coupleNameFields(prefill) {
  const p = prefill || {}
  if (!p.applicantRole) {
    return [
      { key: 'applicantName', label: 'Applicant (Official Name)', value: p.applicantName || '', side: 'applicant' },
      { key: 'partnerName', label: 'Partner (Official Name)', value: p.partnerName || '', side: 'partner' },
    ]
  }
  const side = (role) => (role === p.applicantRole ? 'applicant' : 'partner')
  return [
    { key: 'brideName', label: 'Bride (Official Name)', value: p.brideName || '', side: side('bride') },
    { key: 'groomName', label: 'Groom (Official Name)', value: p.groomName || '', side: side('groom') },
  ]
}

/** The couple's names are on the application (the public form opens only then). */
export const hasCoupleNames = (prefill) => coupleNameFields(prefill).every((f) => String(f.value || '').trim())

export const COUPLE_NAME_KEYS = ['brideName', 'groomName', 'applicantName', 'partnerName']

export const pendingChangeRequests = (app) => (app?.changeRequests || []).filter((r) => r.status === 'pending')
