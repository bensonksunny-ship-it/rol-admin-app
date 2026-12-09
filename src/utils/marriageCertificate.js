// Certificate Of Marriage — A4 portrait PDF drawn with pdf-lib (vector, prints sharp),
// laid out like the church's official River of Life Christian Church certificate:
// warm parchment with a faint guilloché watermark, a black ornamental filigree
// border with corner flourishes and top / bottom centre motifs, the ROLCC
// cross-and-globe emblem, the trust registration line, the Indian Christian
// Marriage Act reference, centred fill-in lines, a three-column signature row
// (Witness 1 · Senior Pastor with optional seal · Witness 2) and the church footer.
// Names are Official Names from the marriage application / PCS — never ids.
// pdf-lib is imported on demand.
import { marriageSides, marriageFieldValue } from '../constants/marriageForm'
import { CARING_EVENT_DEFAULT_VENUE, couplePartnerOf, isCoupleEvent } from '../constants/caringEvents'

// The church's black-on-white cross-and-globe logo; drawn with a Multiply blend so
// its white background vanishes into the parchment.
import emblemUrl from '../assets/rolcc_logo BW.JPG'
const SIGN_URL = '/assets/certificate/sign.png'
const SEAL_URL = '/assets/certificate/seal.png'

export const MARRIAGE_CERT_REG_LINE = 'PUBLIC RELIGIOUS TRUST, REG. NO.: BK IV BNG - BMH 790/2018-2019'
export const MARRIAGE_CERT_TITLE = 'Certificate Of Marriage'
export const MARRIAGE_CERT_ACT = 'Under Schedule IV, Section 32, 54 and 64 of Indian Christian Marriage Act 1872'
export const MARRIAGE_CERT_CHURCH = 'RIVER OF LIFE CHRISTIAN CHURCH'
export const MARRIAGE_CERT_ADDRESS = '#49, 3rd Floor, AMR Plaza, 18th Main, 3rd Sector, HSR Layout, Bangalore 560102'
export const MARRIAGE_CERT_DEFAULT_MINISTER = 'Rev. BENSON K SUNNY'

const PARCHMENT = '#F4EFE2'

const fetched = {}
async function loadBytes(url) {
  if (!(url in fetched)) {
    try {
      const res = await fetch(url)
      fetched[url] = res.ok ? await res.arrayBuffer() : null
    } catch { fetched[url] = null }
  }
  return fetched[url]
}

// ── Data ───────────────────────────────────────────────────────────────────

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
const upper = (v) => clean(v).toUpperCase()

/** "2026-04-30" → "30th APRIL 2026". */
export function marriageCertDate(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return ''
  const d = Number(m[3])
  const suffix = d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th'
  const month = new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString('en-IN', { month: 'long' }).toUpperCase()
  return `${d}${suffix} ${month} ${m[1]}`
}

/** "Rev. Benson K Sunny" → "Rev. BENSON K SUNNY"; empty → the Senior Pastor. */
function ministerLine(name) {
  const n = clean(name)
  if (!n || /^founder$/i.test(n)) return MARRIAGE_CERT_DEFAULT_MINISTER // legacy records store "Founder"
  const m = n.match(/^((?:rev(?:erend)?|pastor|pr|bishop|fr)\.?)\s+(.*)$/i)
  if (!m) return n.toUpperCase()
  const title = m[1].toLowerCase().startsWith('rev') ? 'Rev.' : m[1][0].toUpperCase() + m[1].slice(1).toLowerCase()
  return `${title} ${m[2].toUpperCase()}`
}

function venueLine(venue) {
  const v = clean(venue)
  if (!v || v.toLowerCase() === CARING_EVENT_DEFAULT_VENUE.toLowerCase()) return MARRIAGE_CERT_CHURCH
  return v.toUpperCase()
}

/**
 * One certificate from a marriage application (+ its Marriage event).
 * → { groomName, groomFather, brideName, brideFather, venue, date, minister }
 */
export function marriageCertificateData(app, ev) {
  let sides = marriageSides(app)
  // Applicant / Partner without a bride / groom role: place them by gender.
  if (!sides.some((s) => s.role)) {
    const g = String(marriageFieldValue(app, 'gender') || '').toLowerCase()
    const [me, other] = sides
    if (g === 'female') sides = [{ ...me, role: 'bride' }, { ...other, role: 'groom' }]
    else sides = [{ ...other, role: 'bride' }, { ...me, role: 'groom' }]
  }
  const father = (s) => marriageFieldValue(app, s.side === 'applicant' ? 'fatherName' : 'partnerFatherName')
  const bride = sides.find((s) => s.role === 'bride'), groom = sides.find((s) => s.role === 'groom')
  return {
    groomName: upper(groom?.name), groomFather: upper(father(groom)),
    brideName: upper(bride?.name), brideFather: upper(father(bride)),
    venue: venueLine(ev?.venue),
    date: marriageCertDate(ev?.date || marriageFieldValue(app, 'marriageDate')),
    minister: ministerLine(ev?.officiant),
  }
}

