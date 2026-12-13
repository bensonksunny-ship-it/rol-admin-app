// Member-level shared document vault (person_documents/{pcsEntryId}).
//
// Personal documents a person hands in with ONE application — passport photo, ID
// proof, baptism certificate — are kept once on their profile and reused by every
// other Baptism / Membership / Marriage application of the same person, so nobody
// is asked for the same document twice. The vault holds, per document:
//   { url, physical, purged, source: { type, label }, displayName, at }
// `url` is the image (data URL, as the forms store it); `physical` = a paper copy
// was handed to the office (Membership hand-over ticks); `purged` = the office
// printed it and deleted the stored copy (Membership ID card), so it is on file on
// paper only. Screens show the person's name and the source application's label,
// never internal ids.
//
// Applications carry a copy as `sharedDocuments` (same shape, set by staff), because
// the public, signed-out forms can only read their own application doc.

export const SHARED_DOC_KEYS = ['photo', 'idProof', 'baptismCertificate']

export const SHARED_DOC_LABELS = {
  photo: 'Passport-size photo',
  idProof: 'ID proof (Aadhaar / Passport / Voter ID)',
  baptismCertificate: 'Baptism certificate',
}

const TYPE_LABELS = { baptism: 'Baptism application', membership: 'Membership application', marriage: 'Marriage application' }
export const sharedDocTypeLabel = (type) => TYPE_LABELS[type] || 'application'

const isImage = (v) => typeof v === 'string' && /^(data:image\/|https?:\/\/)/.test(v)

/** Is this document on file (image, paper copy, or printed-then-deleted)? */
export const sharedDocOnFile = (d) => !!d && (isImage(d.url) || d.physical === true || d.purged === true)

/** The applicant's display name on an application of any type. */
export function applicationDisplayName(app) {
  const a = { ...(app?.prefill || {}), ...(app?.applicant || {}) }
  const name = a.legalFullName || [a.firstName, a.middleName, a.lastName].filter(Boolean).join(' ') || a.name || a.fullName
  return String(name || '').replace(/\s+/g, ' ').trim()
}

/** Has the applicant handed in their part (anything past an unsent link)? */
const isSubmitted = (app) => !!app && app.status && app.status !== 'pending'

/**
 * The shareable documents one application holds, as vault entries (only those it
 * actually has). A pending (unsubmitted) application contributes nothing: its photo
 * may itself be a copy from the vault.
 */
export function extractApplicationDocuments(type, app) {
  if (!isSubmitted(app)) return {}
  const source = { type, label: sharedDocTypeLabel(type) }
  const at = (app.revisionResponse?.submittedAt) || (app.submittedAt instanceof Date ? app.submittedAt.toISOString() : String(app.submittedAt || ''))
  const entry = (extra) => ({ ...extra, source, at })
  const out = {}
  if (isImage(app.photoDataUrl)) out.photo = entry({ url: app.photoDataUrl })

  if (type === 'membership') {
    const docs = app.documents || {}
    const att = app.attachments || {}
    if (isImage(docs.idProof)) out.idProof = entry({ url: docs.idProof })
    else if (att.idProofDeletedFromStorage) out.idProof = entry({ purged: true, physical: true })
    else if (app.applicant?.hasSubmittedPhysicalIdProof === true) out.idProof = entry({ physical: true })
    if (isImage(docs.baptismCertificate)) out.baptismCertificate = entry({ url: docs.baptismCertificate })
    else if (app.applicant?.hasSubmittedPhysicalBaptismCertificate === true) out.baptismCertificate = entry({ physical: true })
  }

  if (type === 'marriage') {
    const docs = app.applicant?.documents || {}
    if (isImage(docs.identityCard)) out.idProof = entry({ url: docs.identityCard })
    // The applicant's own certificate is the one for their side (bride / groom).
    const role = app.prefill?.applicantRole
    const cert = role === 'bride' ? docs.baptismBride : role === 'groom' ? docs.baptismGroom : ''
    if (isImage(cert)) out.baptismCertificate = entry({ url: cert })
  }
  return out
}

/** Short fingerprint of what an application contributes — skips re-syncing unchanged ones. */
export function sharedDocsFingerprint(docs) {
  return SHARED_DOC_KEYS.map((k) => {
    const d = docs[k]
    if (!d) return '-'
    return `${d.url ? d.url.length + ':' + d.url.slice(-24) : ''}${d.physical ? 'P' : ''}${d.purged ? 'X' : ''}`
  }).join('|')
}

/**
 * Merge one application's documents into the vault: an image beats a paper-only
 * record, and among images the newer one wins. A printed-and-deleted ID proof is
 * kept as such (its image is not brought back by an older copy).
 */
export function mergeIntoVault(vault, docs) {
  const next = { ...(vault || {}) }
  let changed = false
  for (const k of SHARED_DOC_KEYS) {
    const incoming = docs[k]
    if (!incoming) continue
    const cur = next[k]
    let take = false
    if (!sharedDocOnFile(cur)) take = true
    else if (incoming.url && cur.purged && k === 'idProof') take = String(incoming.at || '') > String(cur.at || '')
    else if (incoming.url && !cur.url) take = true
    else if (incoming.url && cur.url && incoming.url !== cur.url) take = String(incoming.at || '') > String(cur.at || '')
    else if (!incoming.url && !cur.url && incoming.purged && !cur.purged) take = true
    if (take) { next[k] = incoming; changed = true }
  }
  return { vault: next, changed }
}

/** The vault entries worth copying onto an application (only what is on file). */
export function vaultToSharedDocuments(vault) {
  const out = {}
  for (const k of SHARED_DOC_KEYS) if (sharedDocOnFile(vault?.[k])) out[k] = vault[k]
  return out
}

/** "From Baptism application" — where a shared document came from. */
export const sharedDocSourceText = (d) => (d?.source?.label ? `From ${d.source.label}` : 'On file')

/** Marriage documents keyed as the form keys them, with the applicant's shared
 *  documents filled in where the form left them to the vault (documentsOnFile). */
export function marriageDocumentsWithShared(app) {
  const own = app?.applicant?.documents || {}
  const shared = app?.sharedDocuments || {}
  const role = app?.prefill?.applicantRole
  const certKey = role === 'bride' ? 'baptismBride' : role === 'groom' ? 'baptismGroom' : ''
  return {
    ...(shared.idProof?.url ? { identityCard: shared.idProof.url } : {}),
    ...(certKey && shared.baptismCertificate?.url ? { [certKey]: shared.baptismCertificate.url } : {}),
    ...own,
  }
}
