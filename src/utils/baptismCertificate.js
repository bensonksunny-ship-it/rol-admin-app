// Certificate of Baptism — fills the official template
// (public/assets/templates/Certificate_1 (1).pdf, 1000 × 1415 pt) with pdf-lib.
// The template keeps its own artwork (guilloche frame, cross-over-globe, printed
// labels, "Rev. Benson K Sunny / Sr. Pastor ROLCC"); only the blanks are written.
// Coordinates are PDF points from the bottom-left, measured off the template's
// blank lines — adjust FIELDS if the template file is ever replaced.
// Added on top of the artwork (Dec 2026, to match the official certificate): the
// church registration number under the header, "CERTIFICATE NO:" in place of the
// template's "REG. NO:" label, an optional Sr. Pastor signature, DD/MM/YYYY issue date.
// Names are Official Names; internal PCS / database ids are never printed.
// pdf-lib is loaded on demand (it's large) — see buildBaptismCertificatesPdf.

const TEMPLATE_URL = encodeURI('/assets/templates/Certificate_1 (1).pdf')
// Optional transparent PNG of Rev. Benson K Sunny's signature — drawn above his name
// when the file exists (or pass `signature` on a certificate: a data URL / URL).
const SIGNATURE_URL = '/assets/templates/sr_pastor_signature.png'

/** The church's registration number, printed under the header. */
export const CHURCH_REG_NO = 'REG. NO.: BK IV BNG - BMH 790/2018-2019'
const HEADER_REG = { cx: 500, y: 1096, size: 12, tracking: 1 }
// The template's "REG. NO:" label under the centre line → "CERTIFICATE NO:".
const CERT_LABEL_BOX = { x: 440, y: 246, width: 110, height: 24 }
const CERT_LABEL = { cx: 494.5, y: 254, size: 12.5, text: 'CERTIFICATE NO:' }
// Signature area above "Rev. Benson K Sunny".
const SIGNATURE_BOX = { cx: 229, y: 298, maxWidth: 170, maxHeight: 52 }

// Each blank: centre x, baseline y, the line's usable width, preferred size.
const FIELDS = {
  name:       { cx: 500,   y: 735,   width: 640, size: 34, font: 'name' },
  parents:    { cx: 414.5, y: 672,   width: 262, size: 15, font: 'body' },
  birthplace: { cx: 686,   y: 672,   width: 118, size: 15, font: 'body' },
  date:       { cx: 275.5, y: 635.5, width: 126, size: 15, font: 'body' },
  officiant:  { cx: 495,   y: 597,   width: 430, size: 16, font: 'body' },
  regNo:      { cx: 494.5, y: 287,   width: 225, size: 15, font: 'bold' },
  issue:      { cx: 769.5, y: 277,   width: 150, size: 15, font: 'bold' },
}
// White patch over the template's grey "DD / MM / YYYY" placeholder.
const ISSUE_PLACEHOLDER_BOX = { x: 690, y: 268, width: 162, height: 27 }
// The template's printed "Son/Daughter of" label (left of the parents' line). With a
// known gender it is whited out and replaced by "Son of" / "Daughter of", right-
// aligned to end where the original did so it still leads into the blank line.
const RELATION_LABEL_BOX = { x: 120, y: 659, width: 158, height: 24 }
const RELATION_LABEL_END_X = 276
const RELATION_LABEL_Y = 666
const RELATION_LABEL_SIZE = 17.5
// The template's printed "born in" (x 556.5–618, before the short blank). With a date
// of birth it is whited out and redrawn as "born on", in the same style, and the
// blank gets the DD/MM/YYYY date; without one the blank keeps the Native Place.
const BORN_LABEL_BOX = { x: 554, y: 659, width: 66, height: 24 }
const BORN_LABEL_X = 556.5

/** "Son of" / "Daughter of" from gender; '' keeps the template's own "Son/Daughter of". */
export function relationLabel(gender) {
  const g = String(gender || '').trim().toLowerCase()
  return g === 'male' ? 'Son of' : g === 'female' ? 'Daughter of' : ''
}

