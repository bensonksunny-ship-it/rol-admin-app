import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Camera, Upload, RotateCcw, SwitchCamera } from 'lucide-react'

// Same size / quality as the public application form stores (BaptismApply).
const MAX_SIDE = 480
const QUALITY = 0.8
// The A4 sheet's photo box is 30 × 36 mm — captures are cropped to that portrait shape.
const RATIO = 30 / 36

/** Draw `source` (image / video frame) into a JPEG data URL, optionally centre-cropped to RATIO. */
function toDataUrl(source, sw, sh, crop) {
  let sx = 0; let sy = 0; let w = sw; let h = sh
  if (crop) {
    if (sw / sh > RATIO) { w = Math.round(sh * RATIO); sx = Math.round((sw - w) / 2) }
    else { h = Math.round(sw / RATIO); sy = Math.round((sh - h) / 2) }
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h))
  const c = document.createElement('canvas')
  c.width = Math.round(w * scale); c.height = Math.round(h * scale)
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height)
  ctx.drawImage(source, sx, sy, w, h, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', QUALITY)
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => { URL.revokeObjectURL(url); resolve(toDataUrl(img, img.naturalWidth, img.naturalHeight, false)) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read the image')) }
    img.src = url
  })
}

/**
 * Live camera with Capture / Cancel. Opens the back camera (staff photograph the
 * candidate); Switch Camera flips to the front one and back. A device with a single
 * camera just uses that one.
 */
function CameraCapture({ onCapture, onCancel, onUnavailable }) {
  const videoRef = useRef(null)
  const [facing, setFacing] = useState('environment') // 'environment' = back, 'user' = front
  const [canSwitch, setCanSwitch] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let stream = null
    let live = true
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false })
      .then((s) => {
        if (!live) { s.getTracks().forEach((t) => t.stop()); return }
        stream = s
        const v = videoRef.current
        if (v) { v.srcObject = s; v.play().catch(() => {}) }
        // Camera names / count are only listed once access is granted.
        navigator.mediaDevices.enumerateDevices?.()
          .then((list) => { if (live) setCanSwitch(list.filter((d) => d.kind === 'videoinput').length > 1) })
          .catch(() => {})
      })
      .catch((e) => {
        console.warn('Camera', e)
        if (live) setError(e?.name === 'NotAllowedError' ? 'Camera access was blocked. Allow the camera for this site, or use Upload Photo.' : 'No camera is available. Use Upload Photo instead.')
      })
    return () => { live = false; if (stream) stream.getTracks().forEach((t) => t.stop()) }
  }, [facing])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  const capture = () => {
    const v = videoRef.current
    if (!v || !v.videoWidth) return
    onCapture(toDataUrl(v, v.videoWidth, v.videoHeight, true))
  }

  return createPortal(
    <div className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4" onClick={(e) => e.stopPropagation()}>
      <div role="dialog" aria-modal="true" aria-label="Retake photo" className="w-full max-w-md rounded-2xl bg-white overflow-hidden shadow-2xl">
        <div className="bg-[#1e3a5f] px-4 py-2.5 text-sm font-bold text-white">Retake Photo</div>
        <div className="relative bg-black aspect-[5/6]">
          {/* Front camera: mirrored like a mirror while framing. The captured photo is never mirrored. */}
          <video ref={videoRef} playsInline muted onLoadedMetadata={() => setReady(true)} className={`absolute inset-0 w-full h-full object-cover ${facing === 'user' ? '-scale-x-100' : ''}`} />
          {!ready && !error && <p className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Starting the camera…</p>}
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="text-sm text-white">{error}</p>
              <button type="button" onClick={onUnavailable} className="min-h-[40px] px-4 rounded-xl bg-white text-sm font-bold text-[#1e3a5f]">Upload Photo</button>
            </div>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 px-4 py-3">
          {canSwitch && !error && (
            <button type="button" onClick={() => { setReady(false); setError(''); setFacing((f) => (f === 'user' ? 'environment' : 'user')) }}
              className="mr-auto min-h-[40px] px-3 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5">
              <SwitchCamera className="w-4 h-4" />{facing === 'user' ? 'Back Camera' : 'Front Camera'}
            </button>
          )}
          <button type="button" onClick={onCancel} className="min-h-[40px] px-4 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="button" disabled={!ready || !!error} onClick={capture}
            className="min-h-[40px] px-4 rounded-xl bg-[#1e3a5f] text-sm font-bold text-white hover:bg-[#16304f] disabled:opacity-50 inline-flex items-center gap-1.5">
            <Camera className="w-4 h-4" />Capture
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * Candidate photo in the application edit form: thumbnail (the A4 sheet's portrait box)
 * with Retake Photo (live camera) and Upload Photo (JPG / PNG), and Restore original
 * while a replacement is unsaved. `value` = data URL shown; `original` = the saved one.
 */
export default function ApplicationPhotoField({ value, original, onChange, name, startCamera = false }) {
  const hasCamera = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
  const [camera, setCamera] = useState(() => startCamera && hasCamera) // "Retake Photo" from the row opens straight to the camera
  const [error, setError] = useState('')
  const fileRef = useRef(null)

  const pick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!/^image\/(jpeg|png)$/.test(file.type)) { setError('Choose a JPG or PNG image.'); return }
    setError('')
    try { onChange(await fileToDataUrl(file)) } catch { setError('Could not read that image. Try another file.') }
  }
  const retake = () => {
    setError('')
    if (hasCamera) setCamera(true)
    else fileRef.current?.click() // no camera API: the picker (phones offer the camera there)
  }

  return (
    <div className="flex items-start gap-4">
      <div className="w-[30mm] h-[36mm] max-w-[96px] max-h-[116px] shrink-0 border-[1.5px] border-dashed border-slate-400 bg-slate-50 flex items-center justify-center overflow-hidden">
        {value ? <img src={value} alt={`Photo of ${name || 'the candidate'}`} className="w-full h-full object-cover" /> : <span className="text-[10px] text-slate-400">Photo</span>}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Photograph</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={retake}
            className="min-h-[38px] px-3 rounded-lg border-2 border-[#1e3a5f] text-[#1e3a5f] text-xs font-bold hover:bg-slate-50 inline-flex items-center gap-1.5">
            <Camera className="w-4 h-4" />Retake Photo
          </button>
          <button type="button" onClick={() => { setError(''); fileRef.current?.click() }}
            className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-50 inline-flex items-center gap-1.5">
            <Upload className="w-4 h-4" />Upload Photo
          </button>
          {value !== original && (
            <button type="button" onClick={() => { setError(''); onChange(original) }}
              className="min-h-[38px] px-3 rounded-lg text-slate-600 text-xs font-semibold hover:bg-slate-100 inline-flex items-center gap-1.5">
              <RotateCcw className="w-4 h-4" />Restore original
            </button>
          )}
        </div>
        {value !== original && <p className="text-[11px] font-semibold text-amber-700">New photo — saved with Save Changes.</p>}
        {error && <p role="alert" className="text-[11px] font-semibold text-red-600">{error}</p>}
        <input ref={fileRef} type="file" accept="image/jpeg,image/png" capture={hasCamera ? undefined : 'environment'} onChange={pick} className="hidden" />
      </div>
      {camera && (
        <CameraCapture
          onCapture={(url) => { setCamera(false); onChange(url) }}
          onCancel={() => setCamera(false)}
          onUnavailable={() => { setCamera(false); fileRef.current?.click() }}
        />
      )}
    </div>
  )
}
