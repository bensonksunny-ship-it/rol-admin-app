import { useEffect, useState } from 'react'
import { getFinanceIncome } from '../../services/firestore'
import { INCOME_GROUPS, incomeGroup } from './insights/financeInsights'

const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`

/** `part` as a share of `whole`: "12.5%", "under 0.1%", "0%". */
function shareText(part, whole) {
  const p = whole > 0 && part > 0 ? (part / whole) * 100 : 0
  return p > 0 && p < 0.1 ? 'under 0.1%' : `${Math.round(p * 10) / 10}%`
}

/**
 * Where the income came from in each of `years`, as amount and share of that year's
 * income — a guide for the budget. Same income groups as Finance → Insights.
 */
export default function IncomeShare({ years }) {
  const [data, setData] = useState(null) // { [year]: { [group]: amount } } | { failed: true }
  const key = years.join()
  useEffect(() => {
    let on = true
    const list = key.split(',').map(Number)
    Promise.all(list.map((year) => getFinanceIncome({ year }))).then((all) => {
      if (!on) return
      setData(Object.fromEntries(list.map((y, i) => {
        const by = {}
        all[i].forEach((e) => { const g = incomeGroup(e.category); by[g] = (by[g] || 0) + (Number(e.amount) || 0) })
        return [y, by]
      })))
    }).catch((e) => { console.error('Income share', e); if (on) setData({ failed: true }) })
    return () => { on = false }
  }, [key])

  if (!data) return <p className="text-xs text-slate-500">Loading income…</p>
  if (data.failed) return <p className="text-xs text-red-600">Income could not be loaded. Refresh the page to try again.</p>
  const total = (y) => Object.values(data[y] || {}).reduce((s, v) => s + v, 0)
  const groups = INCOME_GROUPS.filter((g) => years.some((y) => data[y]?.[g]))
  const none = years.filter((y) => !total(y))
  return (
    <div>
      <h3 className="text-sm font-bold text-slate-800">Income by source</h3>
      {groups.length > 0 && (
        <table className="w-full text-sm mt-1">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="text-left font-medium py-1.5 pr-2">Source</th>
              {years.map((y) => <th key={y} className="text-right font-medium pl-2">{y} income</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {groups.map((g) => (
              <tr key={g}>
                <td className="py-1.5 pr-2 font-medium text-slate-800">{g}</td>
                {years.map((y) => (
                  <td key={y} className="py-1.5 pl-2 text-right tabular-nums text-slate-600 whitespace-nowrap">{inr(data[y]?.[g])}
                    <span className="block text-xs font-semibold text-emerald-700">{shareText(data[y]?.[g], total(y))}</span></td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t-2 border-slate-200 text-slate-800 font-bold">
            <tr>
              <td className="py-2 pr-2">Total income</td>
              {years.map((y) => <td key={y} className="py-2 pl-2 text-right tabular-nums whitespace-nowrap">{inr(total(y))}</td>)}
            </tr>
          </tfoot>
        </table>
      )}
      <p className="text-xs text-slate-500 mt-1">
        {none.length ? `No income is entered for ${none.join(' or ')}. ` : ''}{groups.length > 0 && `The % is the share of that year’s total income. ${years[0]} is up to today.`}
      </p>
    </div>
  )
}
