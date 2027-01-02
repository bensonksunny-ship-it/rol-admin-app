import { INCOME_GROUPS } from './insights/financeInsights'
import { PLAIN_NUMBER, changeText, inr, noScrollChange, num, shareText, sumOf } from './budgetPlanData'

/**
 * The income expected in `year`, entered per source (`expected`: { [group]: amount as typed }),
 * beside what came in from each in `years`, as amount and share of that year's income.
 * `data`: incomeBySource(), null while loading, or { failed: true }. `baseYear`: the last full year.
 */
export default function IncomeShare({ data, years, baseYear, year, expected, onChange, disabled }) {
  const failed = !!data?.failed
  const loading = !data
  const ready = !failed && !loading
  const total = (y) => sumOf(data?.[y])
  const expectedTotal = INCOME_GROUPS.reduce((s, g) => s + num(expected[g]), 0)
  const none = ready ? years.filter((y) => !total(y)) : []
  const thisYear = new Date().getFullYear()
  const past = (g, y) => (ready ? inr(data[y]?.[g]) : '–')
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-800">Expected income for {year}</h3>
        {ready && !expectedTotal && total(baseYear) > 0 && (
          <button type="button" disabled={disabled} onClick={() => onChange(Object.fromEntries(INCOME_GROUPS.filter((g) => data[baseYear][g] > 0).map((g) => [g, String(Math.round(data[baseYear][g]))])))}
            className="min-h-[40px] px-3 rounded-lg border border-emerald-300 bg-white text-emerald-800 text-xs font-semibold hover:bg-emerald-50 disabled:opacity-50">
            Start from {baseYear} income
          </button>
        )}
      </div>
      <table className="w-full text-sm mt-1">
        <thead className="text-xs text-slate-500">
          <tr>
            <th className="text-left font-medium py-1.5 pr-2">Source</th>
            {years.map((y) => <th key={y} className="hidden sm:table-cell text-right font-medium px-2">{y} income</th>)}
            <th className="text-right font-medium pl-1 w-36 sm:w-44">Expected {year} (₹)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {INCOME_GROUPS.map((g) => (
            <tr key={g}>
              <td className="py-1.5 pr-2 font-medium text-slate-800">{g}
                {years.map((y) => <span key={y} className="sm:hidden block text-[11px] font-normal text-slate-500 tabular-nums">{y}: {past(g, y)}{ready && ` · ${shareText(data[y]?.[g], total(y))}`}</span>)}
              </td>
              {years.map((y) => (
                <td key={y} className="hidden sm:table-cell py-1.5 px-2 text-right tabular-nums text-slate-600 whitespace-nowrap">{past(g, y)}
                  {ready && <span className="block text-xs font-semibold text-emerald-700">{shareText(data[y]?.[g], total(y))}</span>}</td>
              ))}
              <td className="py-1.5 pl-1 text-right tabular-nums">
                <input type="number" min="0" onWheel={noScrollChange} inputMode="numeric" aria-label={`${g} expected income`} value={expected[g] || ''} disabled={disabled}
                  onChange={(e) => onChange({ ...expected, [g]: e.target.value })}
                  className={`${PLAIN_NUMBER} w-full min-h-[40px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-right tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-400 disabled:bg-slate-50 disabled:text-slate-400`} />
                {num(expected[g]) > 0 && <span className="block text-xs font-semibold text-emerald-700">{shareText(num(expected[g]), expectedTotal)}</span>}
                {num(expected[g]) > 0 && ready && <span className="block text-[11px] text-slate-500">{changeText(num(expected[g]), data[baseYear]?.[g], baseYear)}</span>}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t-2 border-slate-200 text-slate-800 font-bold">
          <tr>
            <td className="py-2 pr-2">Total income
              {ready && years.map((y) => <span key={y} className="sm:hidden block text-[11px] tabular-nums">{y}: {inr(total(y))}</span>)}
            </td>
            {years.map((y) => <td key={y} className="hidden sm:table-cell py-2 px-2 text-right tabular-nums whitespace-nowrap">{ready ? inr(total(y)) : '–'}</td>)}
            <td className="py-2 pl-1 text-right tabular-nums whitespace-nowrap">{inr(expectedTotal)}</td>
          </tr>
        </tfoot>
      </table>
      {failed ? <p className="text-xs text-red-600 mt-1">Past income could not be loaded. Refresh the page to try again.</p> : (
        <p className="text-xs text-slate-500 mt-1">
          {loading ? 'Loading past income…' : `${none.length ? `No income is entered for ${none.join(' or ')}. ` : ''}The % is each source’s share of that year’s total income.${years.includes(thisYear) ? ` ${thisYear} is up to today.` : ''}`}
        </p>
      )}
    </div>
  )
}
