import { useEffect, useRef, useState } from 'react'
import { Snowflake, X } from 'lucide-react'
import { subscribeAppTheme, christmasThemeLive } from '../services/firestore'
import { newYearThemeLive } from '../utils/newYearTheme'
import NewYearTheme from './NewYearTheme'

// Christmas app theme (Dec 2026): while a published Christmas event has the theme
// on (settings/app_theme, written from Event Management), the login page and every
// signed-in page get full-window snowfall (one canvas) and Santa standing in the
// top-left corner (under the phone header / beside the desktop
// icon rail), waving with a greeting bubble; he is click-through so he never blocks the page. It runs until 25 December
// (christmasThemeLive). Snow is pointer-events: none and sits under modals; the
// small snowflake button pauses snow + Santa on this device; ✕ on the bubble
// tucks Santa away for this browser session. Reduced-motion users get Santa
// standing still and no snow. A live New Year theme (settings/app_theme.newYear)
// takes over from Christmas: see NewYearTheme.

const FX_KEY = 'rol_xmas_fx'
const SANTA_KEY = 'rol_xmas_santa_hidden'

function greetingFor(d, variant) {
  const days = Math.round((new Date(d.getFullYear(), 11, 25) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000)
  const count = days === 0 ? 'Today is Christmas! Isaiah 9:6'
    : days === 1 ? 'Christmas Eve, one more sleep!'
      : days > 1 && days <= 30 ? `${days} days to Christmas` : 'Joy to the world!'
  return variant === 'login'
    ? { title: 'Ho ho ho! Welcome!', sub: `Merry Christmas from River of Life. ${count}` }
    : { title: 'Ho ho ho! Merry Christmas!', sub: count }
}

/* Full-window snowfall on one canvas: soft round flakes in three depths that
   drift with a slowly changing wind. Pauses while the tab is hidden. */
function SnowCanvas() {
  const ref = useRef(null)
  useEffect(() => {
    const cv = ref.current
    if (!cv) return undefined
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined
    const ctx = cv.getContext('2d')
    let w = 0, h = 0, raf = 0, flakes = [], t = 0
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const make = (y) => {
      const z = Math.random() // depth: 0 far → 1 near
      return {
        x: Math.random() * w, y: y ?? Math.random() * h,
        r: 1 + z * z * 4.2, vy: 0.35 + z * 1.25, z,
        ph: Math.random() * Math.PI * 2, amp: 0.3 + Math.random() * 0.9,
        a: 0.75 + z * 0.25,
      }
    }
    const resize = () => {
      w = window.innerWidth; h = window.innerHeight
      cv.width = w * dpr; cv.height = h * dpr
      cv.style.width = `${w}px`; cv.style.height = `${h}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const n = Math.round(Math.min(220, Math.max(70, (w * h) / 7000)))
      while (flakes.length < n) flakes.push(make())
      flakes.length = n
    }
    const tick = () => {
      t += 0.004
      const wind = Math.sin(t) * 0.6 + Math.sin(t * 2.7) * 0.25
      ctx.clearRect(0, 0, w, h)
      for (const f of flakes) {
        f.ph += 0.012 + f.z * 0.01
        f.y += f.vy
        f.x += wind * (0.4 + f.z) + Math.sin(f.ph) * f.amp * 0.5
        if (f.y - f.r > h) Object.assign(f, make(-6))
        if (f.x > w + 8) f.x = -8
        else if (f.x < -8) f.x = w + 8
        ctx.beginPath()
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(214,232,252,${f.a})`
        ctx.fill()
        // Icy blue with a soft rim so the flakes read on white pages.
        ctx.lineWidth = 0.8
        ctx.strokeStyle = `rgba(96,130,180,${0.3 + f.z * 0.3})`
        ctx.stroke()
      }
      raf = requestAnimationFrame(tick)
    }
    const onVis = () => {
      cancelAnimationFrame(raf)
      if (!document.hidden) raf = requestAnimationFrame(tick)
    }
    resize()
    raf = requestAnimationFrame(tick)
    window.addEventListener('resize', resize)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])
  return <canvas ref={ref} className="xmas-snow" aria-hidden="true" />
}

