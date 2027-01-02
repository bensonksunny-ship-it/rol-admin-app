import { useEffect, useRef, useMemo, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { getDepartmentBudgetPlan, saveDepartmentBudgetPlan } from '../../services/firestore'
import DepartmentBudgetWindow from './DepartmentBudgetWindow'
import IncomeShare from './IncomeShare'
import { BudgetTiles, PointsToCheck, YearBars } from './BudgetIndicators'
import { changeText, departmentSpending, incomeBySource, inr, num, pointsToCheck, requestsByDept, reservesNow, shareText, sumOf } from './budgetPlanData'
import { INCOME_GROUPS, expenseDept } from './insights/financeInsights'

const pctText = (amount, total) => (total > 0 && amount > 0 ? String(Math.round((amount / total) * 10000) / 100) : '')
const amountText = (percent, total) => (num(percent) ? String(Math.round((num(percent) / 100) * total)) : '')
const inp = 'w-full min-h-[40px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:bg-slate-50 disabled:text-slate-400'

/**
 * Accounts → Budget, Founder only (Dec 2026 – Jan 2027, user's request): the Budget Planner.
 * Expected income per source, and a budget for every department by amount or by percentage
 * (typing one works out the other), with the indicators to decide by: past income and expense,
 * last year's budget, what each department asked for, reserves, and points to check.
 * One document per year (finance_budget_plans/{year}), readable by the Founder only.
 * `requests` = the budget lines departments entered (the list below it).
 */
export default function DepartmentBudgetPlan({ departments, requests, by }) {
  const now = new Date()
  const thisYear = now.getFullYear()
  const [open, setOpen] = useState(false)
  // From November on, next year is the one being planned.
  const [year, setYear] = useState(now.getMonth() >= 10 ? thisYear + 1 : thisYear)
  const [total, setTotal] = useState('')
  const [usedTotal, setUsedTotal] = useState(0) // the total the rows were last worked out from
  const [rows, setRows] = useState({}) // { [department]: { amount, percent } } as typed
  const [income, setIncome] = useState({}) // expected income: { [source]: amount as typed }
  const [spending, setSpending] = useState(null) // departmentSpending(), or { failed: true }
  const [pastIncome, setPastIncome] = useState(null) // incomeBySource(), or { failed: true }
  const [reserves, setReserves] = useState(null)
  const [lastPlan, setLastPlan] = useState(null) // { year, byDept } assigned the year before
  const [state, setState] = useState('loading') // loading | ready | error
  const [denied, setDenied] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [unshared, setUnshared] = useState(false) // saved before departments could see theirs
  const [entering, setEntering] = useState(false) // the full-screen entry window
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
      setIncome(Object.fromEntries((plan?.expectedIncome || []).map((i) => [i.source, String(i.amount || '')])))
      setUnshared(!!plan?.departments?.length && !plan.shared)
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

  useEffect(() => {
    if (!open) return undefined
    let on = true
    incomeBySource(thisYear).then((r) => { if (on) setPastIncome(r) })
      .catch((e) => { console.error('Budget planner: income', e); if (on) setPastIncome({ failed: true }) })
    reservesNow().then((r) => { if (on) setReserves(r) }).catch((e) => console.error('Budget planner: reserves', e))
    return () => { on = false }
  }, [open, thisYear])

  useEffect(() => {
    if (!open) return undefined
    let on = true
    getDepartmentBudgetPlan(year - 1).then((p) => { if (on) setLastPlan({ year: year - 1, byDept: Object.fromEntries((p?.departments || []).map((d) => [d.name, d.amount])) }) })
      .catch((e) => console.error('Budget planner: last budget', e))
    return () => { on = false }
  }, [open, year])

  // Every department, plus any that has a saved budget or spending but is no longer listed.
  const names = useMemo(() => [...new Set([
    ...departments.map((d) => expenseDept({ department: d })), ...Object.keys(rows),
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
  // Compared with the last full year, never one still running.
  const baseYear = Math.min(year, thisYear) - 1
  const asked = useMemo(() => requestsByDept(requests || [], year), [requests, year])
  const lastBudget = (n) => (lastPlan?.year === year - 1 && lastPlan.byDept[n]) || 0
  const showLast = names.some(lastBudget), showAsked = names.some((n) => asked[n])
  const usedOf = (n) => (spending?.byDept ? `${shareText(spentIn(n, year - 1), lastBudget(n))} spent` : '')
  const noDept = spentYears.filter((y) => spentIn('Unassigned', y)).map((y) => `${inr(spentIn('Unassigned', y))} in ${y}`).join(', ')

  const assigned = Object.values(rows).reduce((s, r) => s + num(r.amount), 0)
  const left = usedTotal - assigned
  const expected = Object.values(income).reduce((s, v) => s + num(v), 0)

  const baseIncome = sumOf(pastIncome?.[baseYear]), baseExpense = yearTotal[baseYear] || 0
  const figures = { year, baseYear, expected, baseIncome, baseExpense, total: usedTotal, assigned }
  const pastReady = !!spending && !spending.failed && !!pastIncome && !pastIncome.failed
  const points = pastReady ? pointsToCheck({ ...figures, depts: names.map((n) => ({ name: n, amount: num(rows[n]?.amount), base: spentIn(n, baseYear), asked: asked[n] || 0 })) }) : []
  const bars = pastReady ? [
    ...[thisYear - 2, thisYear - 1, thisYear].filter((y) => sumOf(pastIncome[y]) || yearTotal[y])
      .map((y) => ({ label: y === thisYear ? `${y} so far` : String(y), income: sumOf(pastIncome[y]), expense: yearTotal[y] || 0 })),
    { label: `${year} plan`, income: expected, expense: assigned, plan: true },
  ] : []
  const startFromSpending = () => {
    setRows(Object.fromEntries(names.filter((n) => spentIn(n, baseYear) > 0).map((n) => {
      const amount = Math.round(spentIn(n, baseYear))
      return [n, { amount: String(amount), percent: pctText(amount, usedTotal) }]
    })))
    setDirty(true); setMessage(null)
  }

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
  const editIncome = (next) => { setIncome(next); setDirty(true); setMessage(null) }
  const changeYear = (y) => {
    if (dirty && !window.confirm(`Leave without saving the ${year} budgets?`)) return
    setMessage(null); setState('loading'); setTotal(''); setUsedTotal(0); setRows({}); setIncome({}); setDirty(false); setYear(y)
  }
  const save = async () => {
    setSaving(true); setMessage(null)
    try {
      const shared = await saveDepartmentBudgetPlan(year, {
        total: usedTotal,
        departments: names.filter((n) => num(rows[n]?.amount)).map((n) => ({ name: n, amount: num(rows[n].amount), percent: num(rows[n].percent) })),
        expectedIncome: INCOME_GROUPS.filter((g) => num(income[g])).map((g) => ({ source: g, amount: num(income[g]) })),
        cleared: names.filter((n) => !num(rows[n]?.amount)),
      }, by)
      setDirty(false); setUnshared(!shared && assigned > 0)
      setMessage({ ok: true, text: `Budget for ${year} saved.${!assigned ? '' : shared ? ' Each department can now see its own amount.' : ' Departments can’t see their amounts yet: the database rule for that is not switched on.'}` })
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
          <span className="block text-sm font-bold text-slate-800">Budget Planner</span>
          <span className="block text-xs text-slate-500 mt-0.5">
            {state === 'loading' ? 'Loading…' : state === 'error' ? 'Could not load' : assigned ? `${year}: ${inr(assigned)} assigned${usedTotal ? ` of ${inr(usedTotal)}` : ''}` : `${year}: nothing assigned yet`}
            {dirty && <span className="text-amber-700"> · not saved</span>}
          </span>
        </span>
        <ChevronDown size={18} className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {entering && (
        <DepartmentBudgetWindow year={year} names={names} rows={rows} total={total} usedTotal={usedTotal} assigned={assigned}
          disabled={saving || state !== 'ready'} saving={saving} canSave={!saving && (dirty || unshared) && state === 'ready'} message={message}
          hint={(n) => (spentIn(n, baseYear) ? `${baseYear}: ${inr(spentIn(n, baseYear))} · ${share(n, baseYear)}` : spending?.byDept ? `No ${baseYear} expense` : '')}
          details={(n) => [
            ...spentYears.map((y) => `${y} expense: ${inr(spentIn(n, y))} (${share(n, y)})`),
            lastBudget(n) > 0 && `${year - 1} budget: ${inr(lastBudget(n))}, ${usedOf(n)}`,
            asked[n] > 0 && `Asked for: ${inr(asked[n])}`,
            num(rows[n]?.amount) > 0 && changeText(num(rows[n].amount), spentIn(n, baseYear), baseYear),
          ].filter(Boolean)}
          startFrom={!assigned && baseExpense > 0 ? { label: `Start from ${baseYear} spending`, run: startFromSpending } : null}
          onTotalFocus={() => { rowsBefore.current = rows }} onTotal={applyTotal} onUseAssigned={totalFromAmounts}
          onAmount={(n, v) => edit(n, { amount: v, percent: pctText(num(v), usedTotal) })}
          onPercent={(n, v) => edit(n, { percent: v, amount: amountText(v, usedTotal) })}
          onSave={save} onClose={() => setEntering(false)} />
      )}

      {open && (
        <div className="border-t border-slate-100 p-4 space-y-4">
          <label className="flex items-center gap-3">
            <span className="text-sm font-medium text-slate-600">Planning for</span>
            <span className="w-32"><select value={year} disabled={saving} onChange={(e) => changeYear(Number(e.target.value))} className={inp}>
              {[thisYear + 1, thisYear, thisYear - 1].map((y) => <option key={y} value={y}>{y}</option>)}
            </select></span>
          </label>

          <BudgetTiles {...figures} reserves={reserves} />
          {pastReady ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <YearBars rows={bars} />
              <PointsToCheck points={points} started={expected > 0 || assigned > 0} />
            </div>
          ) : <p className="text-sm text-slate-500">{spending?.failed || pastIncome?.failed ? 'Some past figures could not be loaded, so the comparison is not shown. Refresh the page to try again.' : 'Loading past income and expense…'}</p>}

          <IncomeShare data={pastIncome} baseYear={baseYear} years={[year - 1, year - 2]} year={year} expected={income} onChange={editIncome} disabled={state !== 'ready' || saving} />
          {expected > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3">
              <div className="text-sm text-slate-700">
                <b>{inr(expected)}</b> expected income for {year}
                {usedTotal > 0 && (expected < usedTotal
                  ? <span className="block text-xs font-semibold text-red-700">The total budget is {inr(usedTotal - expected)} more than the expected income</span>
                  : <span className="block text-xs text-slate-600">{expected > usedTotal ? `${inr(expected - usedTotal)} more than the total budget` : 'Same as the total budget'}</span>)}
              </div>
              {expected !== usedTotal && (
                <button type="button" onClick={() => { rowsBefore.current = rows; applyTotal(String(expected)) }} disabled={saving || state !== 'ready'} className="min-h-[44px] px-4 rounded-xl border border-emerald-300 bg-white text-emerald-800 text-sm font-semibold hover:bg-emerald-50 disabled:opacity-50">
                  Use as the total budget
                </button>
              )}
            </div>
          )}

          {state === 'error' && (
            <div className="flex items-center justify-between gap-3 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
              <p className="text-sm text-red-700">{denied ? 'Budgets can’t be entered yet: the database rules for this feature are not switched on. Past expenses are shown below.' : `Could not load the ${year} budgets, so they can’t be changed now. Past expenses are shown below.`}</p>
              <button type="button" onClick={() => { setState('loading'); setAttempt((n) => n + 1) }} className="text-xs text-red-600 font-semibold hover:underline">Retry</button>
            </div>
          )}
          {state === 'loading' ? <p className="text-sm text-slate-400 text-center py-4">Loading…</p> : (
            <>
              <div className="flex flex-wrap items-end justify-between gap-3 pt-2">
                <h3 className="text-sm font-bold text-slate-800">Department budgets for {year}</h3>
                <button type="button" disabled={state !== 'ready'} onClick={() => { setMessage(null); setEntering(true) }} className="min-h-[44px] px-5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">
                  {assigned ? 'Change department budgets' : 'Enter department budgets'}
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-slate-500">
                    <tr>
                      <th className="text-left font-medium py-1.5 pr-2">Department</th>
                      {spentYears.map((y) => <th key={y} className="hidden sm:table-cell text-right font-medium px-2 whitespace-nowrap">{y} expense</th>)}
                      {showLast && <th className="hidden sm:table-cell text-right font-medium px-2 whitespace-nowrap">{year - 1} budget</th>}
                      {showAsked && <th className="hidden sm:table-cell text-right font-medium px-2 whitespace-nowrap">Asked for</th>}
                      <th className="text-right font-medium px-2 whitespace-nowrap">{year} budget</th>
                      <th className="text-right font-medium pl-2 w-16">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {names.map((n) => {
                      const r = rows[n] || { amount: '', percent: '' }
                      return (
                        <tr key={n}>
                          <td className="py-1.5 pr-2 font-medium text-slate-800">{n}
                            {spentYears.map((y) => <span key={y} className="sm:hidden block text-[11px] font-normal text-slate-500 tabular-nums">{y}: {inr(spentIn(n, y))} · {share(n, y)}</span>)}
                            {lastBudget(n) > 0 && <span className="sm:hidden block text-[11px] font-normal text-slate-500 tabular-nums">{year - 1} budget: {inr(lastBudget(n))} · {usedOf(n)}</span>}
                            {asked[n] > 0 && <span className="sm:hidden block text-[11px] font-normal text-slate-500 tabular-nums">Asked for: {inr(asked[n])}</span>}
                          </td>
                          {spentYears.map((y) => <td key={y} className="hidden sm:table-cell text-right px-2 tabular-nums text-slate-600 whitespace-nowrap">{inr(spentIn(n, y))}<span className="block text-xs font-semibold text-indigo-600">{share(n, y)}</span></td>)}
                          {showLast && <td className="hidden sm:table-cell text-right px-2 tabular-nums text-slate-600 whitespace-nowrap">{lastBudget(n) ? inr(lastBudget(n)) : '–'}{lastBudget(n) > 0 && <span className={`block text-xs font-semibold ${spentIn(n, year - 1) > lastBudget(n) ? 'text-red-700' : 'text-slate-500'}`}>{usedOf(n)}</span>}</td>}
                          {showAsked && <td className="hidden sm:table-cell text-right px-2 tabular-nums text-slate-600 whitespace-nowrap">{asked[n] ? inr(asked[n]) : '–'}</td>}
                          <td className="py-1.5 px-2 text-right tabular-nums font-semibold text-slate-900 whitespace-nowrap">{num(r.amount) ? inr(r.amount) : '–'}
                            {num(r.amount) > 0 && <span className="block text-[11px] font-normal text-slate-500">{changeText(num(r.amount), spentIn(n, baseYear), baseYear)}</span>}</td>
                          <td className="py-1.5 pl-2 text-right tabular-nums font-semibold text-slate-900">{num(r.percent) ? `${num(r.percent)}%` : '–'}</td>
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
                        {showLast && <td className="hidden sm:table-cell text-right px-2 tabular-nums whitespace-nowrap">{inr(names.reduce((t, n) => t + lastBudget(n), 0))}</td>}
                        {showAsked && <td className="hidden sm:table-cell text-right px-2 tabular-nums whitespace-nowrap">{inr(sumOf(asked))}</td>}
                        <td className="text-right px-2 tabular-nums">{inr(assigned)}</td>
                        <td className="text-right pl-1 tabular-nums">{usedTotal > 0 ? `${pctText(assigned, usedTotal) || 0}%` : ''}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
              <p className="text-xs text-slate-500">
                {!spending ? 'Loading past expenses…' : spending.failed ? 'Past expenses could not be loaded. Refresh the page to try again.'
                  : `The % beside each year is the department’s share of that year’s total expense. Expenses are from the Expense page; payout requests still pending are not counted, and ${thisYear} is up to today.${showAsked ? ` “Asked for” adds up the budget lines departments entered for ${year} or without a date, except disapproved ones.` : ''}${allNames.some((n) => spentIn(n, thisYear - 1)) ? '' : ` No expenses are entered for ${thisYear - 1}.`}${noDept ? ` The bottom row includes expenses entered without a department: ${noDept}.` : ''}`}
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
                <button type="button" onClick={save} disabled={saving || (!dirty && !unshared) || state !== 'ready'} className="min-h-[44px] px-5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Save Budgets'}
                </button>
              </div>
            </>
          )}
          {state === 'ready' && !message && <p className="text-xs text-slate-500">{unshared ? `Departments can’t see the ${year} budgets yet. Press Save Budgets to show each one its own amount.` : 'When you save, each department sees its own amount on its Budget page. The expected income, the total, the percentages and other departments stay private to you.'}</p>}
          {message && <p role="status" className={`text-sm ${message.ok ? 'text-emerald-700' : 'text-red-600'}`}>{message.text}</p>}
        </div>
      )}
    </section>
  )
}
