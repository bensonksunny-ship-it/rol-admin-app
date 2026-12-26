import { marriageDocumentsWithShared } from './sharedDocuments'
import {
  MARRIAGE_CHURCH_NAME, MARRIAGE_PERSON_FIELDS, MARRIAGE_PERM_ADDRESS_LABEL, MARRIAGE_WEDDING_FIELDS,
  MARRIAGE_CELL_FIELDS, MARRIAGE_DOCUMENTS, MARRIAGE_DOCUMENTS_NOTE, MARRIAGE_DECLARATION_TEXT,
  marriageFieldValue, marriagePersonKey, marriageSides, marriageFormApplicant, marriageApplicantName,
  marriagePartnerName, marriageInHouseBaptism, hasValue,
} from '../constants/marriageForm'
import { idCheckRows } from './idVerification'

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
// DD/MM/YYYY, as on the paper form.
const dmy = (v) => {
  if (!v) return ''
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[3]}/${m[2]}/${m[1]}`
  const d = typeof v?.toDate === 'function' ? v.toDate() : v instanceof Date ? v : new Date(v)
  return isNaN(d.getTime()) ? String(v) : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}
const imgSrc = (v) => (typeof v === 'string' && /^data:image\/|^https:\/\//.test(v) ? v : '')

/** Label of a document slot ("Baptism certificate — Bride"). */
export function marriageDocumentLabel(d, sides) {
  if (!d.role) return d.label
  const s = sides.find((x) => x.role === d.role)
  return `${d.label} — ${s?.label || (d.role === 'bride' ? 'Bride' : 'Groom')}`
}

/**
 * A4 print sheet of one marriage application in the church's paper-form layout
 * (Bride | Groom columns), opened in a new window → Print / Save as PDF. Names are
 * the Official Names on the application; no internal ids are printed. Before the
 * applicant submits it prints the pre-fill only (a paper fallback).
 */
export function openMarriageFormPrint(app) {
  if (!app) return false
  const sides = marriageSides(app)
  const val = (key, type) => { const v = marriageFieldValue(app, key); return type === 'date' ? dmy(v) : v }
  const th = 'border:1px solid #334155;padding:4px 6px;font-size:8.5px;font-weight:700;color:#334155;text-align:left;background:#f1f5f9'
  const td = 'border:1px solid #334155;padding:4px 6px;font-size:10.5px;color:#0f172a;vertical-align:top;white-space:pre-wrap'
  const lab = 'border:1px solid #334155;padding:4px 6px;font-size:8.5px;font-weight:700;color:#475569;vertical-align:top;width:26%'

  // Bride | Groom rows, permanent address broken into its four lines.
  const personRows = [
    `<tr><td style="${lab}">Official Name</td>${sides.map((s) => `<td style="${td};font-weight:700">${esc(s.name) || '&nbsp;'}</td>`).join('')}</tr>`,
  ]
  let permDone = false
  for (const f of MARRIAGE_PERSON_FIELDS) {
    if (f.group === 'perm') {
      if (permDone) continue
      permDone = true
      const perm = MARRIAGE_PERSON_FIELDS.filter((x) => x.group === 'perm')
      personRows.push(`<tr><td style="${lab}">${esc(MARRIAGE_PERM_ADDRESS_LABEL)}</td>${sides.map((s) => `<td style="${td}">${
        perm.map((p) => `<div><span style="font-size:8px;color:#64748b">${esc(p.label)}:</span> ${esc(val(marriagePersonKey(s.side, p.base))) || ''}</div>`).join('')
      }</td>`).join('')}</tr>`)
      continue
    }
    personRows.push(`<tr><td style="${lab}">${esc(f.label)}</td>${sides.map((s) => `<td style="${td}">${esc(val(marriagePersonKey(s.side, f.base), f.type)) || '&nbsp;'}</td>`).join('')}</tr>`)
  }

  const pairRows = (fields) => {
    const out = []
    for (let i = 0; i < fields.length; i += 2) {
      const [a, b] = [fields[i], fields[i + 1]]
      out.push(`<tr><td style="${lab}">${esc(a.label)}</td><td style="${td}" ${b ? '' : 'colspan="3"'}>${esc(val(a.key, a.type)) || '&nbsp;'}</td>${
        b ? `<td style="${lab}">${esc(b.label)}</td><td style="${td}">${esc(val(b.key, b.type)) || '&nbsp;'}</td>` : ''}</tr>`)
    }
    return out.join('')
  }
  const wedding = MARRIAGE_WEDDING_FIELDS.filter((f) => f.key !== 'notes')
  const notes = marriageFieldValue(app, 'notes')
  const who = marriageFormApplicant(app)
  const endorse = app.cellLeaderEndorsement || {}
  const docs = marriageDocumentsWithShared(app)
  const photo = imgSrc(app.photoDataUrl)
  const signature = imgSrc(app.signatureDataUrl)
  const leaderSig = imgSrc(endorse.signatureDataUrl || endorse.signedPageDataUrl)
  const declaration = app.declarationAccepted
    ? MARRIAGE_DECLARATION_TEXT.replace('{name}', marriageApplicantName(app) || '________').replace('{partner}', marriagePartnerName(app) || '________')
    : ''
  const status = app.status === 'pending' ? 'Not yet submitted (pre-filled copy)' : `Submitted ${dmy(app.submittedAt)}`

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Marriage Application — ${esc(sides.map((s) => s.name).filter(Boolean).join(' & '))}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: Arial, Helvetica, sans-serif; margin: 0; color: #0f172a; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  h2 { font-size: 10px; letter-spacing: .12em; text-transform: uppercase; color: #1e3a5f; border-bottom: 2px solid #1e3a5f; padding-bottom: 2px; margin: 12px 0 0; }
  section { break-inside: avoid; }
</style></head><body>
  <div style="display:flex;gap:12px;align-items:flex-start">
    <div style="flex:1;min-width:0">
      <div style="font-size:14px;font-weight:900;letter-spacing:.06em;color:#1e3a5f">${esc(MARRIAGE_CHURCH_NAME)}</div>
      <div style="font-size:18px;font-weight:800;margin-top:2px">Marriage Application Form</div>
      <div style="font-size:9px;color:#64748b;margin-top:2px">${esc(status)}</div>
      <table>
        <tr><td style="${lab}">Name of the Applicant</td><td style="${td}">${esc(who.name) || '&nbsp;'}</td>
            <td style="${lab};width:14%">Relationship</td><td style="${td};width:16%">${esc(who.relation) || '&nbsp;'}</td></tr>
      </table>
    </div>
    <div style="width:30mm;height:38mm;border:1px solid #334155;display:flex;align-items:center;justify-content:center;font-size:8px;color:#94a3b8;text-align:center;overflow:hidden;flex-shrink:0">
      ${photo ? `<img src="${photo}" style="width:100%;height:100%;object-fit:cover">` : 'Passport-size<br>photo'}
    </div>
  </div>

  <section><h2>Bride &amp; Groom</h2>
    <table><tr><th style="${th};width:26%"></th>${sides.map((s) => `<th style="${th}">${esc(s.label)}</th>`).join('')}</tr>${personRows.join('')}</table>
  </section>

  <section><h2>Marriage, Engagement &amp; Premarital Counselling</h2>
    <table>${pairRows(wedding)}${hasValue(notes) ? `<tr><td style="${lab}">Notes</td><td style="${td}" colspan="3">${esc(notes)}</td></tr>` : ''}</table>
  </section>

  <section><h2>Cell Meeting &amp; Endorsement</h2>
    <table>
      ${pairRows(MARRIAGE_CELL_FIELDS)}
      <tr><td style="${lab}">Signature / Approval of the Cell Leader</td><td style="${td}" colspan="3">
        ${leaderSig ? `<img src="${leaderSig}" style="max-height:34px"><br>` : ''}
        ${endorse.status === 'endorsed' ? `${endorse.method === 'digital' ? 'Signed digitally' : 'Signed'}${endorse.leaderName ? ` by ${esc(endorse.leaderName)}` : ''}${endorse.at ? ` on ${esc(dmy(endorse.at))}` : ''}` : '<span style="color:#b45309">Pending</span>'}
      </td></tr>
    </table>
  </section>

  <section><h2>Declaration &amp; Signature of the Applicant</h2>
    <table><tr><td style="${td};height:52px">
      ${declaration ? `<div style="font-size:9.5px;margin-bottom:4px">${esc(declaration)}</div>` : ''}
      ${signature ? `<img src="${signature}" style="max-height:44px">` : '&nbsp;'}
    </td></tr></table>
  </section>

  <section><h2>Documents to Attach</h2>
    <table><tr><td style="${td}">
      ${MARRIAGE_DOCUMENTS.map((d, i) => {
        const inHouse = marriageInHouseBaptism(app, d)
        return `<div>${docs[d.key] || inHouse ? '☑' : '☐'} ${i + 1}. ${esc(marriageDocumentLabel(d, sides))}${inHouse ? `: ${esc(inHouse)} (certificate not required)` : ''}</div>`
      }).join('')}
      ${idCheckRows('marriage', app).map(([k, v]) => `<div style="margin-top:3px"><b>${esc(k)}:</b> ${esc(v)}</div>`).join('')}
      <div style="font-size:8.5px;color:#475569;margin-top:4px"><b>Note:</b> ${esc(MARRIAGE_DOCUMENTS_NOTE)}</div>
    </td></tr></table>
  </section>
  <script>window.onload=function(){setTimeout(function(){window.print()},250)}</script>
</body></html>`
  const w = window.open('', '_blank', 'width=900,height=1000')
  if (!w) return false
  w.document.write(html)
  w.document.close()
  return true
}
