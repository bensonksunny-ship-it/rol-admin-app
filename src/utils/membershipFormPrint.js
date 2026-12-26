import {
  MEMBERSHIP_CHURCH_NAME, MEMBERSHIP_FORM_TITLE, MEMBERSHIP_DEPOSIT_AMOUNT, depositReceiptNo,
  MEMBERSHIP_PREFILL_FIELDS, MEMBERSHIP_APPLICANT_FIELDS, MEMBERSHIP_DOCUMENTS, MEMBERSHIP_DECISIONS,
  membershipFieldValue, membershipFullName, membershipDocumentProvided, membershipInHouseBaptism, hasValue,
} from '../constants/membershipForm'
import { idCheckRows } from './idVerification'

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
// DD/MM/YYYY, as printed on the paper form.
const dmy = (v) => {
  if (!v) return ''
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[3]}/${m[2]}/${m[1]}`
  const d = v instanceof Date ? v : new Date(v)
  return isNaN(d.getTime()) ? String(v) : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

/**
 * A4 print sheet for one membership application in the paper form's ruled
 * table layout — opened in a new window, then printed / saved as PDF. Before the
 * applicant submits it prints with only the PCS pre-fill, for a paper fallback.
 *
 * verification: the PCS entry's Stage 4 record (membershipPipeline.stages.verification)
 * when the caller has it; its deposit details fill the Payment Receipt at the
 * bottom. Without it (the applicant's own page) the receipt shows paid once the
 * staff progress mirror marks Stage 4 done, with whatever details are known.
 */
export function openMembershipFormPrint(app, { verification } = {}) {
  const val = (f) => {
    const v = membershipFieldValue(app, f.key)
    return f.type === 'date' ? dmy(v) : v
  }
  const cell = (label, value, { span = 1 } = {}) => `
    <td style="border:1px solid #334155;padding:5px 7px;vertical-align:top;width:${span === 2 ? '100%' : '50%'}" ${span === 2 ? 'colspan="2"' : ''}>
      <div style="font-size:8px;font-weight:700;color:#475569">${esc(label)}</div>
      <div style="font-size:11px;color:#0f172a;min-height:15px;white-space:pre-wrap">${esc(value) || '&nbsp;'}</div>
    </td>`

  // Lay fields out two per row, wide ones on their own row.
  const rows = []
  let pending = null
  for (const f of [...MEMBERSHIP_PREFILL_FIELDS, ...MEMBERSHIP_APPLICANT_FIELDS]) {
    if (f.wide) {
      if (pending) { rows.push(`<tr>${cell(pending.label, val(pending), { span: 2 })}</tr>`); pending = null }
      rows.push(`<tr>${cell(f.label, val(f), { span: 2 })}</tr>`)
    } else if (pending) {
      rows.push(`<tr>${cell(pending.label, val(pending))}${cell(f.label, val(f))}</tr>`)
      pending = null
    } else {
      pending = f
    }
  }
  if (pending) rows.push(`<tr>${cell(pending.label, val(pending), { span: 2 })}</tr>`)

  const talents = [...(app.applicant?.talents || []), app.applicant?.talentsOther].filter(hasValue).join(', ')
  const docs = MEMBERSHIP_DOCUMENTS.map((d) => (d.legacyKey === 'baptismCertificate' && membershipInHouseBaptism(app)
    ? `<div>☑ ${esc(membershipInHouseBaptism(app))} (certificate not required)</div>`
    : `<span style="margin-right:16px">${membershipDocumentProvided(app, d) ? '☑' : '☐'} ${esc(d.label)}</span>`)).join('')
  const decision = MEMBERSHIP_DECISIONS[app.status] || 'Awaiting applicant'

  // Payment Receipt voucher (membership security deposit).
  const dep = verification?.deposit || {}
  const mirrorVer = app.pipelineProgress?.stages?.find((s) => s.key === 'verification')
  const verifiedAt = verification?.verifiedAt || verification?.completedAt || mirrorVer?.completedAt || ''
  const paid = verification ? !!verification.checklist?.securityDeposit : !!mirrorVer?.done
  const amount = Number(dep.amount) || MEMBERSHIP_DEPOSIT_AMOUNT
  const amountText = `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const payDate = paid ? dmy(dep.date || verifiedAt) : ''
  const reference = paid ? (dep.reference || dep.receiptNo || (verification ? depositReceiptNo(dep.date || verifiedAt) : '')) : ''
  const rField = (label, value, { strong = false, mono = false } = {}) => `
    <div style="flex:1;min-width:0">
      <div style="font-size:7.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#64748b">${esc(label)}</div>
      <div style="font-size:${strong ? 13 : 10.5}px;font-weight:${strong ? 800 : 600};color:#0f172a;margin-top:2px;min-height:14px;border-bottom:1px dotted #94a3b8;padding-bottom:1px;${mono ? "font-family:Consolas,'Courier New',monospace;letter-spacing:.03em;" : ''}white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(value) || '&nbsp;'}</div>
    </div>`
  const receipt = `
    <div style="border:1.5px solid ${paid ? '#15803d' : '#b45309'};border-radius:6px;overflow:hidden">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;background:${paid ? '#f0fdf4' : '#fffbeb'};border-bottom:1px solid ${paid ? '#bbf7d0' : '#fde68a'}">
        <div style="font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#1e3a5f">Payment Receipt Voucher</div>
        <div style="display:flex;align-items:center;gap:6px">
          <span style="font-size:7.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#64748b">Receipt Status</span>
          <span style="font-size:9px;font-weight:800;letter-spacing:.06em;padding:2px 8px;border-radius:999px;color:#fff;background:${paid ? '#16a34a' : '#d97706'}">${paid ? '✓ PAID &amp; VERIFIED' : 'PAYMENT PENDING'}</span>
        </div>
      </div>
      <div style="display:flex;gap:12px;padding:7px 9px 4px">
        ${rField('Amount Paid', amountText, { strong: true })}
        ${rField('Payment Date', payDate)}
        ${rField('Payment Mode', paid ? dep.mode : '')}
        ${rField('Transaction / Reference ID', reference, { mono: true })}
      </div>
      <div style="padding:3px 9px 6px;font-size:9.5px;font-style:italic;color:${paid ? '#166534' : '#92400e'}">
        ${paid ? 'Payment received and verified for Membership Application processing.' : `Membership security deposit of ${esc(amountText)} to be paid at the church office.`}
      </div>
    </div>`

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Membership Form — ${esc(membershipFullName(app) || '')}</title>
  <style>
    * { box-sizing:border-box; margin:0; padding:0; }
    @page { size:A4 portrait; margin:0; }
    html,body { width:210mm; font-family:'Segoe UI',Arial,sans-serif; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    table { border-collapse:collapse; width:100%; }
  </style></head><body>
  <div style="width:210mm;min-height:297mm;padding:14mm 14mm 10mm;display:flex;flex-direction:column">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px">
      <div style="flex:1;text-align:center;padding-top:6mm">
        <div style="font-size:16px;font-weight:900;color:#1e3a5f">${esc(MEMBERSHIP_CHURCH_NAME)}</div>
        <div style="font-size:13px;font-weight:700;color:#334155;margin-top:4px;text-decoration:underline">${esc(MEMBERSHIP_FORM_TITLE)}</div>
      </div>
      <div style="width:32mm;height:38mm;border:1.5px solid #334155;display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0">
        ${app.photoDataUrl ? `<img src="${app.photoDataUrl}" style="width:100%;height:100%;object-fit:cover">` : '<span style="font-size:8px;color:#64748b;text-align:center;padding:4px">Stick recent Photograph</span>'}
      </div>
    </div>

    <table style="margin-top:10px">${rows.join('')}
      <tr>${cell('Talents / Gifts', talents, { span: 2 })}</tr>
      <tr><td colspan="2" style="border:1px solid #334155;padding:5px 7px">
        <div style="font-size:8px;font-weight:700;color:#475569">Documents to be presented with the form</div>
        <div style="font-size:10.5px;color:#0f172a;margin-top:2px">${docs}</div>
        ${idCheckRows('membership', app).map(([k, v]) => `<div style="font-size:10.5px;color:#0f172a;margin-top:3px"><b>${esc(k)}:</b> ${esc(v)}</div>`).join('')}
      </td></tr>
    </table>

    <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:12px">
      <div style="font-size:10px;color:#334155">Date: ${esc(dmy(app.submittedAt) || '')}</div>
      <div style="text-align:center;width:62mm">
        <div style="height:17mm;display:flex;align-items:flex-end;justify-content:center;border-bottom:1px solid #334155">
          ${app.signatureDataUrl ? `<img src="${app.signatureDataUrl}" style="max-height:17mm;max-width:100%">` : ''}
        </div>
        <div style="font-size:8.5px;color:#475569;margin-top:2px">Signature of Applicant</div>
      </div>
    </div>

    <div style="margin-top:auto;padding-top:12px">
      ${receipt}
      <table style="margin-top:8px">
        <tr>
          <td style="border:1px solid #334155;padding:6px 8px;width:50%;vertical-align:top">
            <div style="font-size:8px;font-weight:700;color:#475569">Cell Leader Approval</div>
            <div style="font-size:9.5px;color:#0f172a;margin-top:2px">Cell: <b>${esc(membershipFieldValue(app, 'cellName') || '________________')}</b></div>
            <div style="font-size:9.5px;color:#0f172a;margin-top:2px">Cell Leader: <b>${esc(app.prefill?.cellLeader || '________________')}</b></div>
            <div style="font-size:9.5px;color:#0f172a;margin-top:4px">&#9744; Approved &nbsp;&nbsp; &#9744; Not approved</div>
            <div style="height:9mm"></div>
            <div style="display:flex;gap:6px">
              <div style="flex:2;font-size:8.5px;color:#475569;border-top:1px solid #334155;padding-top:2px;text-align:center">Signature of Cell Leader</div>
              <div style="flex:1;font-size:8.5px;color:#475569;border-top:1px solid #334155;padding-top:2px;text-align:center">Date</div>
            </div>
          </td>
          <td style="border:1px solid #334155;padding:6px 8px;width:50%;vertical-align:top">
            <div style="font-size:8px;font-weight:700;color:#475569">Pastoral Approval</div>
            <div style="font-size:11px;font-weight:700;color:#0f172a;margin-top:2px">${esc(decision)}${app.decidedBy ? ` · ${esc(app.decidedBy)}` : ''}</div>
            ${app.officeNotes ? `<div style="font-size:9.5px;color:#334155;margin-top:3px;white-space:pre-wrap">${esc(app.officeNotes)}</div>` : ''}
          </td>
        </tr>
      </table>
    </div>
  </div>
  <script>window.onload=function(){window.print()}</script>
  </body></html>`

  const win = window.open('', '_blank', 'width=900,height=900')
  if (win) { win.document.write(html); win.document.close() }
}