/* Santa standing, right hand waving. Plain SVG so it stays crisp at any size. */
function SantaFigure() {
  return (
    <svg viewBox="0 0 140 200" className="xmas-santa-svg" aria-hidden="true">
      <ellipse cx="70" cy="192" rx="40" ry="6" fill="rgba(15,23,42,0.18)" />
      {/* legs + boots */}
      <rect x="49" y="150" width="16" height="30" rx="3" fill="#b91c1c" />
      <rect x="75" y="150" width="16" height="30" rx="3" fill="#b91c1c" />
      <rect x="42" y="176" width="25" height="13" rx="6" fill="#111827" />
      <rect x="73" y="176" width="25" height="13" rx="6" fill="#111827" />
      {/* left arm, resting */}
      <path d="M47 86 C36 98 33 116 37 130 L47 129 C45 116 47 104 53 95 Z" fill="#c62828" />
      <rect x="34" y="124" width="15" height="7" rx="3.5" fill="#fff" />
      <circle cx="41" cy="135" r="6.5" fill="#14532d" />
      {/* coat */}
      <path d="M46 84 C39 102 36 128 38 152 L102 152 C104 128 101 102 94 84 C86 77 54 77 46 84 Z" fill="#d32f2f" />
      <rect x="66" y="92" width="8" height="58" fill="#fff" />
      <rect x="35" y="146" width="70" height="11" rx="5.5" fill="#fff" />
      <rect x="38" y="120" width="64" height="9" fill="#1f2937" />
      <rect x="62" y="118" width="16" height="13" rx="2" fill="none" stroke="#eab308" strokeWidth="3" />
      {/* right arm, waving */}
      <g className="xmas-santa-wave">
        <path d="M89 88 C104 82 116 72 121 60 L113 56 C108 67 99 75 86 80 Z" fill="#c62828" />
        <rect x="110" y="53" width="15" height="7" rx="3.5" fill="#fff" transform="rotate(-28 117 56)" />
        <circle cx="122" cy="48" r="7.5" fill="#14532d" />
      </g>
      {/* beard + face */}
      <circle cx="70" cy="56" r="18" fill="#f9c9a3" />
      <path d="M50 58 C48 88 60 100 70 100 C80 100 92 88 90 58 C84 67 77 69 70 69 C63 69 56 67 50 58 Z" fill="#fff" />
      <circle cx="58" cy="60" r="4" fill="#f87171" opacity="0.5" />
      <circle cx="82" cy="60" r="4" fill="#f87171" opacity="0.5" />
      <ellipse cx="64" cy="67" rx="7.5" ry="3.8" fill="#fff" />
      <ellipse cx="76" cy="67" rx="7.5" ry="3.8" fill="#fff" />
      <circle cx="70" cy="62" r="3.6" fill="#e8907a" />
      <g className="xmas-santa-eyes">
        <circle cx="63" cy="54" r="2" fill="#1f2937" />
        <circle cx="77" cy="54" r="2" fill="#1f2937" />
      </g>
      {/* hat */}
      <path d="M92 42 C91 16 64 4 40 18 C34 22 30 28 29 34 L37 35 C41 28 47 26 52 28 C47 32 46 37 47 42 Z" fill="#d32f2f" />
      <rect x="45" y="36" width="51" height="11" rx="5.5" fill="#fff" />
      <circle cx="32" cy="36" r="6.5" fill="#fff" />
    </svg>
  )
}

/**
 * @param {{ variant?: 'app' | 'login' }} props
 */
