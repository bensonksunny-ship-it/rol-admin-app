import { AlertTriangle, CheckCircle2, Info } from 'lucide-react'
import { changeText, inr, shareText } from './budgetPlanData'

// Same validated pair as Finance → Insights (slots 1 and 2).
const INCOME = '#257de0', EXPENSE = '#f47230'

function Tile({ label, value, note, bad, children }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3.5 min-w-0">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`text-lg sm:text-xl font-bold mt-0.5 break-words ${bad ? 'text-red-700' : 'text-slate-900'}`}>{value}</p>
      {children}
      {note && <p className={`text-xs mt-1 ${bad ? 'text-red-700 font-semibold' : 'text-slate-500'}`}>{note}</p>}
    </div>
  )
}

/** The four headline figures; they move as amounts are typed. */
export function BudgetTiles({ year, baseYear, expected, baseIncome, baseExpense, total, assigned, reserves }) {
  const balance = expected - assigned
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <Tile label={`Expected income ${year}`} value={expected ? inr(expected) : 'Not entered'} note={expected ? changeText(expected, baseIncome, baseYear) : baseIncome ? `${baseYear} income: ${inr(baseIncome)}` : ''} />
      <Tile label="Assigned to departments" value={inr(assigned)} note={assigned ? changeText(assigned, baseExpense, `${baseYear} spending`) : baseExpense ? `${baseYear} spending: ${inr(baseExpense)}` : ''}>
        {total > 0 && (
          <>
            <div className={`h-2 rounded-full overflow-hidden mt-2 ${assigned > total ? 'bg-red-100' : 'bg-indigo-100'}`}>
              <div className={`h-full rounded-full ${assigned > total ? 'bg-red-600' : 'bg-indigo-600'}`} style={{ width: `${Math.min(100, (assigned / total) * 100)}%` }} />
            </div>
            <p className="text-xs text-slate-500 mt-1">{shareText(assigned, total)} of the {inr(total)} budget</p>
          </>
        )}
      </Tile>
      <Tile label="Income left after budgets" value={expected ? inr(balance) : '–'} bad={expected > 0 && balance < 0}
        note={!expected ? 'Enter the expected income first' : balance < 0 ? 'More assigned than expected income' : `${shareText(balance, expected)} of expected income`} />
      <Tile label="Savings reserves today" value={reserves == null ? '–' : inr(reserves)}
        note={reserves > 0 && baseExpense > 0 ? `About ${Math.round((reserves / (baseExpense / 12)) * 10) / 10} months of ${baseYear} spending` : ''} />
    </div>
  )
}

/** Income against expense, one pair of bars a year, ending with the plan. rows: [{ label, income, expense, plan }] */
export function YearBars({ rows }) {
  const max = Math.max(1, ...rows.flatMap((r) => [r.income, r.expense]))
  const bar = (name, value, color) => (
    <div className="flex items-center gap-2" title={`${name}: ${inr(value)}`}>
      <div className="flex-1 min-w-0"><div className="h-3 rounded-r" style={{ width: `${(value / max) * 100}%`, minWidth: value > 0 ? 2 : 0, background: color }} /></div>
      <span className="w-24 sm:w-28 shrink-0 text-right text-xs tabular-nums text-slate-700">{inr(value)}</span>
    </div>
  )
  const key = (color, label) => <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: color }} />{label}</span>
  return (
    <div className="rounded-xl border border-slate-200 p-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-800">Income and expense by year</h3>
        <p className="flex gap-3 text-xs text-slate-600">{key(INCOME, 'Income')}{key(EXPENSE, 'Expense')}</p>
      </div>
      <div className="mt-3 space-y-3.5">
        {rows.map((r) => {
          const net = r.income - r.expense
          return (
            <div key={r.label}>
              <p className="flex justify-between gap-2 text-xs mb-1">
                <span className="font-semibold text-slate-800">{r.label}</span>
                {(r.income > 0 || r.expense > 0) && <span className={net < 0 ? 'text-red-700 font-semibold' : 'text-slate-600'}>{net < 0 ? `${inr(-net)} short` : `${inr(net)} left`}</span>}
              </p>
              <div className="space-y-0.5">
                {bar(r.plan ? 'Expected income' : 'Income', r.income, INCOME)}
                {bar(r.plan ? 'Assigned budgets' : 'Expense', r.expense, EXPENSE)}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** pointsToCheck() as a list. `started` = there is a plan to check. */
export function PointsToCheck({ points, started }) {
  return (
    <div className="rounded-xl border border-slate-200 p-4 min-w-0">
      <h3 className="text-sm font-bold text-slate-800">Points to check</h3>
      <ul className="mt-3 space-y-2.5">
        {points.map((p) => (
          <li key={p.text} className="flex gap-2 text-sm text-slate-700">
            {p.level === 'warn' ? <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600" aria-label="Warning" /> : <Info size={16} className="shrink-0 mt-0.5 text-slate-500" aria-label="Note" />}
            <span className="min-w-0">{p.text}</span>
          </li>
        ))}
        {!started && <li className="text-sm text-slate-500">Enter the expected income and the department budgets; anything that needs a second look shows here.</li>}
        {started && !points.length && <li className="flex gap-2 text-sm text-slate-700"><CheckCircle2 size={16} className="shrink-0 mt-0.5 text-emerald-700" aria-hidden />Nothing stands out so far.</li>}
      </ul>
    </div>
  )
}
