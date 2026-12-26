// Banns of Marriage — the notice read on three Sundays (Marriage Stage 8), one A4 page
// filled in from the marriage application and its Marriage event. It is read out and
// displayed in public: never add phone numbers, addresses, ages or ID numbers.
import { marriageFieldValue, marriagePersonKey, marriageSides } from '../constants/marriageForm'
import { MARRIAGE_CERT_ADDRESS, MARRIAGE_CERT_CHURCH } from './marriageCertificate'
import { downloadSheetPdf, fileNamePart } from './sheetPdf'
import emblemUrl from '../assets/rolcc_logo BW.JPG'

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
const longDate = (v) => {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : ''
}

/** { people: [{ label, role, name, father, mother, church }], date, venue } — '' where not known. */
export function marriageBannsData(app, ev) {
  let sides = marriageSides(app)
  // No bride / groom on the link: known from the applicant's gender, else left as Applicant / Partner.
  const gender = String(marriageFieldValue(app, 'gender')).toLowerCase()
  if (!sides.some((s) => s.role) && ['male', 'female'].includes(gender)) {
    sides = marriageSides({ ...app, prefill: { ...app?.prefill, applicantRole: gender === 'female' ? 'bride' : 'groom' } })
  }
  return {
    people: sides.map((s) => {
      const val = (base) => clean(marriageFieldValue(app, marriagePersonKey(s.side, base)))
      return { label: s.label, role: s.role, name: clean(s.name), father: val('fatherName'), mother: val('motherName'), church: val('church') }
    }),
    date: longDate(ev?.date || marriageFieldValue(app, 'marriageDate')),
    venue: clean(ev?.venue || marriageFieldValue(app, 'marriagePlace')),
  }
}

/** What the notice would leave out, in words ("Groom's parents"). */
export function marriageBannsMissing(app, ev) {
  const { people, date, venue } = marriageBannsData(app, ev)
  return [
    ...people.flatMap((p) => [!p.name && `${p.label}'s name`, !p.father && !p.mother && `${p.label}'s parents`, !p.church && `${p.label}'s home church`]),
    !date && 'wedding date', !venue && 'wedding place',
  ].filter(Boolean)
}

/** The notice as a full HTML page. sundays = up to three 'YYYY-MM-DD'; blank ones print a line to fill in. */
export function marriageBannsHtml(app, ev, sundays = []) {
  const { people, date, venue } = marriageBannsData(app, ev)
  const child = { bride: 'Daughter of', groom: 'Son of' }
  const person = (p) => {
    const parents = [p.father && `Mr. ${p.father.replace(/^mr\.?\s+/i, '')}`, p.mother && `Mrs. ${p.mother.replace(/^mrs\.?\s+/i, '')}`].filter(Boolean).join(' and ')
    return `<div class="person"><p class="role">${esc(p.label)}</p><p class="name">${esc(p.name)}</p>
      ${parents ? `<p>${child[p.role] || 'Child of'} ${esc(parents)}</p>` : ''}${p.church ? `<p>${esc(p.church)}</p>` : ''}</div>`
  }
  // Very long names / churches: smaller type, so it always stays on one page.
  const tight = people.some((p) => p.name.length > 34 || p.father.length + p.mother.length > 60 || p.church.length > 60) || venue.length > 90
  const wedding = [date && `on <b>${esc(date)}</b>`, venue && `at <b>${esc(venue)}</b>`].filter(Boolean).join(' ')
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Banns of Marriage</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #fff; color: #1e293b; font-family: Georgia, 'Times New Roman', serif; }
  .sheet { width: 210mm; height: 297mm; padding: 11mm; background: #fff; overflow: hidden; }
  .frame { height: 100%; border: 3px double #1e3a5f; padding: 9mm 13mm 8mm; display: flex; flex-direction: column; justify-content: space-between; text-align: center; font-size: 13pt; line-height: 1.5; overflow-wrap: anywhere; }
  .logo { height: 24mm; display: block; margin: 0 auto 2mm; }
  .church { font-size: 15pt; font-weight: 700; color: #1e3a5f; } .addr { font-size: 9.5pt; color: #475569; }
  h1 { font-size: 31pt; line-height: 1.2; font-weight: 700; color: #1e3a5f; }
  .role { font-size: 11pt; font-style: italic; color: #92400e; } .name { font-size: 21pt; line-height: 1.25; font-weight: 700; color: #0f172a; }
  .and { font-size: 15pt; font-style: italic; color: #92400e; margin: 2.5mm 0; }
  table { width: 100%; border-collapse: collapse; text-align: left; font-size: 11.5pt; }
  th, td { border: 1px solid #94a3b8; padding: 1.1mm 3mm 3.7mm; } th { font-weight: 700; color: #1e3a5f; background: #f1f5f9; }
  .sign { display: flex; justify-content: space-between; font-size: 11pt; margin-top: 13mm; } .sign span { width: 60mm; border-top: 1px solid #334155; padding-top: 1.5mm; }
  .tight { font-size: 11pt; line-height: 1.4; } .tight .name { font-size: 16pt; } .tight h1 { font-size: 26pt; } .tight .and { font-size: 12pt; margin: 1.5mm 0; } .tight .logo { height: 20mm; }
</style></head><body><div class="sheet"><div class="frame${tight ? ' tight' : ''}">
  <header><img class="logo" src="${esc(new URL(emblemUrl, window.location.href).href)}" alt=""><p class="church">${esc(MARRIAGE_CERT_CHURCH)}</p><p class="addr">${esc(MARRIAGE_CERT_ADDRESS)}</p></header>
  <h1>Banns of Marriage</h1>
  <p>Notice is hereby given of the intended marriage between</p>
  <div>${people.map(person).join('<p class="and">and</p>')}</div>
  ${wedding ? `<p>The marriage is proposed to be solemnized ${wedding}.</p>` : ''}
  <p>If anyone knows of any just cause or lawful reason why these two persons should not be joined together in Holy Matrimony, they are to make it known to the Pastor or the church office before the marriage.</p>
  <table><tr><th style="width:26%">Reading</th><th style="width:37%">Date</th><th>Read by</th></tr>
    ${['First Sunday', 'Second Sunday', 'Third Sunday'].map((l, i) => `<tr><td>${l}</td><td>${esc(longDate(sundays[i])) || '&nbsp;'}</td><td>&nbsp;</td></tr>`).join('')}</table>
  <div class="sign"><span>Caring Department</span><span>Pastor</span></div>
</div></div></body></html>`
}

export function downloadMarriageBanns(app, ev, sundays) {
  const names = marriageBannsData(app, ev).people.map((p) => p.name).filter(Boolean).join(' and ')
  return downloadSheetPdf(marriageBannsHtml(app, ev, sundays), `Marriage-Banns-${fileNamePart(names, 'Couple')}.pdf`)
}