/**
 * Certificates for a Marriage event: one per couple. `appsById` = marriage
 * applications by id (for fathers' names and bride / groom); rows without an
 * application are placed by gender, fathers' names left blank to fill by hand.
 */
export function marriageCertificatesForEvent(ev, participants = ev?.participants || [], appsById = {}) {
  if (!isCoupleEvent(ev?.type)) return []
  const seen = new Set()
  const out = []
  for (const p of participants) {
    if (seen.has(p.key)) continue
    seen.add(p.key)
    const partner = couplePartnerOf(ev, p)
    if (partner?.key) seen.add(partner.key)
    const app = appsById[p.applicationId] || (partner && appsById[partner.applicationId]) || null
    if (app) { out.push(marriageCertificateData(app, ev)); continue }
    const nameOf = (x) => upper(clean(x?.legalName) || x?.name || x?.displayName)
    const is = (x, g) => String(x?.gender || '').toLowerCase() === g
    // Gender places them; unknown → this row is the groom.
    const pIsBride = is(p, 'female') || (!is(partner, 'female') && !is(p, 'male') && is(partner, 'male'))
    const [bride, groom] = pIsBride ? [p, partner] : [partner, p]
    out.push({
      groomName: nameOf(groom), groomFather: '', brideName: nameOf(bride), brideFather: '',
      venue: venueLine(ev.venue), date: marriageCertDate(ev.date), minister: ministerLine(ev.officiant),
    })
  }
  return out
}

// ── Drawing ────────────────────────────────────────────────────────────────