export default function ChristmasTheme({ variant = 'app' }) {
  const [theme, setTheme] = useState(null)
  const [newYear, setNewYear] = useState(null)
  const [fxOn, setFxOn] = useState(() => {
    try { return localStorage.getItem(FX_KEY) !== 'off' } catch { return true }
  })
  const [santaHidden, setSantaHidden] = useState(() => {
    try { return sessionStorage.getItem(SANTA_KEY) === '1' } catch { return false }
  })
  const [bubble, setBubble] = useState(true)
  const [now] = useState(() => new Date())

  useEffect(() => subscribeAppTheme((t) => { setTheme(t?.christmas || null); setNewYear(t?.newYear || null) }), [])
  const newYearLive = newYearThemeLive(newYear)
  const live = !newYearLive && christmasThemeLive(theme)

  useEffect(() => {
    const el = document.documentElement
    el.classList.toggle('xmas-theme', live)
    return () => el.classList.remove('xmas-theme')
  }, [live])

  // The bubble shows on arrival, then tucks away (each page load greets again).
  useEffect(() => {
    if (!live || !bubble || variant === 'login') return undefined
    const t = setTimeout(() => setBubble(false), 12000)
    return () => clearTimeout(t)
  }, [live, bubble, variant])

  if (newYearLive) return <NewYearTheme year={Number(newYear.year)} variant={variant} />
  if (!live) return null
  const toggleFx = () => {
    const next = !fxOn
    setFxOn(next)
    try { localStorage.setItem(FX_KEY, next ? 'on' : 'off') } catch { /* private mode */ }
  }
  const hideSanta = () => {
    setSantaHidden(true)
    try { sessionStorage.setItem(SANTA_KEY, '1') } catch { /* private mode */ }
  }
  const showSanta = fxOn && (variant === 'login' || !santaHidden)
  const greeting = greetingFor(now, variant)
  const corner = variant === 'login'
    ? 'left-2 top-2 sm:left-6 sm:top-4'
    // Just under the phone header (menu button) and right of the desktop icon rail.
    : 'left-1 top-[calc(3.25rem_+_env(safe-area-inset-top,24px))] lg:left-[4.5rem] lg:top-2'

  return (
    <>
      {fxOn && <SnowCanvas />}
      {showSanta && (
        <div className={`xmas-santa-wrap fixed z-[48] ${corner} pointer-events-none`}>
          {bubble && (
            <div role="status" className="xmas-bubble pointer-events-auto absolute left-[94%] top-[14%] w-max max-w-[12.5rem] rounded-2xl rounded-tl-sm border-2 border-red-200 bg-white px-3 py-2 shadow-lg">
              {variant !== 'login' && (
                <button type="button" onClick={hideSanta} aria-label="Hide Santa"
                  className="absolute -top-2.5 -right-2.5 w-6 h-6 rounded-full bg-white border border-slate-200 shadow text-slate-500 hover:text-slate-800 flex items-center justify-center">
                  <X size={12} />
                </button>
              )}
              <div className="text-sm font-extrabold text-red-700 leading-tight">{greeting.title}</div>
              <div className="text-[11px] text-emerald-800 mt-0.5 leading-snug">{greeting.sub}</div>
            </div>
          )}
          <div aria-hidden="true"
            className={`xmas-santa-btn ${variant === 'login' ? 'w-24 sm:w-36' : 'w-[4.5rem] sm:w-28'}`}>
            <SantaFigure />
          </div>
        </div>
      )}
      <button type="button" onClick={toggleFx}
        title={fxOn ? 'Pause snow & Santa (this device)' : 'Play snow & Santa'}
        aria-label={fxOn ? 'Pause Christmas animations' : 'Play Christmas animations'}
        aria-pressed={!fxOn}
        className={`fixed z-[45] left-3 ${variant === 'login' ? 'bottom-3' : 'bottom-[calc(7.75rem_+_env(safe-area-inset-bottom,0px))] lg:bottom-4'} w-8 h-8 rounded-full bg-white/85 border border-red-200 shadow-sm flex items-center justify-center text-red-600 opacity-70 hover:opacity-100 backdrop-blur-sm`}>
        <Snowflake size={15} className={fxOn ? '' : 'opacity-40'} />
        {!fxOn && <span className="absolute w-5 h-[2px] bg-red-600 rotate-45 rounded" aria-hidden="true" />}
      </button>
    </>
  )
}
