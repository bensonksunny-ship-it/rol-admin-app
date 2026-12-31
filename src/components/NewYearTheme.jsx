import { useEffect, useRef, useState } from 'react'
import { Sparkles, X } from 'lucide-react'
import { newYearGreeting } from '../utils/newYearTheme'

// New Year app theme (Dec 2026, user's call: New Year events get this instead of
// Christmas; gold, modern): gold fireworks over the whole window, every few seconds
// one whose sparks form the new year in lights, twinkle and fall. A dark-and-gold card
// in the top-left corner rolls from the old year to the new one, then blinks, with a
// live countdown. Rendered by ChristmasTheme, which reads settings/app_theme.
// Everything except the two small buttons is click-through. Blinking stays near once a
// second and nothing flashes the full screen (safe for photosensitive users);
// reduced-motion users get a still card and no fireworks.

const FX_KEY = 'rol_newyear_fx'
const HIDE_KEY = 'rol_newyear_hidden'
const GOLDS = ['202,138,4', '234,179,8', '245,158,11', '180,120,10', '251,191,36']
const pick = (list) => list[Math.floor(Math.random() * list.length)]

/** Points that spell the year, centred on 0,0, for the "year in lights" firework. */
function yearPoints(year, width) {
  const cv = document.createElement('canvas')
  const size = Math.round(width / 2.5)
  cv.width = Math.ceil(width); cv.height = Math.ceil(size * 1.1)
  const ctx = cv.getContext('2d', { willReadFrequently: true })
  ctx.font = `900 ${size}px system-ui, sans-serif`
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText(String(year), cv.width / 2, cv.height / 2, cv.width)
  const { data } = ctx.getImageData(0, 0, cv.width, cv.height)
  const step = Math.max(5, Math.round(width / 58))
  const out = []
  for (let y = 0; y < cv.height; y += step) {
    for (let x = 0; x < cv.width; x += step) {
      if (data[(y * cv.width + x) * 4 + 3] > 128) out.push([x - cv.width / 2, y - cv.height / 2])
    }
  }
  return out
}