/** "Thomas Mathew & Mary Thomas" — father first, then mother; either may be blank. */
export function parentsLine(fatherName, motherName) {
  return [fatherName, motherName].map((s) => String(s || '').trim()).filter(Boolean).join(' & ')
}

/** The parents' line printed on a certificate: father & mother, else `parents`. */
export const certificateParents = (c) => parentsLine(c?.fatherName, c?.motherName) || String(c?.parents || '').trim()

const ddmmyyyy = (v) => {
  if (v && typeof v.toDate === 'function') v = v.toDate() // Firestore Timestamp
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  const dmy = !m && String(v || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    : dmy ? new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]))
    : (v instanceof Date ? v : null)
  if (!d || isNaN(d.getTime())) return ''
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}
/** Any stored date (yyyy-MM-dd, DD/MM/YYYY, Date, Timestamp) → yyyy-MM-dd, or ''. */
export function certificateIsoDate(v) {
  const s = ddmmyyyy(v)
  return s ? `${s.slice(6)}-${s.slice(3, 5)}-${s.slice(0, 2)}` : ''
}
/** The number printed after "CERTIFICATE NO:" — only one entered by Caring
 *  (baptismCertificateNo / the application's certificateNo). The batch code and ROL
 *  serial ("BAP-2026-B10 / #44", `regNo`) are NOT a certificate number (user's call,
 *  Dec 2026) and are never printed there. */
export function certificateNumber(c) {
  return String(c?.certificateNo || '').trim()
}

