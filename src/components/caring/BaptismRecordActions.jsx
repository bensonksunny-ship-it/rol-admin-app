import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Eye, Download, FileText, ClipboardCheck, MoreVertical, Pencil, Camera } from 'lucide-react'
import { subscribeBaptismExamKey } from '../../services/firestore'
import { baptismFormHtml, examApplicantName, applicantFullName } from '../../utils/baptismFormPrint'
import { baptismExamPaperHtml, downloadBaptismExamPaper } from '../../utils/baptismExamPaperPdf'
import { lastExamPaper, buildExamPaper, examPaperPdfData } from '../../utils/baptismExamPaper'
import BaptismApplicationEditForm from './BaptismApplicationEditForm'
import useIdNumberGate from '../../hooks/useIdNumberGate'
import { baptismEditResultNote } from '../../utils/applicationPcsSync'

// Docs / Records for one Baptism application (Caring → Events: the Baptism Service
// table and Application Form Progression, Dec 2026): Application Form and Exam Paper,
// each with View (eye); Download (single-page A4 PDF) is offered only inside the opened view. Only the person's name is
// shown — never an internal id.

const ICON_BTN = 'inline-flex items-center justify-center w-8 h-8 rounded-lg text-[#1e3a5f] hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent disabled:cursor-not-allowed'
const safeName = (s) => String(s || 'Applicant').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-') || 'Applicant'
const formFilled = (app) => !!app && app.status !== 'pending'

/** A4 application sheet → one-page PDF (rendered off-screen, scaled to fit A4). */
async function downloadFormPdf(app, name) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')])
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '794px', height: '1123px', border: '0' })
  document.body.appendChild(frame)
  try {
    const d = frame.contentDocument
    d.open(); d.write(baptismFormHtml(app)); d.close()
    await new Promise((r) => setTimeout(r, 50))
    await Promise.all([...d.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r }))))
    const canvas = await html2canvas(d.body.firstElementChild || d.body, { scale: 2, backgroundColor: '#ffffff', useCORS: true, windowWidth: 794 })
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' })
    const W = 210; const H = 297
    const ratio = canvas.height / canvas.width
    const w = ratio > H / W ? H / ratio : W
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', (W - w) / 2, 0, w, w * ratio)
    pdf.save(`Baptism-Application-${safeName(name)}.pdf`)
  } finally {
    frame.remove()
  }
}

