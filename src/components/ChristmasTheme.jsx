import { useEffect, useState } from 'react'
import { Snowflake } from 'lucide-react'
import { subscribeAppTheme, christmasThemeLive } from '../services/firestore'

// Christmas app theme (Dec 2026): while a published Christmas event has the theme
// on (settings/app_theme, written from Event Management), every signed-in page
// gets a festive garland strip and crimson / evergreen / gold accents (index.css →
// html.xmas-theme), light snowfall and a Santa sleigh that glides across the top
// now and then. The effects are pointer-events: none and sit under modals; the
// small snowflake button pauses them on this device only. Reduced-motion users
// get the accents without the animation.

const FX_KEY = 'rol_xmas_fx'
// Deterministic "random" per flake so renders stay pure.
const rnd = (i, salt) => {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453
  return x - Math.floor(x)
}
const FLAKES = Array.from({ length: 32 }, (_, i) => ({
  left: `${(rnd(i, 1) * 100).toFixed(2)}%`,
  size: 4 + Math.round(rnd(i, 2) * 6),
  dur: 9 + rnd(i, 3) * 10,
  delay: -rnd(i, 4) * 18,
  drift: `${Math.round((rnd(i, 5) - 0.5) * 80)}px`,
  opacity: 0.45 + rnd(i, 6) * 0.45,
  mobile: i < 18,
}))

export default function ChristmasTheme() {
  const [theme, setTheme] = useState(null)
  const [fxOn, setFxOn] = useState(() => {
    try { return localStorage.getItem(FX_KEY) !== 'off' } catch { return true }
  })

  useEffect(() => subscribeAppTheme((t) => setTheme(t?.christmas || null)), [])
  const live = christmasThemeLive(theme)

  useEffect(() => {
    const el = document.documentElement
    el.classList.toggle('xmas-theme', live)
    return () => el.classList.remove('xmas-theme')
  }, [live])

  if (!live) return null
  const toggleFx = () => {
    const next = !fxOn
    setFxOn(next)
    try { localStorage.setItem(FX_KEY, next ? 'on' : 'off') } catch { /* private mode */ }
  }

  return (
    <>
      <div className="xmas-garland" aria-hidden="true" />
      {fxOn && (
        <div className="xmas-fx" aria-hidden="true">
          {FLAKES.map((f, i) => (
            <span key={i} className={`xmas-flake ${f.mobile ? '' : 'hidden sm:block'}`}
              style={{ left: f.left, width: f.size, height: f.size, opacity: f.opacity, animationDuration: `${f.dur}s`, animationDelay: `${f.delay}s`, '--xmas-drift': f.drift }} />
          ))}
          <div className="xmas-santa">
            <span className="xmas-santa-bob">🦌🦌🛷🎅</span>
          </div>
        </div>
      )}
      <button type="button" onClick={toggleFx}
        title={fxOn ? 'Pause snow & Santa (this device)' : 'Play snow & Santa'}
        aria-label={fxOn ? 'Pause Christmas animations' : 'Play Christmas animations'}
        aria-pressed={!fxOn}
        className="fixed z-[45] left-3 bottom-[calc(7.75rem_+_env(safe-area-inset-bottom,0px))] lg:bottom-4 w-8 h-8 rounded-full bg-white/80 border border-red-200 shadow-sm flex items-center justify-center text-red-600 opacity-70 hover:opacity-100 backdrop-blur-sm">
        <Snowflake size={15} className={fxOn ? '' : 'opacity-40'} />
        {!fxOn && <span className="absolute w-5 h-[2px] bg-red-600 rotate-45 rounded" aria-hidden="true" />}
      </button>
    </>
  )
}