// The keys each certificate field may be saved under (application form, PCS, profile).
const CERT_FIELD_KEYS = {
  fatherName: ['fatherName', 'father', 'fathersName'],
  motherName: ['motherName', 'mother', 'mothersName'],
  dob: ['dob', 'dateOfBirth', 'birthDate'],
  certificateNo: ['certificateNo', 'baptismCertificateNo'],
}
// An added application question that asks for the same thing (applicant.customAnswers).
const CERT_FIELD_QUESTION = {
  fatherName: /father/i,
  motherName: /mother/i,
  dob: /date of birth|birth ?date|\bd\.?o\.?b\b/i,
  certificateNo: /certificate\s*(no|number|#)/i,
}

/**
 * The ONE resolver for a Certificate of Baptism's four details: { fatherName,
 * motherName, dob (yyyy-MM-dd), certificateNo }, '' where nothing is saved. Each field
 * is taken from the first source that has it:
 *   the Baptism application (the applicant's answers, its added questions, its PCS
 *   pre-fill, its certificateNo) → member profile → PCS entry → `cert` (the values a
 *   certificate was already built with).
 * Used by the candidate's status line, "Complete the certificate" and the PDF, so
 * saved data never shows as missing in one place and present in another.
 */
export function resolveCertificateFields({ application = null, profile = null, pcs = null, cert = null } = {}) {
  const app = application || {}
  const fromRecord = (rec, field) => {
    if (!rec) return ''
    for (const k of CERT_FIELD_KEYS[field]) {
      const v = rec[k]
      if (v !== null && v !== undefined && (typeof v.toDate === 'function' || String(v).trim())) return v
    }
    return ''
  }
  const fromAnswers = (field) => {
    const hit = (app.applicant?.customAnswers || []).find((a) => CERT_FIELD_QUESTION[field].test(String(a?.question || a?.label || ''))
      && String(a?.answer ?? '').trim() && typeof a.answer !== 'boolean')
    return hit ? hit.answer : ''
  }
  const candidates = (field) => [
    fromRecord(app.applicant, field), fromAnswers(field), fromRecord(app.prefill, field),
    field === 'certificateNo' ? app.certificateNo : '',
    fromRecord(profile, field), fromRecord(pcs, field), fromRecord(cert, field),
  ]
  const text = (field) => String(candidates(field).find((v) => String(v ?? '').trim()) ?? '').trim()
  return {
    fatherName: text('fatherName'),
    motherName: text('motherName'),
    // The first date that reads as a full date (a half-typed one doesn't hide a good one).
    dob: candidates('dob').map(certificateIsoDate).find(Boolean) || '',
    certificateNo: text('certificateNo'),
  }
}

/** What a certificate still lacks before it can be printed: { parents, dob, certificateNo, any }. */
export function certificateMissing(c) {
  const m = { parents: !certificateParents(c), dob: !certificateIsoDate(c?.dob), certificateNo: !certificateNumber(c) }
  return { ...m, any: m.parents || m.dob || m.certificateNo }
}

const longDate = (v) => {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return String(v || '')
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`
}

let templateBytes = null
async function loadTemplate() {
  if (!templateBytes) {
    const res = await fetch(TEMPLATE_URL)
    if (!res.ok) throw new Error('Certificate template not found')
    templateBytes = await res.arrayBuffer()
  }
  return templateBytes
}

let signatureBytes // undefined = not tried; null = no signature file
async function loadBytes(src) {
  if (src instanceof ArrayBuffer || src instanceof Uint8Array) return src
  const res = await fetch(src)
  if (!res.ok) return null
  // The SPA rewrite answers a missing file with index.html — accept images only.
  if (!/^image\//.test(res.headers.get('content-type') || 'image/')) return null
  return res.arrayBuffer()
}
async function loadDefaultSignature() {
  if (signatureBytes === undefined) signatureBytes = await loadBytes(SIGNATURE_URL).catch(() => null)
  return signatureBytes
}

/**
 * One certificate's data. Blank values leave the printed line empty for handwriting.
 * `gender` ('Male' | 'Female') picks "Son of" / "Daughter of". `fatherName` / `motherName`
 * make the parents' line ("Father & Mother"); `parents` is the fallback when both are blank.
 * `dob` (yyyy-MM-dd) fills "born on DD/MM/YYYY"; without it the line reads "born in <birthplace>".
 * @typedef {{ name: string, gender?: string, fatherName?: string, motherName?: string, parents?: string,
 *   dob?: string, birthplace?: string, baptismDate?: string,
 *   officiant?: string, regNo?: string, issueDate?: string|Date }} BaptismCertificate
 */

// ── In-house guard ──────────────────────────────────────────────────────────
// Certificates are issued only for baptisms performed by River of Life Christian
// Church. The generator itself refuses anything else (the client-side equivalent
// of a 403), so no screen can bypass the check.
export const EXTERNAL_BAPTISM_ERROR = 'Forbidden: Certificates can only be issued for ROLCC in-house baptisms'

/** "River Of Life Christian Church" (any case/spacing/punctuation), "ROLCC",
 *  "River of Life Church", "… Bangalore / Bengaluru". */
export function isRolccChurch(name) {
  const n = String(name || '').trim().toLowerCase().replace(/[.,()]/g, ' ').replace(/\s+/g, ' ').trim()
  return !!n && /^(rolcc|river of life( christian)?( church)?)( (bangalore|bengaluru))?$/.test(n)
}

export const IN_HOUSE_BAPTISM_LABEL = 'Baptised at River of Life Christian Church — certificate not required'

/**
 * Membership Stage 4, item 3: was this applicant baptised at our church? Then no
 * baptism certificate / self-declaration is needed. True when the PCS profile records
 * the baptism as ours (a completed Caring Events baptism — baptismEventId / batch —
 * or Baptised with church ROLCC), or the membership application names ROLCC as the
 * baptising church. `profile` = member profile (+ baptismEventId); `application` = the
 * membership application (applicant answers, else the PCS pre-fill).
 */
export function inHouseBaptism({ profile = null, application = null } = {}) {
  if (profile && baptismCertificateEligibility({
    baptised: profile.baptised, baptismChurch: profile.baptismChurch || (isRolccChurch(profile.baptismPlace) ? profile.baptismPlace : ''),
    baptismBatch: profile.baptismBatch, baptismEventId: profile.baptismEventId,
  }).ok) return true
  const church = application?.applicant?.baptismChurch || application?.prefill?.baptismChurch || ''
  return isRolccChurch(church)
}

/**
 * Was this baptism done by ROLCC? Baptised must be recorded, and either the church
 * is ROLCC or it came from a Caring Events baptism (batch / event id written there).
 * Returns { ok, reason: 'not_baptised' | 'external' | 'church_unknown', church }.
 */
export function baptismCertificateEligibility({ baptised, baptismChurch, baptismBatch, baptismEventId, isBaptisedInHouse } = {}) {
  const isBaptised = baptised === true || String(baptised || '').toLowerCase() === 'yes'
  if (!isBaptised) return { ok: false, reason: 'not_baptised', church: '' }
  if (isBaptisedInHouse === true || baptismEventId || baptismBatch || isRolccChurch(baptismChurch)) return { ok: true, reason: '', church: baptismChurch || '' }
  return { ok: false, reason: String(baptismChurch || '').trim() ? 'external' : 'church_unknown', church: String(baptismChurch || '').trim() }
}

/** Build a PDF with one filled certificate page per entry. Returns Uint8Array.
 *  Every entry must carry `inHouse: true` (see baptismCertificateEligibility). */
export async function buildBaptismCertificatesPdf(certs) {
  if (!certs.length || certs.some((c) => c.inHouse !== true)) throw new Error(EXTERNAL_BAPTISM_ERROR)
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib')
  const NAVY = rgb(0.055, 0.125, 0.27)
  const INK = rgb(0.12, 0.16, 0.24)
  const LABEL = rgb(0.37, 0.41, 0.48) // the template's grey label colour
  const template = await PDFDocument.load(await loadTemplate())
  const out = await PDFDocument.create()
  const fonts = {
    name: await out.embedFont(StandardFonts.TimesRomanBoldItalic),
    body: await out.embedFont(StandardFonts.TimesRoman),
    bold: await out.embedFont(StandardFonts.HelveticaBold),
    label: await out.embedFont(StandardFonts.Helvetica),
  }
  // Signature images, embedded once per source.
  const sigCache = new Map()
  const embedSignature = async (src) => {
    if (!src) return null
    if (sigCache.has(src)) return sigCache.get(src)
    let img = null
    try {
      const bytes = typeof src === 'string' ? await loadBytes(src) : src
      if (bytes) {
        const head = new Uint8Array(bytes instanceof ArrayBuffer ? bytes : bytes.buffer, 0, 4)
        img = head[0] === 0x89 && head[1] === 0x50 ? await out.embedPng(bytes) : await out.embedJpg(bytes)
      }
    } catch (e) { console.warn('Baptism certificate signature', e) }
    sigCache.set(src, img)
    return img
  }
  const defaultSig = await loadDefaultSignature()

  for (const c of certs) {
    const [page] = await out.copyPages(template, [0])
    out.addPage(page)
    const write = (key, text, color = INK) => {
      const value = String(text || '').trim()
      if (!value) return
      const f = FIELDS[key]
      const font = fonts[f.font]
      let size = f.size
      while (size > 8 && font.widthOfTextAtSize(value, size) > f.width) size -= 0.5
      const w = font.widthOfTextAtSize(value, size)
      page.drawText(value, { x: f.cx - w / 2, y: f.y, size, font, color })
    }
    write('name', c.name, NAVY)
    const relation = relationLabel(c.gender)
    if (relation) {
      page.drawRectangle({ ...RELATION_LABEL_BOX, color: rgb(1, 1, 1) })
      const lw = fonts.label.widthOfTextAtSize(relation, RELATION_LABEL_SIZE)
      page.drawText(relation, { x: RELATION_LABEL_END_X - lw, y: RELATION_LABEL_Y, size: RELATION_LABEL_SIZE, font: fonts.label, color: LABEL })
    }
    write('parents', certificateParents(c))
    const born = ddmmyyyy(c.dob)
    if (born) {
      page.drawRectangle({ ...BORN_LABEL_BOX, color: rgb(1, 1, 1) })
      page.drawText('born on', { x: BORN_LABEL_X, y: RELATION_LABEL_Y, size: RELATION_LABEL_SIZE, font: fonts.label, color: LABEL })
      write('birthplace', born)
    } else write('birthplace', c.birthplace)
    write('date', longDate(c.baptismDate))
    write('officiant', c.officiant)
    // Church registration number under the header, letter-spaced like the header.
    {
      const { cx, y, size, tracking } = HEADER_REG
      const chars = [...CHURCH_REG_NO]
      const total = chars.reduce((w, ch) => w + fonts.bold.widthOfTextAtSize(ch, size), 0) + tracking * (chars.length - 1)
      let x = cx - total / 2
      for (const ch of chars) {
        page.drawText(ch, { x, y, size, font: fonts.bold, color: NAVY })
        x += fonts.bold.widthOfTextAtSize(ch, size) + tracking
      }
    }
    // "CERTIFICATE NO:" under the centre line, in the template's label style.
    page.drawRectangle({ ...CERT_LABEL_BOX, color: rgb(1, 1, 1) })
    {
      const w = fonts.label.widthOfTextAtSize(CERT_LABEL.text, CERT_LABEL.size)
      page.drawText(CERT_LABEL.text, { x: CERT_LABEL.cx - w / 2, y: CERT_LABEL.y, size: CERT_LABEL.size, font: fonts.label, color: LABEL })
    }
    write('regNo', certificateNumber(c), NAVY)
    // Sr. Pastor's signature above his printed name (when one is available).
    const sig = await embedSignature(c.signature || null) || (defaultSig ? await embedSignature(defaultSig) : null)
    if (sig) {
      const s = Math.min(SIGNATURE_BOX.maxWidth / sig.width, SIGNATURE_BOX.maxHeight / sig.height)
      page.drawImage(sig, { x: SIGNATURE_BOX.cx - (sig.width * s) / 2, y: SIGNATURE_BOX.y, width: sig.width * s, height: sig.height * s })
    }
    page.drawRectangle({ ...ISSUE_PLACEHOLDER_BOX, color: rgb(1, 1, 1) })
    write('issue', ddmmyyyy(c.issueDate || new Date()) || ddmmyyyy(new Date()), NAVY)
  }
  out.setTitle(certs.length === 1 ? `Certificate of Baptism — ${certs[0].name}` : 'Certificates of Baptism')
  out.setAuthor('River of Life Christian Church')
  return out.save()
}

const safeName = (s) => String(s || 'Member').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Member'

/** Download as "<Name>_Baptism_Certificate.pdf" (or the given filename for a batch). */
export async function downloadBaptismCertificates(certs, filename) {
  const bytes = await buildBaptismCertificatesPdf(certs)
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename || `${safeName(certs[0]?.name)}_Baptism_Certificate.pdf`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

/** Open the filled PDF in a hidden frame and send it to the printer. */
export async function printBaptismCertificates(certs) {
  const bytes = await buildBaptismCertificatesPdf(certs)
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  frame.src = url
  frame.onload = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print() } catch { window.open(url, '_blank') }
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url) }, 60000)
  }
  document.body.appendChild(frame)
}

/** Preview: the filled PDF as an object URL (revoke it when the preview closes). */
export async function baptismCertificatesUrl(certs) {
  const bytes = await buildBaptismCertificatesPdf(certs)
  return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
}

// Phones / tablets can't print a PDF from a hidden frame — they get the file instead.
const isTouchDevice = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches

/**
 * One click "Print / Download PDF": the print dialog on a computer (its "Save as PDF"
 * gives the file; a PDF prints without browser headers or app chrome, A4 portrait),
 * a direct PDF download on a phone or tablet.
 */
export async function printOrDownloadBaptismCertificates(certs, filename) {
  if (isTouchDevice()) return downloadBaptismCertificates(certs, filename)
  return printBaptismCertificates(certs)
}

/** "BAP-2026-B3 / #05" from a batch code + serial number. */
export function baptismRegNo(batch, serial) {
  const s = serial ? `#${String(serial).padStart(2, '0')}` : ''
  return [batch, s].filter(Boolean).join(' / ')
}
