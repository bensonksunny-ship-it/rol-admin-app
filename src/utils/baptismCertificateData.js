import { getMemberProfile, getPCSEntryById, withApplicationCertificateFields } from '../services/firestore'
import { baptismRegNo } from './baptismCertificate'
import { getMemberDisplayName, getOfficialName } from './displayName'

/**
 * Certificate of Baptism data for one application on a completed Baptism event (My
 * Workspace → Baptism Applications and the candidate popup: stages 7–9). Same sources as
 * Caring → Events: the application first, then the member profile, then PCS.
 */
export async function baptismCertificateForApplication(app, ev, fallbackName = '') {
  const pcs = app.pcsEntryId ? await getPCSEntryById(app.pcsEntryId) : null
  const visitorId = pcs?.visitorId || app.visitorId || ''
  const profile = visitorId ? await getMemberProfile(visitorId) : null
  const row = (ev?.participants || []).find((p) => p.applicationId === app.id || (app.pcsEntryId && p.pcsEntryId === app.pcsEntryId))
  const [cert] = await withApplicationCertificateFields([{
    inHouse: true, // a Caring Events baptism service is performed by ROLCC
    name: getOfficialName(pcs) || getOfficialName(row) || fallbackName,
    displayName: getMemberDisplayName(pcs) || fallbackName,
    pcsEntryId: pcs?.id || '', visitorId, applicationId: app.id,
    certificateNo: profile?.baptismCertificateNo || '',
    fatherName: profile?.fatherName || pcs?.fatherName || '',
    motherName: profile?.motherName || pcs?.motherName || '',
    parents: (profile?.parents || []).map((x) => x?.name).filter(Boolean).join(' & '),
    dob: profile?.dob || pcs?.dob || '',
    gender: profile?.gender || '',
    birthplace: pcs?.nativity || '',
    baptismDate: ev?.date || '',
    officiant: ev?.officiant || '',
    regNo: baptismRegNo(ev?.batchCode, row?.serialNo),
  }], [app])
  return cert
}
