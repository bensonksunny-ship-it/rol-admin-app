import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { MONTHS, countedExpense, expenseDept } from './financeInsights'

/**
 * Finance → Insights → Master Sheet: the whole year's income and expense, every
 * entry itemised month by month, with month subtotals, a month-by-month summary
 * and the year's grand totals.
 *
 * Month of an entry: income by its date; expense by the month sheet it was filed
 * under (sheetYear / sheetMonth, else its date) — same as the Expense tab, so each
 * month's total matches what the finance team entered and signed off. Pending
 * payout requests are not spending yet (same as Tally) and are left out.
 */

const toDate = (d) => (d instanceof Date ? d : d?.toDate ? d.toDate() : d ? new Date(d) : null)
const amt = (e) => Number(e?.amount) || 0
const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`
const signed = (n) => `${n < 0 ? '−' : ''}${inr(Math.abs(n))}`
const fmtDate = (d) => { const x = toDate(d); return x ? x.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—' }
const mode = (m) => String(m || '').replace(' (UPI/Bank)', '')

function expenseMonth(e, year) {
  if (e.sheetYear != null && e.sheetMonth != null) return Number(e.sheetYear) === year ? Number(e.sheetMonth) : -1
  const d = toDate(e.date)
  return d && d.getFullYear() === year ? d.getMonth() : -1
}

export default function MasterFinanceSheet({ year, income = [], expense = [] }) {
  const [month, setMonth] = useState('all')
  const [show, setShow] = useState('both') // both | income | expense
  const [q, setQ] = useState('')

  const data = useMemo(() => {
    const inc = income
      .filter((e) => toDate(e.date)?.getFullYear() === year)
      .map((e) => ({ ...e, _m: toDate(e.date).getMonth() }))
    const pending = expense.filter((e) => e.status === 'pending' && expenseMonth(e, year) >= 0).length
    const exp = countedExpense(expense)
      .map((e) => ({ ...e, _m: expenseMonth(e, year) }))
      .filter((e) => e._m >= 0)
    const byDate = (a, b) => (toDate(a.date)?.getTime() || 0) - (toDate(b.date)?.getTime() || 0)
    const base = MONTHS.map((label, i) => {
      const mi = inc.filter((e) => e._m === i).sort(byDate)
      const me = exp.filter((e) => e._m === i).sort(byDate)
      const incomeTotal = mi.reduce((s, e) => s + amt(e), 0)
      const expenseTotal = me.reduce((s, e) => s + amt(e), 0)
      return { i, label, income: mi, expense: me, incomeTotal, expenseTotal, net: incomeTotal - expenseTotal }
    })
    const months = base.map((m, i) => ({ ...m, running: base.slice(0, i + 1).reduce((s, x) => s + x.net, 0) }))
    const totalIncome = months.reduce((s, m) => s + m.incomeTotal, 0)
    const totalExpense = months.reduce((s, m) => s + m.expenseTotal, 0)
    return { months, totalIncome, totalExpense, pending, incomeCount: inc.length, expenseCount: exp.length }
  }, [year, income, expense])

  // Search narrows the itemised lists (totals of the shown rows are recomputed).
  const needle = q.trim().toLowerCase()
  const match = (e, fields) => !needle || fields.some((f) => String(f || '').toLowerCase().includes(needle))
  const visibleMonths = data.months
    .filter((m) => month === 'all' || String(m.i) === month)
    .map((m) => {
      const income = m.income.filter((e) => match(e, [e.category, e.giverName, e.towards, e.paymentMode, e.amount]))
      const expense = m.expense.filter((e) => match(e, [e.item, e.description, e.billNo, expenseDept(e), e.amount]))
      return { ...m, shownIncome: income, shownExpense: expense }
    })
    .filter((m) => m.income.length || m.expense.length)

  const net = data.totalIncome - data.totalExpense
  const th = 'px-2 py-1.5 text-left font-semibold'
  const td = 'px-2 py-1.5 align-top'

  return (
    <div className="space-y-4">
      {/* Year totals */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Total income {year}</p>
          <p className="text-2xl font-black text-slate-900">{inr(data.totalIncome)}</p>
          <p className="text-[11px] text-slate-500">{data.incomeCount} entries</p>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Total expense {year}</p>
          <p className="text-2xl font-black text-slate-900">{inr(data.totalExpense)}</p>
          <p className="text-[11px] text-slate-500">{data.expenseCount} entries{data.pending ? ` · ${data.pending} pending payout request${data.pending > 1 ? 's' : ''} not included` : ''}</p>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{net >= 0 ? 'Surplus' : 'Deficit'} {year}</p>
          <p className={`text-2xl font-black ${net < 0 ? 'text-red-700' : 'text-slate-900'}`}>{signed(net)}</p>
          <p className="text-[11px] text-slate-500">Income − expense</p>
        </div>
      </div>

      {/* Month-by-month summary */}
      <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:p-5">
        <h3 className="text-sm font-bold text-slate-900 mb-2">Month-by-month summary</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead className="text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-200">
              <tr><th className={th}>Month</th><th className={`${th} text-right`}>Income</th><th className={`${th} text-right`}>Expense</th><th className={`${th} text-right`}>Net</th><th className={`${th} text-right`}>Running total</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.months.map((m) => (
                <tr key={m.label} className="hover:bg-slate-50 cursor-pointer" onClick={() => setMonth(String(m.i))} title={`Show ${m.label} itemised`}>
                  <td className={`${td} font-semibold text-slate-800`}>{m.label} {year}</td>
                  <td className={`${td} text-right`}>{inr(m.incomeTotal)}</td>
                  <td className={`${td} text-right`}>{inr(m.expenseTotal)}</td>
                  <td className={`${td} text-right font-semibold ${m.net < 0 ? 'text-red-700' : 'text-slate-800'}`}>{signed(m.net)}</td>
                  <td className={`${td} text-right text-slate-600`}>{signed(m.running)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-slate-300 font-bold text-slate-900">
              <tr><td className={td}>Total {year}</td><td className={`${td} text-right`}>{inr(data.totalIncome)}</td><td className={`${td} text-right`}>{inr(data.totalExpense)}</td>
                <td className={`${td} text-right ${net < 0 ? 'text-red-700' : ''}`}>{signed(net)}</td><td className={td} /></tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* Filters */}
      <div className="space-y-2" data-print-hide>
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search item, department, giver, category, bill no. or amount"
            aria-label="Search the master sheet" className="w-full min-w-0 min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-sm" />
        </div>
        <div className="flex flex-wrap gap-1.5">
          <select value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month"
            className="min-h-[36px] px-3 rounded-full border border-slate-300 bg-white text-xs font-semibold text-slate-700">
            <option value="all">All months</option>
            {MONTHS.map((m, i) => <option key={m} value={String(i)}>{m} {year}</option>)}
          </select>
          {[['both', 'Income & expense'], ['income', 'Income only'], ['expense', 'Expense only']].map(([k, label]) => (
            <button key={k} type="button" onClick={() => setShow(k)}
              className={`min-h-[36px] px-3.5 rounded-full text-xs font-bold border ${show === k ? 'bg-[#005044] text-white border-[#005044]' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Itemised months */}
      {visibleMonths.length ? visibleMonths.map((m) => (
        <details key={m.label} open={month !== 'all' || visibleMonths.length === 1 || !!needle}
          className="group bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
          <summary className="list-none cursor-pointer px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 hover:bg-slate-100/70">
            <span className="text-sm font-black text-slate-900">
              <span className="inline-block w-4 text-slate-400 transition-transform group-open:rotate-90" aria-hidden="true">›</span>
              {MONTHS[m.i]} {year}
            </span>
            <span className="text-xs tabular-nums text-slate-600">
              Income <b className="text-slate-900">{inr(m.incomeTotal)}</b> · Expense <b className="text-slate-900">{inr(m.expenseTotal)}</b> · Net <b className={m.net < 0 ? 'text-red-700' : 'text-slate-900'}>{signed(m.net)}</b>
            </span>
          </summary>
          <div className={`p-3 sm:p-4 grid grid-cols-1 ${show === 'both' ? 'xl:grid-cols-2' : ''} gap-4`}>
            {show !== 'expense' && (
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#005044] mb-1">Income · {m.shownIncome.length} {m.shownIncome.length === 1 ? 'entry' : 'entries'}</p>
                <div className="overflow-x-auto rounded-xl border border-slate-200/80">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                      <tr><th className={th}>Date</th><th className={th}>Category</th><th className={th}>Giver / details</th><th className={th}>Mode</th><th className={`${th} text-right`}>Amount</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {m.shownIncome.length ? m.shownIncome.map((e) => (
                        <tr key={e.id}>
                          <td className={`${td} whitespace-nowrap text-slate-600`}>{fmtDate(e.date)}</td>
                          <td className={`${td} text-slate-800`}>{e.category || '—'}</td>
                          <td className={`${td} text-slate-700 break-words`}>{[e.giverName, e.towards && `towards ${e.towards}`].filter(Boolean).join(' · ') || '—'}</td>
                          <td className={`${td} text-slate-500 whitespace-nowrap`}>{mode(e.paymentMode) || '—'}</td>
                          <td className={`${td} text-right tabular-nums font-semibold text-slate-900 whitespace-nowrap`}>{inr(e.amount)}</td>
                        </tr>
                      )) : <tr><td colSpan={5} className="px-2 py-4 text-center text-slate-400">No income entries{needle ? ' match' : ''}.</td></tr>}
                    </tbody>
                    <tfoot className="border-t border-slate-200 bg-emerald-50/60 font-bold text-slate-900">
                      <tr><td className={td} colSpan={4}>{needle ? 'Shown entries' : `Total income · ${MONTHS[m.i]}`}</td>
                        <td className={`${td} text-right tabular-nums whitespace-nowrap`}>{inr(m.shownIncome.reduce((s, e) => s + amt(e), 0))}</td></tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}
            {show !== 'income' && (
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-rose-700 mb-1">Expense · {m.shownExpense.length} {m.shownExpense.length === 1 ? 'entry' : 'entries'}</p>
                <div className="overflow-x-auto rounded-xl border border-slate-200/80">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                      <tr><th className={th}>Date</th><th className={th}>Department</th><th className={th}>Item</th><th className={th}>Bill no.</th><th className={`${th} text-right`}>Amount</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {m.shownExpense.length ? m.shownExpense.map((e) => (
                        <tr key={e.id}>
                          <td className={`${td} whitespace-nowrap text-slate-600`}>{fmtDate(e.date)}</td>
                          <td className={`${td} text-slate-800 whitespace-nowrap`}>{expenseDept(e)}</td>
                          <td className={`${td} text-slate-700 break-words`}>{e.item || e.description || '—'}</td>
                          <td className={`${td} text-slate-500`}>{e.billNo || '—'}</td>
                          <td className={`${td} text-right tabular-nums font-semibold text-slate-900 whitespace-nowrap`}>{inr(e.amount)}</td>
                        </tr>
                      )) : <tr><td colSpan={5} className="px-2 py-4 text-center text-slate-400">No expense entries{needle ? ' match' : ''}.</td></tr>}
                    </tbody>
                    <tfoot className="border-t border-slate-200 bg-rose-50/60 font-bold text-slate-900">
                      <tr><td className={td} colSpan={4}>{needle ? 'Shown entries' : `Total expense · ${MONTHS[m.i]}`}</td>
                        <td className={`${td} text-right tabular-nums whitespace-nowrap`}>{inr(m.shownExpense.reduce((s, e) => s + amt(e), 0))}</td></tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}
          </div>
        </details>
      )) : <p className="py-10 text-center text-sm text-slate-400">{needle ? 'Nothing matches the search.' : `No entries for ${year}.`}</p>}

      {/* Grand total */}
      <section className="rounded-2xl border-2 border-[#005044] bg-white p-4 sm:p-5">
        <h3 className="text-sm font-black text-[#005044] uppercase tracking-wider mb-2">Grand total {year}</h3>
        <table className="w-full text-sm tabular-nums">
          <tbody className="divide-y divide-slate-100">
            <tr><td className="py-1.5 text-slate-600">Total income ({data.incomeCount} entries)</td><td className="py-1.5 text-right font-bold">{inr(data.totalIncome)}</td></tr>
            <tr><td className="py-1.5 text-slate-600">Total expense ({data.expenseCount} entries)</td><td className="py-1.5 text-right font-bold">{inr(data.totalExpense)}</td></tr>
            <tr><td className="py-1.5 font-bold text-slate-900">{net >= 0 ? 'Surplus' : 'Deficit'}</td><td className={`py-1.5 text-right font-black ${net < 0 ? 'text-red-700' : 'text-slate-900'}`}>{signed(net)}</td></tr>
          </tbody>
        </table>
        <p className="text-[11px] text-slate-400 mt-2">Expenses sit in the month sheet they were filed under (as on the Expense tab). Pending payout requests are not included.</p>
      </section>
    </div>
  )
}