function Shell({ title, onClose, actions, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return createPortal(
    <div className="fixed inset-0 z-[95] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="w-full sm:max-w-3xl h-[94vh] sm:h-[92vh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="bg-[#1e3a5f] text-white px-4 sm:px-5 py-3 flex items-center gap-2">
          <p className="flex-1 min-w-0 font-bold truncate">{title}</p>
          {actions}
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full hover:bg-white/15 flex items-center justify-center text-lg">×</button>
        </div>
        <div className="flex-1 min-h-0 overflow-auto bg-slate-200">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

const SHEET_W = 794; const SHEET_H = 1123 // A4 at 96 dpi

/** The A4 exam sheet exactly as it prints, scaled down to fit narrow screens. */
function ExamSheet({ paper }) {
  const boxRef = useRef(null)
  const [scale, setScale] = useState(1)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setScale(Math.min(1, e.contentRect.width / SHEET_W)))
    ro.observe(boxRef.current)
    return () => ro.disconnect()
  }, [])
  return (
    <div className="p-2 sm:p-4">
      <div ref={boxRef} className="mx-auto w-full max-w-[794px] overflow-hidden bg-white shadow" style={{ height: SHEET_H * scale }}>
        <iframe title={`Exam paper — ${paper.name}`} srcDoc={baptismExamPaperHtml(paper)} className="block border-0"
          style={{ width: SHEET_W, height: SHEET_H, transform: `scale(${scale})`, transformOrigin: 'top left' }} />
      </div>
    </div>
  )
}

/** A ⋮ button with a dropdown (rendered on <body>, so a scrolling table can't clip it). */
function RowMenu({ label, items, busy }) {
  const [pos, setPos] = useState(null) // { top, right } when open
  const btnRef = useRef(null)
  useEffect(() => {
    if (!pos) return undefined
    const close = () => setPos(null)
    const onKey = (e) => { if (e.key === 'Escape') close() }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [pos])
  const toggle = () => {
    if (pos) { setPos(null); return }
    const r = btnRef.current.getBoundingClientRect()
    // Open towards the side with more room, and never under the phone's bottom dock.
    const dock = window.innerWidth < 1024 ? 96 : 0
    const roomBelow = window.innerHeight - dock - r.bottom
    const below = roomBelow > 340 || roomBelow > r.top
    setPos({
      right: Math.max(8, window.innerWidth - r.right),
      maxHeight: Math.max(160, (below ? roomBelow : r.top) - 12),
      ...(below ? { top: r.bottom + 4 } : { bottom: window.innerHeight - r.top + 4 }),
    })
  }
  return (
    <>
      <button ref={btnRef} type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={!!pos} aria-label={label} title="More actions"
        className="inline-flex items-center justify-center w-9 h-9 flex-shrink-0 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800">
        {busy ? <span className="text-xs">…</span> : <MoreVertical className="w-4 h-4" />}
      </button>
      {pos && createPortal(
        <div role="menu" style={{ position: 'fixed', ...pos }} onMouseDown={(e) => e.stopPropagation()}
          className="rol-solid z-[90] w-60 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-xl">
          {items.map((it) => (
            <div key={it.label} className={it.className || ''}>
              {it.divider && <div className={`my-1 border-t border-slate-100 ${it.dividerClassName || ''}`} />}
              <button type="button" role="menuitem" disabled={it.disabled || busy}
                onClick={() => { setPos(null); it.onClick() }}
                className="w-full min-h-[40px] px-3 py-1.5 flex items-center gap-2.5 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:text-slate-300 disabled:hover:bg-transparent disabled:cursor-not-allowed">
                <span className={it.disabled ? 'text-slate-300' : 'text-[#1e3a5f]'}>{it.icon}</span>
                <span className="flex-1 min-w-0">
                  <span className="block font-semibold">{it.busy ? 'Preparing…' : it.label}</span>
                  {it.disabled && it.hint && <span className="block text-[11px] text-slate-400">{it.hint}</span>}
                </span>
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
}

/**
 * Application Form (view, download) and Exam Paper (view, download).
 * variant 'icons' (default): four icons. 'menu': one ⋮ menu, with `extraItems`
 * ({ label, icon, onClick, disabled?, hint?, busy? }) listed first.
 */
export default function BaptismRecordActions({ app: liveApp, name: nameProp, className = '', variant = 'icons', extraItems = [], canEdit = true }) {
  const [open, setOpen] = useState('') // '' | 'form' | 'exam'
  // Edit Application (Caring): the edit form in place of the sheet; after Save the
  // sheet + PDF use the saved values at once, until the live record catches up.
  const [editing, setEditing] = useState(false)
  const [patched, setPatched] = useState(null) // { for: liveApp, value }
  const [editNote, setEditNote] = useState('')
  const { app, guard, gate } = useIdNumberGate('baptism', patched?.for === liveApp ? patched.value : liveApp)
  const [autoCamera, setAutoCamera] = useState(false) // Retake Photo: the edit form opens with the camera
  const closeForm = () => { setOpen(''); setEditing(false); setEditNote(''); setAutoCamera(false) }
  const openEdit = (camera = false) => { setOpen('form'); setEditing(true); setEditNote(''); setAutoCamera(camera) }
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [keyDoc, setKeyDoc] = useState(undefined) // staff-only answer key, read on demand
  const name = nameProp || examApplicantName(app) || applicantFullName(app) || 'Applicant'
  const filled = formFilled(app)
  const paper = lastExamPaper(app)

  const keyAnswers = paper?.last.answerKey
    || (keyDoc?.answers && keyDoc.setKey === paper?.last.setKey ? keyDoc.answers : null)
  const stored = paper && Number.isFinite(paper.last.score) ? paper.last : null

  // One read of the staff-only key (first snapshot, then unsubscribe).
  const loadKey = () => {
    if (keyDoc !== undefined || !app?.id || paper?.last.answerKey) return Promise.resolve(keyDoc)
    return new Promise((resolve) => {
      let unsub = null; let done = false
      const finish = (k) => { if (done) return; done = true; setKeyDoc(k); resolve(k); if (unsub) unsub() }
      unsub = subscribeBaptismExamKey(app.id, finish, () => finish(null))
      if (done) unsub()
    })
  }

  const run = async (label, fn) => {
    setBusy(label); setError('')
    try { await fn() } catch (e) { console.error(`Baptism records (${label})`, e); setError('Could not create the PDF. Refresh the page and try again.') }
    setBusy('')
  }
  const downloadForm = () => guard((a) => run('form', () => downloadFormPdf(a, name)))
  const downloadExam = () => run('exam', async () => downloadBaptismExamPaper(await examPaperPdfData(app, name)))
  const viewExam = () => { setOpen('exam'); loadKey() }

  const formTip = filled ? '' : ' (not submitted yet)'
  const examTip = paper ? '' : ' (exam not submitted yet)'
  const btn = (label, icon, onClick, disabled, key) => (
    <button type="button" title={label} aria-label={`${label} — ${name}`} disabled={disabled || !!busy} onClick={onClick} className={ICON_BTN}>
      {busy === key ? <span className="text-xs">…</span> : icon}
    </button>
  )

  const modals = (
    <>
      {gate}
      {open === 'form' && filled && (
        <Shell title={`Baptism Application — ${name}`} onClose={editing ? () => setEditing(false) : closeForm}
          actions={editing ? null : (
            <>
              {canEdit && (
                <button type="button" disabled={!!busy} onClick={() => { setEditing(true); setEditNote('') }} className="min-h-[36px] px-3 rounded-lg bg-white text-[#1e3a5f] text-xs font-bold hover:bg-blue-50 disabled:opacity-60 inline-flex items-center gap-1.5">
                  <Pencil className="w-4 h-4" />Edit
                </button>
              )}
              <button type="button" disabled={!!busy} onClick={downloadForm} className="min-h-[36px] px-3 rounded-lg bg-white text-[#1e3a5f] text-xs font-bold hover:bg-blue-50 disabled:opacity-60 inline-flex items-center gap-1.5"><Download className="w-4 h-4" />{busy === 'form' ? 'Preparing…' : 'Download PDF'}</button>
            </>
          )}>
          {editing ? (
            <BaptismApplicationEditForm app={app} startCamera={autoCamera} onCancel={() => { setEditing(false); setAutoCamera(false) }}
              onSaved={(value, result) => { setPatched({ for: liveApp, value }); setEditing(false); setEditNote(baptismEditResultNote(result)) }} />
          ) : (
            <div className="py-4 flex flex-col items-center gap-3">
              {editNote && <p role="status" className="w-[794px] max-w-full rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">{editNote}</p>}
              <iframe title={`Application form — ${name}`} srcDoc={baptismFormHtml(app)} className="bg-white shadow w-[794px] max-w-full h-[1123px] border-0" />
            </div>
          )}
        </Shell>
      )}
      {open === 'exam' && paper && (
        <Shell title={`Exam Paper — ${name}`} onClose={() => setOpen('')}
          actions={<button type="button" disabled={!!busy} onClick={downloadExam} className="min-h-[36px] px-3 rounded-lg bg-white text-[#1e3a5f] text-xs font-bold hover:bg-blue-50 disabled:opacity-60 inline-flex items-center gap-1.5"><Download className="w-4 h-4" />{busy === 'exam' ? 'Preparing…' : 'Download PDF'}</button>}>
          <ExamSheet paper={buildExamPaper(app, name, keyAnswers)} />
        </Shell>
      )}
    </>
  )

  // 'panel': the expanded candidate row (Caring → Events, Baptism Service) — Application
  // Form and Exam Paper with their actions inline. Names only, never ids.
  if (variant === 'panel') {
    const pill = 'min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-bold text-[#1e3a5f] hover:bg-slate-50 disabled:text-slate-300 disabled:border-slate-200 disabled:cursor-not-allowed inline-flex items-center gap-1.5'
    const when = (d) => { const t = d ? new Date(d) : null; return t && !isNaN(t.getTime()) ? t.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '' }
    return (
      <div className={`grid gap-3 sm:grid-cols-2 ${className}`} onClick={(e) => e.stopPropagation()}>
        <section className="rounded-lg border border-slate-200 bg-white p-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Application Form</p>
          <p className="mt-0.5 text-sm text-slate-700">{filled ? `Submitted${when(app.submittedAt) ? ` ${when(app.submittedAt)}` : ''}` : app ? 'Link sent — not submitted yet' : 'No application linked'}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={!filled || !!busy} onClick={() => setOpen('form')} className={pill}><Eye className="w-4 h-4" />View</button>
            {canEdit && <button type="button" disabled={!filled || !!busy} onClick={() => openEdit(false)} className={pill}><Pencil className="w-4 h-4" />Edit Application</button>}
            {canEdit && <button type="button" disabled={!filled || !!busy} onClick={() => openEdit(true)} className={pill}><Camera className="w-4 h-4" />Retake Photo</button>}
            <button type="button" disabled={!filled || !!busy} onClick={downloadForm} className={pill}><Download className="w-4 h-4" />{busy === 'form' ? 'Preparing…' : 'Download PDF'}</button>
          </div>
        </section>
        <section className="rounded-lg border border-slate-200 bg-white p-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Exam Paper</p>
          <p className="mt-0.5 text-sm text-slate-700">
            {!paper ? 'Not taken yet'
              : stored ? <><b className="text-slate-900">{stored.score} / {stored.total}</b> · {stored.passed ? <span className="font-semibold text-emerald-700">Pass</span> : <span className="font-semibold text-amber-800">Below the pass mark</span>}</>
              : `Submitted${when(paper.last.at) ? ` ${when(paper.last.at)}` : ''} — score not released yet`}
            {app?.exam?.manualPass ? ' · Marked passed by Caring' : ''}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={!paper || !!busy} onClick={viewExam} className={pill}><Eye className="w-4 h-4" />View</button>
            <button type="button" disabled={!paper || !!busy} onClick={downloadExam} className={pill}><Download className="w-4 h-4" />{busy === 'exam' ? 'Preparing…' : 'Download PDF'}</button>
          </div>
        </section>
        {error && <p className="sm:col-span-2 text-[11px] text-red-600">{error}</p>}
        {modals}
      </div>
    )
  }

  if (variant === 'menu') {
    const items = [
      ...extraItems,
      { label: 'Application Form', icon: <Eye className="w-4 h-4" />, onClick: () => setOpen('form'), disabled: !filled, hint: filled ? '' : 'Not submitted yet', divider: extraItems.length > 0 },
      ...(canEdit ? [{ label: 'Edit Application', icon: <Pencil className="w-4 h-4" />, onClick: () => openEdit(false), disabled: !filled, hint: filled ? '' : 'Not submitted yet' }] : []),
      { label: 'Exam Paper', icon: <Eye className="w-4 h-4" />, onClick: viewExam, disabled: !paper, hint: paper ? '' : 'Exam not submitted yet', divider: true },
    ]
    return (
      <span className={`inline-flex items-center gap-2 ${className}`} onClick={(e) => e.stopPropagation()}>
        <RowMenu label={`Actions for ${name}`} items={items} busy={!!busy} />
        {error && <span className="text-[11px] text-red-600">{error}</span>}
        {modals}
      </span>
    )
  }

  return (
    <span className={`inline-flex items-center gap-2 ${className}`} onClick={(e) => e.stopPropagation()}>
      <span className="inline-flex items-center rounded-lg border border-slate-200 bg-white" title="Application Form">
        <FileText className="w-3.5 h-3.5 text-slate-400 ml-1.5" aria-hidden="true" />
        {btn(`View application form${formTip}`, <Eye className="w-4 h-4" />, () => setOpen('form'), !filled)}
      </span>
      <span className="inline-flex items-center rounded-lg border border-slate-200 bg-white" title="Exam Paper">
        <ClipboardCheck className="w-3.5 h-3.5 text-slate-400 ml-1.5" aria-hidden="true" />
        {btn(`View exam paper${examTip}`, <Eye className="w-4 h-4" />, viewExam, !paper)}
      </span>
      {error && <span className="text-[11px] text-red-600">{error}</span>}
      {modals}
    </span>
  )
}
