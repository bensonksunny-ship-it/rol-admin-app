// Marriage applications are opened only for a couple already on a Marriage event
// (Caring → Events). The bride's and groom's names come from that event + PCS and
// are locked on the application; the applicant can only "Suggest Change", which
// waits for Caring to confirm (decideMarriageChangeRequest in services/firestore.js).
import { couplePartnerOf, isCoupleEvent, churchRoleOf } from '../constants/caringEvents'
import { MARRIAGE_PERSON_FIELDS, MARRIAGE_EVENT_KEYS, marriagePersonKey } from '../constants/marriageForm'
import { SENIOR_PASTOR_NAME } from './seniorPastor'
import { getOfficialName, getMemberDisplayName } from './displayName'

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

const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
const phoneKey = (v) => { const d = String(v ?? '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : '' }
const namesOf = (x) => [x?.name, x?.legalName, x?.displayName].map(norm).filter(Boolean)

/**
 * Whether an event person ref is this person. 'id' = same PCS id, D-Light visitor
 * id, person id, phone or email; 'name' = no id ties the ref to anyone else and a
 * name matches (rows added from D-Light before a PCS profile existed, or typed in).
 * '' = not them. `person` = { id (PCS entry), visitorId, personId, phone, email, name, legalName, displayName }.
 */
export function refMatchesPerson(ref, person) {
  if (!ref || !person) return ''
  if (person.id && ref.pcsEntryId === person.id) return 'id'
  if (ref.visitorId && ref.visitorId === person.visitorId) return 'id'
  if (ref.personId && ref.personId === person.personId) return 'id'
  const ph = phoneKey(ref.phone)
  if (ph && ph === phoneKey(person.phone)) return 'id'
  if (norm(ref.email) && norm(ref.email) === norm(person.email)) return 'id'
  // A ref tied to a different PCS profile / visitor / person is someone else, whatever the name.
  if (ref.pcsEntryId || (ref.visitorId && person.visitorId) || (ref.personId && person.personId)) return ''
  const mine = new Set(namesOf(person))
  return namesOf(ref).some((n) => mine.has(n)) ? 'name' : ''
}

/**
 * The Marriage event this person is on, with their row and their partner's ref,
 * looked up from the event side: every Marriage event's participants (and couple
 * rows' spouse) are checked against the person (see refMatchesPerson; an id match
 * wins over a name match). Newest event first (subscribeCaringEvents sorts newest
 * date first); an event whose partner is missing is returned too (`partner: null`)
 * so the caller can say what is still needed. `person` may be a bare PCS entry id.
 */
export function findMarriageEventFor(events, person) {
  const who = typeof person === 'string' ? { id: person } : person
  if (!who || !(who.id || who.visitorId || who.personId || who.name)) return null
  for (const strength of ['id', 'name']) {
    let incomplete = null
    for (const ev of events || []) {
      if (ev.type !== 'marriage' || ev.status === 'cancelled') continue
      for (const row of ev.participants || []) {
        let me = null
        let partner = null
        if (refMatchesPerson(row, who) === strength) { me = row; partner = couplePartnerOf(ev, row) }
        else if (row.spouse && refMatchesPerson(row.spouse, who) === strength) { me = row.spouse; partner = row }
        if (!me) continue
        if (partner) return { event: ev, me, partner }
        incomplete = incomplete || { event: ev, me, partner: null }
      }
    }
    if (incomplete) return incomplete
  }
  return null
}

/**
 * Backfill for Marriage / Engagement events: a person ref with no PCS link (added
 * as a D-Light visitor before their PCS profile existed, or typed in) gets
 * pcsEntryId (+ visitorId / personId / membership no.) of the PCS profile it is —
 * matched by visitor id or person id, else by a name only ONE active PCS profile
 * has (never a profile already on the event). Returns the new participants, or
 * null when nothing changed.
 */
export function linkEventParticipants(participants, pcsEntries, type) {
  if (!Array.isArray(participants) || !isCoupleEvent(type) || !pcsEntries?.length) return null
  const active = pcsEntries.filter((e) => e && e.status !== 'inactive')
  const onEvent = new Set(participants.flatMap((p) => [p?.pcsEntryId, p?.spouse?.pcsEntryId]).filter(Boolean))
  const byVid = new Map(); const byPid = new Map(); const byName = new Map()
  for (const e of active) {
    if (e.visitorId) byVid.set(e.visitorId, e)
    if (e.personId) byPid.set(e.personId, e)
    for (const n of new Set(namesOf(e))) byName.set(n, [...(byName.get(n) || []), e])
  }
  let changed = false
  const link = (ref) => {
    if (!ref || typeof ref !== 'object' || ref.pcsEntryId) return ref
    let hit = (ref.visitorId && byVid.get(ref.visitorId)) || (ref.personId && byPid.get(ref.personId)) || null
    if (!hit && !ref.visitorId && !ref.personId) {
      const cands = new Set()
      namesOf(ref).forEach((n) => (byName.get(n) || []).forEach((e) => cands.add(e)))
      if (cands.size === 1) hit = [...cands][0]
    }
    if (!hit || onEvent.has(hit.id)) return ref
    onEvent.add(hit.id)
    changed = true
    return {
      ...ref, pcsEntryId: hit.id, visitorId: ref.visitorId || hit.visitorId || '', personId: ref.personId || hit.personId || '',
      membershipNumber: ref.membershipNumber || hit.membershipNumber || '',
    }
  }
  const out = participants.map((p) => {
    let row = link(p)
    if (row?.spouse) { const s = link(row.spouse); if (s !== row.spouse) row = { ...row, spouse: s } }
    return row
  })
  return changed ? out : null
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
  // Partner on PCS (an active profile) → their details are locked on the form.
  const partnerPcs = hit.partner.pcsEntryId ? pcsById?.get?.(hit.partner.pcsEntryId) : null
  const partnerInPcs = !!partnerPcs && partnerPcs.status !== 'inactive'
  return {
    eventId: hit.event.id,
    partnerInPcs,
    partnerPcs: partnerInPcs ? partnerPcs : null,
    applicantRole,
    applicantName: meName,
    partnerName,
    // Display Names for everyday lists (queues, ribbons); forms use the Official Names.
    applicantDisplayName: getMemberDisplayName((hit.me.pcsEntryId && pcsById?.get?.(hit.me.pcsEntryId)) || hit.me) || meName,
    partnerDisplayName: getMemberDisplayName(partnerPcs || hit.partner) || partnerName,
    brideName: applicantRole === 'groom' ? partnerName : applicantRole === 'bride' ? meName : '',
    groomName: applicantRole === 'bride' ? partnerName : applicantRole === 'groom' ? meName : '',
  }
}

// Home church + pastor for anyone on our PCS.
export const MARRIAGE_HOME_CHURCH = 'River Of Life Christian Church, Bangalore'
export const MARRIAGE_HOME_PASTOR = `Pastor ${SENIOR_PASTOR_NAME}`

/**
 * One person's form details (base keys of MARRIAGE_PERSON_FIELDS) from PCS: the PCS
 * entry / expanded form `pcs`, the member profile and the D-Light visitor record.
 * Blank where PCS has nothing — the applicant is asked for it.
 */
export function personPrefillFromPcs(pcs, profile, visitor) {
  const p = profile || {}
  const s = (v) => String(v ?? '').trim()
  return {
    dob: s(p.dob || pcs?.dob || visitor?.dob),
    phone: s(p.phone || pcs?.phone || visitor?.phone),
    occupation: s(p.occupation || pcs?.occupation),
    education: s(p.education || pcs?.education),
    currentAddress: s(p.currentPlace || pcs?.currentPlace || visitor?.currentPlace),
    fatherName: s(p.fatherName || pcs?.fatherName),
    motherName: s(p.motherName || pcs?.motherName),
    // PCS keeps one permanent-address line; it goes in "House No. / Street".
    permHouse: s(p.permanentAddress || pcs?.permanentAddress),
    baptismDate: s(p.baptismDate || pcs?.baptismDate),
    church: pcs ? MARRIAGE_HOME_CHURCH : '',
    pastor: pcs ? MARRIAGE_HOME_PASTOR : '',
  }
}

// Partner keys stamped from PCS when the partner is on PCS (age is worked out from DOB).
export const PARTNER_PCS_KEYS = MARRIAGE_PERSON_FIELDS.filter((f) => !f.age).map((f) => marriagePersonKey('partner', f.base))

/** The partner's form details from their PCS entry + member profile (+ visitor record). */
export function partnerPrefillFromPcs(pcs, profile, visitor) {
  const base = personPrefillFromPcs(pcs, profile, visitor)
  return Object.fromEntries(PARTNER_PCS_KEYS.map((k) => {
    const f = MARRIAGE_PERSON_FIELDS.find((x) => marriagePersonKey('partner', x.base) === k)
    return [k, base[f.base] || '']
  }))
}

const isoDay = (v) => {
  if (!v) return ''
  const d = typeof v?.toDate === 'function' ? v.toDate() : v instanceof Date ? v : null
  if (!d) return String(v).slice(0, 10)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Wedding details from the linked Marriage event, stamped on the link (the public form
 * cannot read events): date, place, presiding church (ours when we preside), officiant.
 */
export function marriageEventPrefill(ev) {
  if (!ev) return Object.fromEntries(MARRIAGE_EVENT_KEYS.map((k) => [k, '']))
  return {
    marriageDate: isoDay(ev.date),
    marriagePlace: String(ev.venue || '').trim(),
    presidingChurch: churchRoleOf(ev) === 'presiding' ? MARRIAGE_HOME_CHURCH : '',
    solemnizationPastor: String(ev.officiant || '').trim(),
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