const hex = (rgb, h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255)
const f2 = (n) => Math.round(n * 100) / 100
const poly = (pts, close = false) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${f2(x)},${f2(y)}`).join(' ') + (close ? ' Z' : '')

/**
 * A scroll: a gentle wave from (x0, y0) that ends in an inward spiral curl.
 * dirX ±1 = which way it runs; dirY ±1 = which side of the baseline it bulges / curls.
 */
function scrollPoints(x0, y0, length, { dirX = 1, dirY = 1, amp = 5, curl = 7, turns = 1.6 } = {}) {
  const pts = []
  for (let i = 0; i <= 30; i++) {
    const t = i / 30
    pts.push([x0 + dirX * length * t, y0 + dirY * amp * Math.sin(Math.PI * t) ** 2])
  }
  const cx = x0 + dirX * length, cy = y0 + dirY * curl
  const end = turns * 2 * Math.PI
  for (let i = 1; i <= 70; i++) {
    const th = (end * i) / 70
    const r = curl * (1 - th / (end * 1.12))
    pts.push([cx + dirX * r * Math.sin(th), cy - dirY * r * Math.cos(th)])
  }
  return pts
}

/**
 * Build the PDF. `certs` = one or more marriageCertificateData objects (a page each).
 * opts.seal / opts.signature: stamp the church seal / Senior Pastor's signature
 * (digital copy); leave off for a sheet to be signed and stamped by hand.
 */
export async function buildMarriageCertificatePdf(certs, { seal = true, signature = true } = {}) {
  const list = Array.isArray(certs) ? certs : [certs]
  const { PDFDocument, StandardFonts, rgb, BlendMode } = await import('pdf-lib')
  const INK = hex(rgb, '#141414'), TEXT = hex(rgb, '#3a3226'), MUTED = hex(rgb, '#6b5f4b')
  const PAPER = hex(rgb, PARCHMENT), WATER = hex(rgb, '#ddd0b0'), WATER2 = hex(rgb, '#e6dcc4')
  const doc = await PDFDocument.create()
  const font = {
    serif: await doc.embedFont(StandardFonts.TimesRoman),
    bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    italic: await doc.embedFont(StandardFonts.TimesRomanItalic),
    sans: await doc.embedFont(StandardFonts.Helvetica),
    sansBold: await doc.embedFont(StandardFonts.HelveticaBold),
  }
  let emblem = null
  const logo = await loadBytes(emblemUrl)
  if (logo) {
    try { emblem = await doc.embedJpg(logo) } catch { /* decorative */ }
  }
  const embedPng = async (url) => { const b = await loadBytes(url); if (!b) return null; try { return await doc.embedPng(b) } catch { return null } }
  const signImg = signature ? await embedPng(SIGN_URL) : null
  const sealImg = seal ? await embedPng(SEAL_URL) : null
  const emblemW = (h) => (emblem.width / emblem.height) * h

  const W = 595.28, H = 841.89 // A4 portrait

  for (const c of list) {
    const page = doc.addPage([W, H])
    // Paths are given y-down from the top-left corner (drawSvgPath at y: H).
    const path = (d, opts) => page.drawSvgPath(d, { x: 0, y: H, ...opts })
    const stroke = (d, w = 1, color = INK, extra = {}) => path(d, { borderColor: color, borderWidth: w, ...extra })
    const fill = (d, color = INK) => path(d, { color })
    const widthOf = (t, size, f, sp = 0) => f.widthOfTextAtSize(t, size) + sp * Math.max(0, [...t].length - 1)
    // Text centred at x, baseline `top` points from the top edge.
    const center = (t, top, size, f, color = INK, sp = 0, cx = W / 2) => {
      const x0 = cx - widthOf(t, size, f, sp) / 2, y = H - top
      if (!sp) { page.drawText(t, { x: x0, y, size, font: f, color }); return }
      let x = x0
      for (const ch of t) { page.drawText(ch, { x, y, size, font: f, color }); x += f.widthOfTextAtSize(ch, size) + sp }
    }
    const fit = (t, max, size, f) => { let s = size; while (s > 9 && f.widthOfTextAtSize(t, s) > max) s -= 0.5; return s }

    // ── Parchment + guilloché watermark ─────────────────────────────────
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: PAPER })
    for (let row = 0, y = 64; y < H - 64; y += 7, row++) {
      const pts = []
      for (let x = 50; x <= W - 50; x += 6) pts.push([x, y + 2.2 * Math.sin(x / 9 + row * 0.55)])
      stroke(poly(pts), 0.3, WATER2)
    }
    const rosette = (cx, cy, R, a, k, phase) => {
      const pts = []
      for (let i = 0; i <= 720; i++) {
        const th = (i / 720) * 2 * Math.PI
        const r = R + a * Math.sin(k * th + phase)
        pts.push([cx + r * Math.cos(th), cy + r * Math.sin(th)])
      }
      return poly(pts, true)
    }
    const wy = 430
    for (let i = 0; i < 6; i++) stroke(rosette(W / 2, wy, 150, 16, 18, (i * Math.PI) / 9), 0.35, WATER)
    for (let i = 0; i < 6; i++) stroke(rosette(W / 2, wy, 96, 11, 12, (i * Math.PI) / 6), 0.35, WATER)
    for (let i = 0; i < 4; i++) stroke(rosette(W / 2, wy, 52, 7, 8, (i * Math.PI) / 4), 0.35, WATER)
    if (emblem) {
      const eh = 170, ew = emblemW(eh)
      page.drawImage(emblem, { x: W / 2 - ew / 2, y: H - wy - eh / 2, width: ew, height: eh, opacity: 0.05, blendMode: BlendMode.Multiply })
    }

    // ── Ornamental border ───────────────────────────────────────────────
    const O = 18, I = 44, BAND = 31 // outer rule, inner rule, band centre line
    const rect = (m, w) => stroke(`M${m},${m} L${W - m},${m} L${W - m},${H - m} L${m},${H - m} Z`, w)
    rect(O, 2.4); rect(22, 0.6); rect(40, 0.6); rect(I, 1.8); rect(I + 4, 0.5)
    // Interlaced chain along the band (two opposed waves), broken at the centre motifs.
    const chain = (a, b, horizontal, at) => {
      const len = b - a, n = Math.max(1, Math.round(len / 14)), per = len / n
      for (const s of [1, -1]) {
        const pts = []
        for (let i = 0; i <= n * 12; i++) {
          const u = (i / (n * 12)) * len
          const off = s * 5 * Math.sin((2 * Math.PI * u) / per)
          pts.push(horizontal ? [a + u, at + off] : [at + off, a + u])
        }
        stroke(poly(pts), 0.7)
      }
    }
    const gap = 64
    for (const at of [BAND, H - BAND]) { chain(I, W / 2 - gap, true, at); chain(W / 2 + gap, W - I, true, at) }
    for (const at of [BAND, W - BAND]) chain(I, H - I, false, at)

    // Corner blocks with a parchment quatrefoil, then the inner corner flourishes.
    const corners = [[1, 1], [-1, 1], [1, -1], [-1, -1]]
    for (const [sx, sy] of corners) {
      const bx = sx > 0 ? O : W - O, by = sy > 0 ? O : H - O
      const x0 = Math.min(bx, bx + sx * (I - O)), y0 = Math.min(by, by + sy * (I - O))
      fill(`M${x0},${y0} L${x0 + I - O},${y0} L${x0 + I - O},${y0 + I - O} L${x0},${y0 + I - O} Z`)
      const cx = x0 + (I - O) / 2, cy = y0 + (I - O) / 2
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
        const tx = cx + dx * 9, ty = cy + dy * 9, px = -dy * 3.6, py = dx * 3.6
        fill(`M${cx},${cy} C${cx + px + dx * 3},${cy + py + dy * 3} ${tx + px},${ty + py} ${tx},${ty} C${tx - px},${ty - py} ${cx - px + dx * 3},${cy - py + dy * 3} ${cx},${cy} Z`, PAPER)
      }
      page.drawCircle({ x: cx, y: H - cy, size: 1.6, color: INK })

      // Flourish in local coords (origin = inner corner, +x / +y into the page).
      const ox = sx > 0 ? I + 4 : W - I - 4, oy = sy > 0 ? I + 4 : H - I - 4
      const T = ([x, y]) => [ox + sx * x, oy + sy * y]
      const local = (pts, close) => poly(pts.map(T), close)
      const arc = (r) => { const pts = []; for (let i = 0; i <= 24; i++) { const a = (i / 24) * (Math.PI / 2); pts.push([r * Math.cos(a), r * Math.sin(a)]) } return pts }
      stroke(local(arc(16)), 0.9); stroke(local(arc(22)), 0.5)
      const leaf = []
      for (let i = 0; i <= 20; i++) { const t = i / 20; leaf.push([4 + 30 * t + 5 * Math.sin(Math.PI * t), 4 + 30 * t - 5 * Math.sin(Math.PI * t)]) }
      for (let i = 20; i >= 0; i--) { const t = i / 20; leaf.push([4 + 30 * t - 5 * Math.sin(Math.PI * t), 4 + 30 * t + 5 * Math.sin(Math.PI * t)]) }
      fill(local(leaf, true))
      const top = scrollPoints(24, 4, 62, { amp: 6, curl: 7 })
      stroke(local(top), 1)
      stroke(local(top.map(([x, y]) => [y, x])), 1)
      const small = scrollPoints(18, 14, 30, { amp: 3, curl: 4.5, turns: 1.3 })
      stroke(local(small), 0.6)
      stroke(local(small.map(([x, y]) => [y, x])), 0.6)
      const [dx, dy] = T([40, 40])
      page.drawCircle({ x: dx, y: H - dy, size: 2, color: INK })
    }

    // Top / bottom centre motifs: a lozenge on the band with scrolls and a pendant.
    for (const flip of [false, true]) {
      const Y = (y) => (flip ? H - y : y)
      const cx = W / 2
      fill(`M${cx - 30},${Y(BAND)} L${cx},${Y(BAND - 14)} L${cx + 30},${Y(BAND)} L${cx},${Y(BAND + 14)} Z`, PAPER)
      stroke(`M${cx - 30},${Y(BAND)} L${cx},${Y(BAND - 14)} L${cx + 30},${Y(BAND)} L${cx},${Y(BAND + 14)} Z`, 1.2)
      stroke(`M${cx - 20},${Y(BAND)} L${cx},${Y(BAND - 9)} L${cx + 20},${Y(BAND)} L${cx},${Y(BAND + 9)} Z`, 0.6)
      page.drawCircle({ x: cx, y: H - Y(BAND), size: 2.6, color: INK })
      for (const d of [-1, 1]) {
        stroke(poly(scrollPoints(cx + d * 30, BAND, 22, { dirX: d, dirY: -1, amp: 3, curl: 5.5 }).map(([x, y]) => [x, Y(y)])), 1)
        stroke(poly(scrollPoints(cx + d * 30, BAND, 16, { dirX: d, dirY: 1, amp: 2, curl: 4, turns: 1.3 }).map(([x, y]) => [x, Y(y)])), 0.7)
      }
      // Pendant drop hanging into the page.
      fill(`M${cx},${Y(I + 2)} C${cx + 6},${Y(I + 8)} ${cx + 5},${Y(I + 15)} ${cx},${Y(I + 17)} C${cx - 5},${Y(I + 15)} ${cx - 6},${Y(I + 8)} ${cx},${Y(I + 2)} Z`)
    }

    // ── Header ──────────────────────────────────────────────────────────
    if (emblem) {
      const eh = 72, ew = emblemW(eh)
      page.drawImage(emblem, { x: W / 2 - ew / 2, y: H - 64 - eh, width: ew, height: eh, blendMode: BlendMode.Multiply })
    } else {
      center('RIVER OF LIFE', 100, 12, font.bold)
    }
    center(MARRIAGE_CERT_REG_LINE, 148, 7.6, font.sansBold, TEXT, 0.9)
    center(MARRIAGE_CERT_TITLE, 192, 38, font.bold, INK)
    // Rule with a diamond under the title.
    const ry = 206
    stroke(`M${W / 2 - 110},${ry} L${W / 2 - 8},${ry} M${W / 2 + 8},${ry} L${W / 2 + 110},${ry}`, 0.6)
    fill(`M${W / 2 - 5},${ry} L${W / 2},${ry - 4} L${W / 2 + 5},${ry} L${W / 2},${ry + 4} Z`)
    center(MARRIAGE_CERT_ACT, 224, 10.5, font.italic, TEXT)

    // ── Body: lead line + filled-in value ───────────────────────────────
    const rows = [
      ['This is to certify that the ceremony of marriage between the bridegroom', c.groomName],
      ['son of', c.groomFather],
      ['and the bride', c.brideName],
      ['daughter of', c.brideFather],
      ['was solemnized at', c.venue || MARRIAGE_CERT_CHURCH],
      ['on the', c.date],
      ['by', c.minister || MARRIAGE_CERT_DEFAULT_MINISTER],
    ]
    let y = 262
    for (const [lead, value] of rows) {
      center(lead, y, 12, font.italic, TEXT)
      const v = clean(value)
      // Dotted fill-in line; the value sits on it (blank = fill in by hand).
      const lw = 330, ly = y + 27
      for (let x = W / 2 - lw / 2; x < W / 2 + lw / 2; x += 3) page.drawCircle({ x, y: H - ly, size: 0.35, color: MUTED })
      if (v) center(v, y + 23, fit(v, lw, 15.5, font.bold), font.bold, INK)
      y += 46
    }

    // ── Signature row ───────────────────────────────────────────────────
    const lineY = 672
    const sigLine = (cx, half = 70) => stroke(`M${cx - half},${lineY} L${cx + half},${lineY}`, 0.7)
    const colL = 128, colR = W - 128
    for (const [cx, who] of [[colL, 'Witness 1'], [colR, 'Witness 2']]) {
      sigLine(cx)
      center('Name & Signature', lineY + 13, 8.5, font.italic, MUTED, 0, cx)
      center(who, lineY + 26, 10.5, font.bold, INK, 0, cx)
    }
    sigLine(W / 2, 78)
    if (sealImg) {
      const h = 78, w = (sealImg.width / sealImg.height) * h
      page.drawImage(sealImg, { x: W / 2 + 62 - w / 2, y: H - 632 - h / 2, width: w, height: h, opacity: 0.88, blendMode: BlendMode.Multiply })
    }
    if (signImg) {
      const h = 44, w = Math.min(150, (signImg.width / signImg.height) * h)
      const hh = (signImg.height / signImg.width) * w
      page.drawImage(signImg, { x: W / 2 - w / 2, y: H - lineY + 1, width: w, height: hh })
    }
    center('Rev. Benson K Sunny', lineY + 13, 11, font.bold, INK)
    center('Sr. Pastor-ROLCC', lineY + 26, 9.5, font.italic, TEXT)

    // ── Church footer ───────────────────────────────────────────────────
    stroke(`M${W / 2 - 70},728 L${W / 2 + 70},728`, 0.4, MUTED)
    center(MARRIAGE_CERT_CHURCH, 752, 13, font.bold, INK, 1.4)
    center(MARRIAGE_CERT_ADDRESS, 767, 8.6, font.serif, TEXT)
  }

  const first = list[0] || {}
  doc.setTitle(`${MARRIAGE_CERT_TITLE} — ${[first.groomName, first.brideName].filter(Boolean).join(' & ')}`)
  doc.setAuthor('River of Life Christian Church')
  return doc.save()
}

/** "Groom_Bride_Marriage_Certificate.pdf" (or "Marriage_Certificates.pdf" for several). */
export function marriageCertificateFileName(certs) {
  const list = Array.isArray(certs) ? certs : [certs]
  if (list.length !== 1) return 'Marriage_Certificates.pdf'
  const base = [list[0].groomName, list[0].brideName].filter(Boolean).join(' ').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')
  return `${base || 'Marriage'}_Marriage_Certificate.pdf`
}

export async function downloadMarriageCertificate(certs, bytes = null, opts) {
  const data = bytes || await buildMarriageCertificatePdf(certs, opts)
  const url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = marriageCertificateFileName(certs)
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
