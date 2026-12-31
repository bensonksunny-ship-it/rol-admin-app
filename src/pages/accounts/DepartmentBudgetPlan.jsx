import { useEffect, useRef, useMemo, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { getDepartmentBudgetPlan, saveDepartmentBudgetPlan, getFinanceExpense } from '../../services/firestore'
import { normalizeDepartmentName } from '../../constants/roles'
import IncomeShare from './IncomeShare'
import { countedExpense, expenseDept } from './insights/financeInsights'

const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`
const num = (v) => Math.max(0, Number(v) || 0)
const pctText = (amount, total) => (total > 0 && amount > 0 ? String(Math.round((amount / total) * 10000) / 100) : '')
const amountText = (percent, total) => (num(percent) ? String(Math.round((num(percent) / 100) * total)) : '')
const inp = 'w-full min-h-[40px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:bg-slate-50 disabled:text-slate-400'

/**
 * Each department's expense for this year, last year and any of the 3 before with entries, as the
 * guide for deciding: { years: [2026, 2025], byDept: { [department]: { [year]: amount } } }.
 */
async function departmentSpending(thisYear) {
  const all = [0, 1, 2, 3, 4].map((n) => thisYear - n)
  const lists = await Promise.all(all.map((year) => getFinanceExpense({ year }).then(countedExpense)))
  const years = all.filter((y, i) => i < 2 || lists[i].length)
  const byDept = {}
  all.forEach((y, i) => lists[i].forEach((e) => {
    const d = (byDept[expenseDept(e)] ||= {})
    d[y] = (d[y] || 0) + (Number(e.amount) || 0)
  }))
  return { years, byDept }
}

/**
 * Accounts → Budget, Founder only (Dec 2026, user's request): the year's total budget
 * shared out to every department, each by amount or by percentage — typing one works
 * out the other. One document per year (finance_budget_plans/{year}), readable by the
 * Founder only. Separate from the budget lines departments enter below it.
 */
export default function DepartmentBudgetPlan({ departments, by }) {
  const now = new Date()
  const thisYear = now.getFullYear()
  const [open, setOpen] = useState(false)
  // From November on, next year is the one being planned.
  const [year, setYear] = useState(now.getMonth() >= 10 ? thisYear + 1 : thisYear)
  const [total, setTotal] = useState('')
  const [usedTotal, setUsedTotal] = useState(0) // the total the rows were last worked out from
  const [rows, setRows] = useState({}) // { [department]: { amount, percent } } as typed
  const [spending, setSpending] = useState(null) // departmentSpending(), or { failed: true }
  const [state, setState] = useState('loading') // loading | ready | error
  const [denied, setDenied] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(null) // { ok, text }

  const spentYears = spending?.years || []
  const spentIn = (name, y) => spending?.byDept?.[name]?.[y] || 0

  useEffect(() => {
    let on = true
    getDepartmentBudgetPlan(year).then((plan) => {
      if (!on) return
      setTotal(plan?.total ? String(plan.total) : '')
      setUsedTotal(plan?.total || 0)
      setRows(Object.fromEntries((plan?.departments || []).map((d) => [d.name, { amount: String(d.amount || ''), percent: String(d.percent || '') }])))
      setDirty(false); setState('ready')
    }).catch((e) => { console.error('Department budgets', e); if (on) { setDenied(e?.code === 'permission-denied'); setState('error') } })
    return () => { on = false }
  }, [year, attempt])

  useEffect(() => {
    if (!open || spending) return undefined
    let on = true
    departmentSpending(thisYear).then((r) => { if (on) setSpending(r) })
      .catch((e) => { console.error('Department budgets: spending', e); if (on) setSpending({ failed: true }) })
    return () => { on = false }
  }, [open, spending, thisYear])

  // Every department, plus any that has a saved budget or spending but is no longer listed.
  const names = useMemo(() => [...new Set([
    ...departments.map(normalizeDepartmentName), ...Object.keys(rows),
    ...Object.keys(spending?.byDept || {}).filter((d) => d !== 'Unassigned'),
  ])], [departments, rows, spending])

  const allNames = Object.keys(spending?.byDept || {}) // includes expenses with no department
  const yearTotal = Object.fromEntries(spentYears.map((y) => [y, allNames.reduce((t, n) => t + spentIn(n, y), 0)]))
  // The department's share of everything spent that year.
  const share = (n, y) => {
    if (!spentIn(n, y) || !yearTotal[y]) return '0%'
    const p = (spentIn(n, y) / yearTotal[y]) * 100
    return p < 0.1 ? 'under 0.1%' : `${Math.round(p * 10) / 10}%`
  }
  const noDept = spentYears.filter((y) => spentIn('Unassigned', y)).map((y) => `${inr(spentIn('Unassigned', y))} in ${y}`).join(', ')

  const assigned = Object.values(rows).reduce((s, r) => s + num(r.amount), 0)
  const left = usedTotal - assigned

  const edit = (name, row) => { setRows((r) => ({ ...r, [name]: row })); setDirty(true); setMessage(null) }
  // A new total keeps each department's percentage and works its amount out again, live.
  // Worked from the rows as they were when typing began, so half-typed totals leave no trace.
  const rowsBefore = useRef({})
  const applyTotal = (value) => {
    const t = num(value)
    setTotal(value); setUsedTotal(t); setDirty(true); setMessage(null)
    setRows(!t ? rowsBefore.current : Object.fromEntries(Object.entries(rowsBefore.current).map(([k, r]) => [k, num(r.percent)
      ? { ...r, amount: amountText(r.percent, t) } : { ...r, percent: pctText(num(r.amount), t) }])))
  }
  // The other way round: only amounts entered → their sum becomes the total.
  const totalFromAmounts = () => {
    setTotal(String(assigned)); setUsedTotal(assigned); setDirty(true); setMessage(null)
    setRows((all) => Object.fromEntries(Object.entries(all).map(([k, r]) => [k, { ...r, percent: pctText(num(r.amount), assigned) }])))
  }
  const changeYear = (y) => {
    if (dirty && !window.confirm(`Leave without saving the ${year} budgets?`)) return
    setMessage(null); setState('loading'); setTotal(''); setUsedTotal(0); setRows({}); setDirty(false); setYear(y)
  }
  const save = async () => {
    setSaving(true); setMessage(null)
    try {
      await saveDepartmentBudgetPlan(year, {
        total: usedTotal,
        departments: names.filter((n) => num(rows[n]?.amount)).map((n) => ({ name: n, amount: num(rows[n].amount), percent: num(rows[n].percent) })),
      }, by)
      setDirty(false); setMessage({ ok: true, text: `Budgets for ${year} saved.` })
    } catch (e) {
      console.error('Save department budgets', e)
      setMessage({ ok: false, text: e?.code === 'permission-denied' ? 'Not saved: the database rules for this feature are not switched on yet, or this is not the Founder login.' : 'Could not save. Please try again.' })
    }
    setSaving(false)
  }

  return (
    <section className="bg-white rounded-2xl border border-slate-200 shadow-sm">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="w-full flex items-center justify-between gap-3 p-4 text-left">
        <span className="min-w-0">
          <span className="block text-sm font-bold text-slate-800">Assign Department Budgets</span>
          <span className="block text-xs text-slate-500 mt-0.5">
            {state === 'loading' ? 'Loading…' : state === 'error' ? 'Could not load' : assigned ? `${year}: ${inr(assigned)} assigned${usedTotal ? ` of ${inr(usedTotal)}` : ''}` : `${year}: nothing assigned yet`}
            {dirty && <span className="text-amber-700"> · not saved</span>}
          </span>
        </span>
        <ChevronDown size={18} className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="border-t border-slate-100 p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-xs font-medium text-slate-500 mb-1">Year</span>
              <select value={year} disabled={saving} onChange={(e) => changeYear(Number(e.target.value))} className={inp}>
                {[thisYear + 1, thisYear, thisYear - 1].map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-slate-500 mb-1">Total budget for {year} (₹)</span>
              <input type="number" min="0" inputMode="numeric" value={total} disabled={state !== 'ready' || saving} placeholder="e.g. 5000000"
                onFocus={() => { rowsBefore.current = rows }} onChange={(e) => applyTotal(e.target.value)} className={`${inp} text-right`} />
            </label>
          </div>

          <IncomeShare years={[thisYear, thisYear - 1]} />

          {state === 'error' && (
            <div className="flex items-center justify-between gap-3 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
              <p className="text-sm text-red-700">{denied ? 'Budgets can’t be entered yet: the database rules for this feature are not switched on. Past expenses are shown below.' : `Could not load the ${year} budgets, so they can’t be changed now. Past expenses are shown below.`}</p>
              <button type="button" onClick={() => { setState('loading'); setAttempt((n) => n + 1) }} className="text-xs text-red-600 font-semibold hover:underline">Retry</button>
            </div>
          )}
          {state === 'loading' ? <p className="text-sm text-slate-400 text-center py-4">Loading…</p> : (
            <>
              <p className="text-xs text-slate-500">
                {state === 'error' ? '' : usedTotal ? 'Enter an amount or a percentage for each department; the other fills in by itself. Changing the total keeps the percentages.' : 'Enter the total budget to use percentages, or enter only the amounts and use their sum as the total.'}
              </p>
              <h3 className="text-sm font-bold text-slate-800">Department expenses and budget</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="text-left font-medium py-1.5 pr-2">Department</th>
                      {spentYears.map((y) => <th key={y} className="hidden sm:table-cell text-right font-medium px-2 whitespace-nowrap">{y} expense</th>)}
                      <th className="text-right font-medium px-1 w-32 sm:w-40">Amount (₹)</th>
                      <th className="text-right font-medium pl-1 w-20 sm:w-28">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {names.map((n) => {
                      const r = rows[n] || { amount: '', percent: '' }
                      return (
                        <tr key={n}>
                          <td className="py-1.5 pr-2 font-medium text-slate-800">{n}
                            {spentYears.map((y) => <span key={y} className="sm:hidden block text-[11px] font-normal text-slate-500 tabular-nums">{y}: {inr(spentIn(n, y))} · {share(n, y)}</span>)}
                          </td>
                          {spentYears.map((y) => <td key={y} className="hidden sm:table-cell text-right px-2 tabular-nums text-slate-600 whitespace-nowrap">{inr(spentIn(n, y))}<span className="block text-xs font-semibold text-indigo-600">{share(n, y)}</span></td>)}
                          <td className="py-1.5 px-1"><input type="number" min="0" inputMode="numeric" aria-label={`${n} amount`} value={r.amount} disabled={saving || state !== 'ready'}
                            onChange={(e) => edit(n, { amount: e.target.value, percent: pctText(num(e.target.value), usedTotal) })} className={`${inp} text-right`} /></td>
                          <td className="py-1.5 pl-1"><input type="number" min="0" step="any" inputMode="decimal" aria-label={`${n} percentage`} value={r.percent} disabled={saving || !usedTotal || state !== 'ready'}
                            onChange={(e) => edit(n, { percent: e.target.value, amount: amountText(e.target.value, usedTotal) })} className={`${inp} text-right`} /></td>
                        </tr>
                      )
                    })}
                  </tbody>
                  {spentYears.length > 0 && (
                    <tfoot className="border-t-2 border-slate-200 text-slate-800 font-bold">
                      <tr>
                        <td className="py-2 pr-2">All departments
                          {spentYears.map((y) => <span key={y} className="sm:hidden block text-[11px] tabular-nums">{y}: {inr(yearTotal[y])}</span>)}
                        </td>
                        {spentYears.map((y) => <td key={y} className="hidden sm:table-cell text-right px-2 tabular-nums whitespace-nowrap">{inr(yearTotal[y])}{yearTotal[y] > 0 && <span className="block text-xs text-indigo-600">100%</span>}</td>)}
                        <td className="text-right px-1 tabular-nums">{inr(assigned)}</td>
                        <td className="text-right pl-1 tabular-nums">{usedTotal > 0 ? `${pctText(assigned, usedTotal) || 0}%` : ''}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
              <p className="text-xs text-slate-500">
                {!spending ? 'Loading past expenses…' : spending.failed ? 'Past expenses could not be loaded. Refresh the page to try again.'
                  : `The % beside each year is the department’s share of that year’s total expense. Expenses are from the Expense page; payout requests still pending are not counted, and ${thisYear} is up to today.${allNames.some((n) => spentIn(n, thisYear - 1)) ? '' : ` No expenses are entered for ${thisYear - 1}.`}${noDept ? ` The bottom row includes expenses entered without a department: ${noDept}.` : ''}`}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 border border-slate-200 px-4 py-3">
                <div className="text-sm text-slate-700">
                  <b>{inr(assigned)}</b> assigned{usedTotal > 0 && ` (${pctText(assigned, usedTotal) || 0}%)`}
                  {usedTotal > 0 && (left < 0
                    ? <span className="block text-xs font-semibold text-red-700">{inr(-left)} more than the total budget</span>
                    : <span className="block text-xs text-slate-500">{left ? `${inr(left)} still to assign` : 'Fully assigned'}</span>)}
                </div>
                {!usedTotal && assigned > 0 && (
                  <button type="button" onClick={totalFromAmounts} disabled={saving || state !== 'ready'} className="min-h-[44px] px-4 rounded-xl border border-indigo-200 bg-white text-indigo-700 text-sm font-semibold hover:bg-indigo-50 disabled:opacity-50">
                    Use {inr(assigned)} as the total
                  </button>
                )}
                <button type="button" onClick={save} disabled={saving || !dirty || state !== 'ready'} className="min-h-[44px] px-5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Save Budgets'}
                </button>
              </div>
            </>
          )}
          {message && <p role="status" className={`text-sm ${message.ok ? 'text-emerald-700' : 'text-red-600'}`}>{message.text}</p>}
        </div>
      )}
    </section>
  )
}