function FireworksCanvas({ year }) {
  const ref = useRef(null)
  useEffect(() => {
    const cv = ref.current
    if (!cv) return undefined
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined
    const ctx = cv.getContext('2d')
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    let w = 0, h = 0, raf = 0, last = 0, clock = 0, nextShot = 0.3, nextYear = 1.2
    let rockets = [], sparks = [], lights = [], dust = [], points = []

    const resize = () => {
      w = window.innerWidth; h = window.innerHeight
      cv.width = w * dpr; cv.height = h * dpr
      cv.style.width = `${w}px`; cv.style.height = `${h}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.lineCap = 'round'
      points = yearPoints(year, Math.min(w * 0.72, 460))
      const n = Math.round(Math.min(40, Math.max(14, (w * h) / 32000)))
      dust = Array.from({ length: n }, () => ({
        x: Math.random() * w, y: Math.random() * h, r: 0.8 + Math.random() * 1.8,
        v: 6 + Math.random() * 14, ph: Math.random() * 6.28, c: pick(GOLDS),
      }))
    }
    const launch = (spellYear) => {
      const half = Math.min(w * 0.36, 230)
      const x = spellYear ? half + 12 + Math.random() * Math.max(0, w - 2 * half - 24) : w * (0.12 + Math.random() * 0.76)
      const y = h * (spellYear ? 0.3 + Math.random() * 0.25 : 0.12 + Math.random() * 0.4)
      rockets.push({ x, y: h + 10, ty: y, v: (h - y) / 0.9, spellYear })
    }
    const burst = (r) => {
      if (r.spellYear) {
        for (const [tx, ty] of points) lights.push({ ox: r.x, oy: r.y, tx: r.x + tx, ty: r.y + ty, t: 0, ph: Math.random() * 6.28, c: pick(GOLDS), dx: (Math.random() - 0.5) * 50 })
        return
      }
      const n = 46, speed = 110 + Math.random() * 90, ring = Math.random() < 0.35, color = pick(GOLDS)
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 6.283 + Math.random() * 0.08
        const v = speed * (ring ? 1 : 0.35 + Math.random() * 0.75)
        sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, fade: 0.5 + Math.random() * 0.3, c: Math.random() < 0.7 ? color : pick(GOLDS) })
      }
    }
    const tick = (ts) => {
      const dt = Math.min(0.05, last ? (ts - last) / 1000 : 0.016)
      last = ts; clock += dt
      if (clock >= nextShot) { launch(false); nextShot = clock + 1.5 + Math.random() * 1.8 }
      if (clock >= nextYear) { launch(true); nextYear = clock + 10 }
      ctx.clearRect(0, 0, w, h)

      for (const d of dust) {
        d.y -= d.v * dt; d.ph += dt * 2
        if (d.y < -5) { d.y = h + 5; d.x = Math.random() * w }
        ctx.fillStyle = `rgba(${d.c},${0.2 + 0.35 * (0.5 + 0.5 * Math.sin(d.ph))})`
        ctx.beginPath(); ctx.arc(d.x + Math.sin(d.ph * 0.5) * 8, d.y, d.r, 0, 6.283); ctx.fill()
      }

      rockets = rockets.filter((r) => {
        r.y -= r.v * dt
        const tail = ctx.createLinearGradient(r.x, r.y, r.x, r.y + 46)
        tail.addColorStop(0, 'rgba(217,119,6,0.85)'); tail.addColorStop(1, 'rgba(251,191,36,0)')
        ctx.strokeStyle = tail; ctx.lineWidth = 2.4
        ctx.beginPath(); ctx.moveTo(r.x, r.y); ctx.lineTo(r.x, r.y + 46); ctx.stroke()
        if (r.y > r.ty) return true
        burst(r)
        return false
      })

      const drag = Math.pow(0.28, dt)
      sparks = sparks.filter((p) => {
        p.vx *= drag; p.vy = p.vy * drag + 55 * dt
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= p.fade * dt
        if (p.life <= 0) return false
        ctx.strokeStyle = `rgba(${p.c},${Math.min(0.9, p.life * 1.3)})`
        ctx.lineWidth = 0.8 + p.life * 1.6
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.09, p.y - p.vy * 0.09); ctx.stroke()
        return true
      })

      // The year in lights: fly out into place (1 s), twinkle (3 s), then fall away.
      lights = lights.filter((p) => {
        p.t += dt
        if (p.t > 5.4) return false
        const k = 1 - Math.pow(1 - Math.min(1, p.t), 3)
        const drop = Math.max(0, p.t - 4)
        const x = p.ox + (p.tx - p.ox) * k + p.dx * drop
        const y = p.oy + (p.ty - p.oy) * k + 70 * drop * drop
        const a = drop ? Math.max(0, 1 - drop / 1.4) : 1
        ctx.fillStyle = `rgba(${p.c},${a * (0.55 + 0.4 * Math.sin(p.ph + p.t * 6))})`
        ctx.beginPath(); ctx.arc(x, y, 2.1, 0, 6.283); ctx.fill()
        return true
      })
      raf = requestAnimationFrame(tick)
    }
    const onVis = () => {
      cancelAnimationFrame(raf)
      last = 0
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
  }, [year])
  return <canvas ref={ref} className="xmas-snow" aria-hidden="true" />
}

/** Digits for one reel: the old digit, a full spin, then the new digit. */
function reel(from, to) {
  const out = [from]
  let d = from
  do { d = (d + 1) % 10; out.push(d) } while (out.length < 11 || d !== to)
  return out
}

function YearSign({ year }) {
  const to = String(year).split('').map(Number)
  const from = String(year - 1).split('').map(Number)
  return (
    <div className="ny-digits" role="img" aria-label={`Year ${year}`}>
      {to.map((d, i) => {
        const strip = reel(from[i], d)
        return (
          <span key={i} className="ny-window" aria-hidden="true">
            <span className="ny-strip" style={{ '--ny-end': `${-(strip.length - 1)}em`, animationDelay: `${0.8 + i * 0.25}s` }}>
              {strip.map((n, j) => <span key={j}>{n}</span>)}
            </span>
          </span>
        )
      })}
    </div>
  )
}

/** @param {{ year: number, variant?: 'app' | 'login' }} props */
export default function NewYearTheme({ year, variant = 'app' }) {
  const login = variant === 'login'
  const [fxOn, setFxOn] = useState(() => {
    try { return localStorage.getItem(FX_KEY) !== 'off' } catch { return true }
  })
  const [hidden, setHidden] = useState(() => {
    try { return sessionStorage.getItem(HIDE_KEY) === '1' } catch { return false }
  })
  const [now, setNow] = useState(() => new Date())
  const greeting = newYearGreeting(year, now)

  // The countdown ticks until midnight; the sign then rolls again (its key changes).
  useEffect(() => {
    if (greeting.arrived) return undefined
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [greeting.arrived])

  const toggleFx = () => {
    const next = !fxOn
    setFxOn(next)
    try { localStorage.setItem(FX_KEY, next ? 'on' : 'off') } catch { /* private mode */ }
  }
  const hide = () => {
    setHidden(true)
    try { sessionStorage.setItem(HIDE_KEY, '1') } catch { /* private mode */ }
  }
  const corner = login
    ? 'left-2 top-2 sm:left-6 sm:top-4'
    : 'left-1 top-[calc(3.25rem_+_env(safe-area-inset-top,24px))] lg:left-[4.5rem] lg:top-2'

  return (
    <>
      {fxOn && <FireworksCanvas year={year} />}
      {fxOn && (login || !hidden) && (
        <div className={`fixed z-[48] ${corner} pointer-events-none ${login ? 'text-4xl sm:text-6xl' : 'text-3xl sm:text-[2.6rem]'}`}>
          <div className="ny-card relative w-max text-center">
            <div className="ny-hello">Happy New Year</div>
            <YearSign key={greeting.arrived ? 'new' : 'countdown'} year={year} />
            {greeting.clock ? (
              <div className="ny-clock" aria-label={`${greeting.clock.join(':')} to go`}>
                {['hrs', 'min', 'sec'].map((unit, i) => (
                  <span key={unit}><b>{greeting.clock[i]}</b><i>{unit}</i></span>
                ))}
              </div>
            ) : <div className="ny-sub">{greeting.sub}</div>}
            {!login && (
              <button type="button" onClick={hide} aria-label="Hide New Year sign"
                className="pointer-events-auto absolute -top-2 -right-2 w-6 h-6 rounded-full bg-white border border-slate-200 shadow text-slate-500 hover:text-slate-800 flex items-center justify-center">
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      )}
      <button type="button" onClick={toggleFx}
        title={fxOn ? 'Pause New Year theme (this device)' : 'Play New Year theme'}
        aria-label={fxOn ? 'Pause New Year animations' : 'Play New Year animations'}
        aria-pressed={!fxOn}
        className={`fixed z-[45] left-3 ${login ? 'bottom-3' : 'bottom-[calc(7.75rem_+_env(safe-area-inset-bottom,0px))] lg:bottom-4'} w-8 h-8 rounded-full bg-white/85 border border-amber-300 shadow-sm flex items-center justify-center text-amber-600 opacity-70 hover:opacity-100 backdrop-blur-sm`}>
        <Sparkles size={15} className={fxOn ? '' : 'opacity-40'} />
        {!fxOn && <span className="absolute w-5 h-[2px] bg-amber-600 rotate-45 rounded" aria-hidden="true" />}
      </button>
    </>
  )
}
