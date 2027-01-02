import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { PLAIN_NUMBER, inr, noScrollChange, shareText } from './budgetPlanData'

const box = `${PLAIN_NUMBER} w-full h-10 rounded-lg border border-slate-300 bg-white text-base font-semibold text-slate-900 text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100 disabled:text-slate-400`

/**
 * Full-screen window where the Founder enters every department's budget (Jan 2027, user's
 * request: everything in one window, no scrolling, roomy amount and percentage boxes).
 * On a computer the departments stand in two columns sharing the height; phones scroll.
 * All figures and saving stay in DepartmentBudgetPlan. `hint(name)` / `details(name)` = the
 * past figures shown under a name / for the department being typed in.
 */
export default function DepartmentBudgetWindow({
  year, names, rows, total, usedTotal, assigned, disabled, saving, canSave, message, hint, details,
  onTotalFocus, onTotal, onAmount, onPercent, onUseAssigned, onSave, onClose, startFrom,
}) {
  const [current, setCurrent] = useState('')
  const grid = useRef(null)
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  useEffect(() => {
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e) => { if (e.key === 'Escape') close.current() }
    window.addEventListener('keydown', onKey)
    return () => { document.body.style.overflow = before; window.removeEventListener('keydown', onKey) }
  }, [])

  // Enter goes to the same box of the next department.
  const next = (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const boxes = [...grid.current.querySelectorAll(`input[data-kind="${e.currentTarget.dataset.kind}"]`)]
    boxes[boxes.indexOf(e.currentTarget) + 1]?.focus()
  }
  const left = usedTotal - assigned
  const heads = (cls) => (
    <div className={`${cls} items-center gap-3 px-3 text-xs font-medium text-slate-500`}>
      <span className="flex-1">Department</span><span className="w-32 sm:w-48 text-right">Amount (₹)</span><span className="w-20 sm:w-28 text-right">%</span>
    </div>
  )

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Department budgets for ${year}`} className="fixed inset-0 z-[950] bg-slate-50 flex flex-col">
      <header className="shrink-0 bg-white border-b border-slate-200 px-4 lg:px-8 py-2.5 flex flex-wrap items-center gap-x-6 gap-y-2">
        <h2 className="text-base font-bold text-slate-900 mr-auto">Department budgets for {year}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="lg:order-last w-10 h-10 grid place-items-center rounded-lg text-slate-500 hover:bg-slate-100"><X size={20} /></button>
        <label className="flex items-center gap-2">
          <span className="text-xs font-medium text-slate-500">Total budget (₹)</span>
          <span className="w-40"><input type="number" min="0" inputMode="numeric" aria-label="Total budget" value={total} disabled={disabled} onWheel={noScrollChange} onFocus={onTotalFocus} onChange={(e) => onTotal(e.target.value)} className={`${box} px-3`} /></span>
        </label>
        <p className="text-sm text-slate-700"><b>{inr(assigned)}</b> assigned{usedTotal > 0 && ` (${shareText(assigned, usedTotal)})`}
          {usedTotal > 0 && <span className={`block text-xs ${left < 0 ? 'font-semibold text-red-700' : 'text-slate-500'}`}>{left < 0 ? `${inr(-left)} more than the total budget` : left ? `${inr(left)} still to assign` : 'Fully assigned'}</span>}
        </p>
        {!usedTotal && assigned > 0 && <button type="button" onClick={onUseAssigned} disabled={disabled} className="h-10 px-3 rounded-lg border border-indigo-200 bg-white text-indigo-700 text-xs font-semibold hover:bg-indigo-50">Use as the total</button>}
        {startFrom && <button type="button" onClick={startFrom.run} disabled={disabled} className="h-10 px-3 rounded-lg border border-indigo-200 bg-white text-indigo-700 text-xs font-semibold hover:bg-indigo-50">{startFrom.label}</button>}
        <button type="button" onClick={onSave} disabled={!canSave} className="h-10 px-5 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save Budgets'}</button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col px-3 lg:px-8 pt-2">
        <div className="shrink-0 grid lg:grid-cols-2 lg:gap-x-10 pb-1">{heads('flex')}{heads('hidden lg:flex')}</div>
        <div ref={grid} style={{ '--rows': Math.ceil(names.length / 2) }}
          className="flex-1 grid grid-cols-1 lg:grid-cols-2 lg:grid-flow-col lg:grid-rows-[repeat(var(--rows),minmax(2.6rem,1fr))] lg:max-h-[calc(var(--rows)*4.75rem)] lg:gap-x-10">
          {names.map((n) => {
            const r = rows[n] || { amount: '', percent: '' }
            return (
              <div key={n} onFocus={() => setCurrent(n)} className={`flex items-center gap-3 px-3 py-1.5 lg:py-0 border-b border-slate-200 ${current === n ? 'bg-indigo-50' : ''}`}>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-slate-800 truncate" title={n}>{n}</p>
                  <p className="text-[11px] leading-tight text-slate-500 tabular-nums lg:truncate">{hint(n)}</p>
                </div>
                <div className="w-32 sm:w-48 shrink-0"><input type="number" min="0" inputMode="numeric" data-kind="amount" aria-label={`${n} amount`} value={r.amount} disabled={disabled}
                  onWheel={noScrollChange} onKeyDown={next} onChange={(e) => onAmount(n, e.target.value)} className={`${box} px-3`} /></div>
                <div className="w-20 sm:w-28 shrink-0"><input type="number" min="0" step="any" inputMode="decimal" data-kind="percent" aria-label={`${n} percentage`} value={r.percent} disabled={disabled || !usedTotal}
                  onWheel={noScrollChange} onKeyDown={next} onChange={(e) => onPercent(n, e.target.value)} className={`${box} px-3`} /></div>
              </div>
            )
          })}
        </div>
      </div>

      <footer className="shrink-0 bg-white border-t border-slate-200 px-4 lg:px-8 py-2 min-h-[44px] flex items-center text-xs text-slate-600">
        {message ? <p role="status" className={`font-semibold ${message.ok ? 'text-emerald-700' : 'text-red-600'}`}>{message.text}</p>
          : current ? <p className="flex flex-wrap gap-x-5 gap-y-0.5 tabular-nums"><b className="text-slate-800">{current}</b>{details(current).map((d) => <span key={d}>{d}</span>)}</p>
            : <p>{usedTotal ? 'Enter an amount or a percentage; the other fills in by itself. Press Enter to go to the next department.' : 'Enter the total budget to use percentages, or enter only the amounts.'}</p>}
      </footer>
    </div>,
    document.body,
  )
}
