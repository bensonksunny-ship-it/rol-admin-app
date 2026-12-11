import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { prefetchLiveControl, prefetchProgram } from '../utils/sundayCache'
import { ListOrdered, Radio, Sun } from 'lucide-react'
import SundayReport from './SundayReport'
import SundayProgram from './SundayProgram'
import { useAuth } from '../context/AuthContext'
import BackButton from '../components/BackButton'
import PageAccessBar from '../components/access/PageAccessBar'

// Warm a sub-tab's data before it's opened, so switching paints from the cache.
const PREFETCH = {
  livecontrol: (date) => prefetchLiveControl(date),
  program: () => prefetchProgram(),
}

function SubTabBar({ active, onChange, onPrefetch }) {
  const tabs = [
    { id: 'livecontrol', label: 'Live Control', Icon: Radio },
    { id: 'program', label: 'Program', Icon: ListOrdered },
  ]
  return (
    <div>
      <div className="inline-flex gap-0.5 p-0.5 rounded-xl bg-white/80 backdrop-blur border border-indigo-100 shadow-sm">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onChange(t.id)}
            onMouseEnter={() => onPrefetch(t.id)}
            onFocus={() => onPrefetch(t.id)}
            onTouchStart={() => onPrefetch(t.id)}
            className={`flex items-center gap-1 px-3 py-1 rounded-lg text-xs sm:text-[13px] font-semibold transition-all ${
              active === t.id
                ? 'bg-gradient-to-r from-indigo-600 to-blue-500 text-white shadow-md shadow-indigo-500/30'
                : 'text-slate-500 hover:text-slate-800 hover:bg-slate-100'
            }`}
          >
            <t.Icon size={13} strokeWidth={2.2} />
            {t.label}
          </button>
        ))}
      </div>
    </div>
  )
}

export default function Sunday() {
  const { isSundayMinistryDirector } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const subTab = searchParams.get('subtab') || 'livecontrol'
  const dateParam = searchParams.get('date')
  const prefetchTab = (id) => PREFETCH[id]?.(dateParam)

  // Once the open tab has had its turn, quietly warm the sibling tab too.
  useEffect(() => {
    if (!isSundayMinistryDirector) return undefined
    const sibling = subTab === 'program' ? 'livecontrol' : 'program'
    const t = setTimeout(() => PREFETCH[sibling](dateParam), 1500)
    return () => clearTimeout(t)
  }, [subTab, isSundayMinistryDirector]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!isSundayMinistryDirector) {
    return (
      <div className="p-8 text-slate-600">
        <BackButton fallback="/departments" className="-ml-2.5" />
        <p className="mt-2">You do not have access to Sunday Ministry.</p>
      </div>
    )
  }

  const setSubTab = (tab) => {
    const next = new URLSearchParams(searchParams)
    next.set('subtab', tab)
    setSearchParams(next, { replace: true })
  }

  return (
    <div>
      {/* One compact header row: title · Live Control / Program · SP Office access
          (MainLayout leaves PageAccessBar out on this route — INLINE_ACCESS_BAR_ROUTES). */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-2">
        <div className="flex items-center gap-2">
          <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 text-white flex items-center justify-center shadow-md shadow-violet-500/30">
            <Sun size={16} strokeWidth={2.2} />
          </span>
          <div className="leading-tight">
            <h1 className="text-lg sm:text-xl font-black tracking-tight bg-gradient-to-r from-indigo-700 via-violet-700 to-fuchsia-600 bg-clip-text text-transparent">Sunday</h1>
            <p className="hidden sm:block text-[11px] text-slate-500">Live Control and the order of service</p>
          </div>
        </div>
        <SubTabBar active={subTab} onChange={setSubTab} onPrefetch={prefetchTab} />
        <div className="ml-auto">
          <PageAccessBar inline />
        </div>
      </div>
      {subTab === 'livecontrol' && <SundayReport embedded />}
      {subTab === 'program' && <SundayProgram embedded />}
    </div>
  )
}
