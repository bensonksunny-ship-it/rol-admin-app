import { useEffect, useMemo, useRef, useState } from 'react'
import { Printer } from 'lucide-react'
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ReferenceLine, Cell, ComposedChart,
} from 'recharts'
import { getFinanceIncome, getFinanceExpense, getFinanceSavings, getFinanceBudgetItems, getFinanceTallyAnchors, subscribeFinanceMonthUnlocks } from '../../services/firestore'
import { EXPENSE_CATEGORIES } from '../../constants/roles'
import { buildInsights, closingBalanceBase, closingBalance, monthsLabel, INCOME_GROUPS, MONTHS } from './insights/financeInsights'
import AnnualReportCards from './insights/AnnualReportCards'
import MasterFinanceSheet from './insights/MasterFinanceSheet'
import { printAnnualReport, printInsightsPage } from './insights/annualReport'

/**
 * Finance → Insights (Founder only): the year's real financial condition for
 * decisions — health KPIs, monthly trends, income deep-dive, department-wise
 * expense, most repeated expense items, budget vs actual + year-end forecast.
 * Aggregation: insights/financeInsights.js. Spec:
 * docs/superpowers/specs/2026-12-02-finance-insights-design.md
 */

// dataviz reference palette — categorical slots in fixed order (never cycled).
const SLOT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']
const POS = '#257de0'           // diverging: surplus
const NEG = '#ec4647'           // diverging: deficit
const NEUTRAL = '#b8b8b8'       // "Other" / last-year baseline
const CRITICAL = '#dc3c3d'      // status: over budget (always with ⚠ + label)
const GRID = '#e7e7e7'
const INK2 = '#666666'
const HEAT = ['#f3f8fe', '#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e']

const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`
const inrShort = (n) => {
  const v = Math.abs(Number(n) || 0), s = n < 0 ? '−' : ''
  if (v >= 1e7) return `${s}₹${(v / 1e7).toFixed(1)}Cr`
  if (v >= 1e5) return `${s}₹${(v / 1e5).toFixed(1)}L`
  if (v >= 1e3) return `${s}₹${Math.round(v / 1e3)}k`
  return `${s}₹${Math.round(v)}`
}
const pct = (x, digits = 0) => (x == null ? '—' : `${(x * 100).toFixed(digits)}%`)
const fmtDay = (d) => (d ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—')

const axis = { tick: { fill: INK2, fontSize: 11 }, axisLine: { stroke: '#c2c2c2' }, tickLine: false }
const tooltipStyle = {
  contentStyle: { borderRadius: 12, border: '1px solid rgba(11,11,11,0.10)', fontSize: 12, boxShadow: '0 8px 24px -12px rgba(0,0,0,0.25)' },
  labelStyle: { color: '#191919', fontWeight: 700 },
  formatter: (v, name) => [inr(v), name],
}

function Section({ title, subtitle, children, right, className = '' }) {
  return (
    <section className={`bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:p-5 min-w-0 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  )
}

/** "+12% vs last year" — arrow + sign + words, so it never relies on colour. */
function Delta({ value, goodWhenUp = true, suffix = 'vs last year' }) {
  if (value == null || !isFinite(value)) return <span className="text-[11px] text-slate-400">No figure for last year</span>
  const up = value >= 0
  const good = up === goodWhenUp
  return (
    <span className={`text-[11px] font-semibold ${Math.abs(value) < 0.005 ? 'text-slate-500' : good ? 'text-[#006c10]' : 'text-red-700'}`}>
      {up ? '▲' : '▼'} {up ? '+' : '−'}{Math.abs(value * 100).toFixed(0)}% {suffix}
    </span>
  )
}

function Kpi({ label, value, sub, children }) {
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 px-4 py-3 min-w-0">
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="text-2xl font-black text-slate-900 mt-0.5 break-words">{value}</p>
      {sub && <p className="text-[11px] text-slate-500">{sub}</p>}
      <div className="mt-0.5">{children}</div>
    </div>
  )
}

const Empty = ({ children = 'No entries for this year.' }) => <p className="py-10 text-center text-sm text-slate-400">{children}</p>

export default function InsightsPage() {
  const thisYear = new Date().getFullYear()
  const [year, setYear] = useState(thisYear)
  const [raw, setRaw] = useState(null) // { income, expense }
  const [savings, setSavings] = useState([])
  const [budget, setBudget] = useState([])
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [segment, setSegment] = useState('analysis') // analysis | master
  const pageRef = useRef(null)

  // Months the finance team has marked "entry completed" (Income / Expense) — the
  // running year is compared with last year over just those months.
  const [monthLocks, setMonthLocks] = useState({})

  useEffect(() => {
    getFinanceSavings().then(setSavings).catch(() => setSavings([]))
    getFinanceBudgetItems().then(setBudget).catch(() => setBudget([]))
    return subscribeFinanceMonthUnlocks(setMonthLocks)
  }, [])

  useEffect(() => {
    let alive = true
    const startDate = new Date(year - 1, 0, 1)
    const endDate = new Date(year, 11, 31, 23, 59, 59)
    Promise.all([getFinanceIncome({ startDate, endDate }), getFinanceExpense({ startDate, endDate })])
      .then(([income, expense]) => { if (alive) { setRaw({ year, income, expense }); setError('') } })
      .catch((e) => { console.error('Finance insights', e); if (alive) setError('Could not load the finance entries. Please try again.') })
    return () => { alive = false }
  }, [year, reload])

  // Closing finance balance at 31 Dec of the year — the same sum the Tally tab uses
  // for January's opening balance (latest manual opening balance + income − expense
  // − money moved into the savings funds since then).
  const [closing, setClosing] = useState(null) // { year, value } | { year, error }
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const anchors = await getFinanceTallyAnchors().catch(() => [])
        const b = closingBalanceBase(anchors, year)
        if ('exact' in b) { if (alive) setClosing({ year, value: b.exact }); return }
        const end = new Date(year, 11, 31, 23, 59, 59)
        const [inc, exp, sav] = await Promise.all([
          getFinanceIncome({ startDate: b.start, endDate: end }),
          getFinanceExpense({ startDate: b.start, endDate: end }),
          getFinanceSavings().catch(() => []),
        ])
        if (alive) setClosing({ year, value: closingBalance({ base: b.base, income: inc, expense: exp, savings: sav, start: b.start, end }) })
      } catch (e) {
        console.error('Closing balance', e)
        if (alive) setClosing({ year, error: true })
      }
    })()
    return () => { alive = false }
  }, [year, reload])
  const closingNow = closing?.year === year ? closing : null

  const loading = !raw || raw.year !== year
  const d = useMemo(
    () => (raw ? buildInsights({ year: raw.year, income: raw.income, expense: raw.expense, savings, budget, monthLocks }) : null),
    [raw, savings, budget, monthLocks]
  )

  const years = Array.from({ length: 6 }, (_, i) => thisYear - i)
  const t = d?.totals

  // Stable colour per department: order of the top set by the fixed department list,
  // so a department keeps its colour whenever the same set is on screen.
  const deptColor = useMemo(() => {
    if (!d) return {}
    const order = (x) => { const i = EXPENSE_CATEGORIES.indexOf(x); return i < 0 ? 999 : i }
    const sorted = [...d.topDepts].sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    return Object.fromEntries(sorted.map((dep, i) => [dep, SLOT[i]]))
  }, [d])

  return (
    <div ref={pageRef} className="space-y-4">
      {/* Header + year filter */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-black text-slate-900">{segment === 'master' ? `Master Finance Sheet ${year}` : 'Financial Insights'}</h2>
          <p className="text-xs text-slate-500">{segment === 'master'
            ? `Every income and expense entry of ${year}, month by month, with totals`
            : <>Calendar year {year} · compared with {year - 1}{t && t.compare.source !== 'full' ? ` over ${t.compare.label}` : ''}</>}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Year" data-print-hide>
          <button type="button" onClick={() => printInsightsPage(pageRef.current, year, segment === 'master' ? 'Master Finance Sheet' : 'Financial Insights')} disabled={loading || !!error}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-full text-xs font-bold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <Printer size={14} aria-hidden="true" /> Print page
          </button>
          {years.map((y) => (
            <button key={y} type="button" onClick={() => setYear(y)}
              className={`min-h-[36px] px-3.5 rounded-full text-xs font-bold border transition-colors ${y === year ? 'bg-[#005044] text-white border-[#005044]' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}>
              {y}
            </button>
          ))}
        </div>
      </div>

      {/* Segments: the analysis, or the itemised master sheet of the year. */}
      <div className="inline-flex p-1 rounded-xl bg-slate-100 border border-slate-200" role="tablist" aria-label="Insights view" data-print-hide>
        {[['analysis', 'Analysis & report'], ['master', 'Master Finance Sheet']].map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={segment === k} onClick={() => setSegment(k)}
            className={`min-h-[36px] px-4 rounded-lg text-xs font-bold transition-colors ${segment === k ? 'bg-white text-[#005044] shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
            {label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setReload((n) => n + 1)} className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-bold">Retry</button>
        </div>
      ) : loading || !d ? (
        <div className="py-16 text-center text-sm text-slate-400">Loading {year} figures…</div>
      ) : segment === 'master' ? (
        <MasterFinanceSheet year={year} income={raw.income} expense={raw.expense} />
      ) : (
        <>
          {/* Running year: which months the comparison with last year uses. */}
          {t.compare.source !== 'full' && (
            <div className={`rounded-2xl border px-4 py-3 text-sm ${t.compare.source === 'completed' ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900' : 'border-amber-200 bg-amber-50/70 text-amber-900'}`}>
              {t.compare.source === 'completed' ? (
                <p><span className="font-bold">✓ Comparing {t.compare.label}</span> of {year} and {year - 1}: the {t.compare.months.length} month{t.compare.months.length > 1 ? 's' : ''} whose Income and Expense entries are both marked completed. Months still being entered are left out of every comparison and monthly average.</p>
              ) : (
                <p><span className="font-bold">⚠ No month of {year} is marked completed yet</span>, so the comparison uses {t.compare.label}, including months still being entered. Mark months completed in Finance → Income / Expense for a true comparison.</p>
              )}
              <p className="text-xs mt-1 opacity-80">
                Income completed: {monthsLabel(t.compare.incomeDone)} · Expense completed: {monthsLabel(t.compare.expenseDone)}
              </p>
            </div>
          )}

          {/* ── Annual Financial Report: Findings · Analysis Table · Year-over-Year ── */}
          <AnnualReportCards report={d.report} closing={closingNow}
            onPrint={() => printAnnualReport(d.report, closingNow)} />

          {/* ── 1. Health overview ── */}
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            <Kpi label="Income" value={inr(t.income)}><Delta value={t.change.income} /></Kpi>
            <Kpi label="Expense" value={inr(t.expense)}><Delta value={t.change.expense} goodWhenUp={false} /></Kpi>
            <Kpi label={t.net >= 0 ? 'Surplus' : 'Deficit'} value={`${t.net < 0 ? '−' : ''}${inr(Math.abs(t.net))}`}
              sub={t.compare.source === 'full'
                ? `Last year: ${t.netPrevSameSpan < 0 ? '−' : ''}${inr(Math.abs(t.netPrevSameSpan))}`
                : `${t.compare.label}: ${t.netCmp < 0 ? '−' : ''}${inr(Math.abs(t.netCmp))} this year vs ${t.netPrevSameSpan < 0 ? '−' : ''}${inr(Math.abs(t.netPrevSameSpan))} last year`} />
            <Kpi label="Savings rate" value={pct(t.savingsRate)} sub="Share of income not spent">
              <span className="text-[11px] text-slate-500">Last year: {pct(t.savingsRatePrev)}</span>
            </Kpi>
            <Kpi label="Reserves (funds)" value={inr(t.reserves)} sub="Emergency, Reserve and GS funds at year end"><Delta value={t.change.reserves} /></Kpi>
            <Kpi label="Runway" value={t.runwayMonths == null ? '—' : `${t.runwayMonths.toFixed(1)} months`}
              sub={`Reserves ÷ average monthly expense (${inr(t.avgMonthlyExpense)})`} />
          </div>

          {d.findings.length > 0 && (
            <Section title="Key findings" subtitle="Worked out from this year's entries">
              <ul className="space-y-1.5">
                {d.findings.map((f, i) => (
                  <li key={i} className="flex items-start gap-2 text-sm text-slate-800">
                    <span aria-hidden="true" className="mt-0.5 flex-shrink-0">{f.tone === 'good' ? '✅' : f.tone === 'bad' ? '⚠️' : f.tone === 'warn' ? '🔸' : 'ℹ️'}</span>
                    <span>{f.text}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {/* ── 2. Trends ── */}
          <Section title="Income vs expense by month" subtitle="Where each month landed">
            {t.income || t.expense ? (
              <>
                <div className="h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={d.months} barGap={2} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                      <CartesianGrid stroke={GRID} vertical={false} />
                      <XAxis dataKey="label" {...axis} />
                      <YAxis {...axis} tickFormatter={inrShort} width={56} />
                      <Tooltip {...tooltipStyle} cursor={{ fill: 'rgba(0,0,0,0.04)' }} />
                      <Legend iconType="circle" wrapperStyle={{ fontSize: 12, color: INK2 }} />
                      <Bar dataKey="income" name="Income" fill={SLOT[0]} radius={[4, 4, 0, 0]} maxBarSize={18} />
                      <Bar dataKey="expense" name="Expense" fill={SLOT[1]} radius={[4, 4, 0, 0]} maxBarSize={18} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <details className="mt-2">
                  <summary className="text-xs font-semibold text-slate-500 cursor-pointer">Show as table</summary>
                  <div className="overflow-x-auto mt-2">
                    <table className="w-full text-xs tabular-nums">
                      <thead className="text-slate-500"><tr><th className="text-left py-1">Month</th><th className="text-right">Income</th><th className="text-right">Expense</th><th className="text-right">Net</th><th className="text-right">Running net</th></tr></thead>
                      <tbody className="divide-y divide-slate-100">
                        {d.months.map((m) => (
                          <tr key={m.label}><td className="py-1">{m.label}</td><td className="text-right">{inr(m.income)}</td><td className="text-right">{inr(m.expense)}</td>
                            <td className={`text-right font-semibold ${m.net < 0 ? 'text-red-700' : 'text-slate-800'}`}>{m.net < 0 ? '−' : ''}{inr(Math.abs(m.net))}</td>
                            <td className="text-right">{m.cumNet == null ? '—' : inr(m.cumNet)}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </>
            ) : <Empty />}
          </Section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Section title="Monthly surplus / deficit" subtitle="Above the line = money left over · below = overspent">
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={d.months} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis dataKey="label" {...axis} />
                    <YAxis {...axis} tickFormatter={inrShort} width={56} />
                    <ReferenceLine y={0} stroke="#c2c2c2" />
                    <Tooltip {...tooltipStyle} cursor={{ fill: 'rgba(0,0,0,0.04)' }} />
                    <Bar dataKey="net" name="Net" radius={[4, 4, 4, 4]} maxBarSize={22}>
                      {d.months.map((m) => <Cell key={m.label} fill={m.net < 0 ? NEG : POS} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Section>
            <Section title="Running total for the year" subtitle={`Money left over since January, ${year} vs ${year - 1}`}>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={d.months} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis dataKey="label" {...axis} />
                    <YAxis {...axis} tickFormatter={inrShort} width={56} />
                    <ReferenceLine y={0} stroke="#c2c2c2" />
                    <Tooltip {...tooltipStyle} />
                    <Legend iconType="plainline" wrapperStyle={{ fontSize: 12, color: INK2 }} />
                    <Line dataKey="cumNetPrev" name={String(year - 1)} stroke={NEUTRAL} strokeWidth={2} strokeDasharray="5 4" dot={false} />
                    <Line dataKey="cumNet" name={String(year)} stroke={SLOT[0]} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} connectNulls={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Section>
          </div>

          {/* ── 3. Income deep-dive ── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Section title="Where income comes from" subtitle={`Share of ${inr(t.income)} · change vs last year`}>
              {d.incomeByGroup.length ? (
                <ul className="space-y-2.5">
                  {d.incomeByGroup.map((r) => (
                    <li key={r.group}>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex items-center gap-1.5 font-semibold text-slate-800 min-w-0">
                          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: SLOT[INCOME_GROUPS.indexOf(r.group)] }} />
                          <span className="truncate">{r.group}</span>
                        </span>
                        <span className="tabular-nums text-slate-700 whitespace-nowrap">{inr(r.amount)} · {pct(r.share)}</span>
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div className="h-full rounded-full" style={{ width: `${Math.max(r.share * 100, 1)}%`, background: SLOT[INCOME_GROUPS.indexOf(r.group)] }} />
                        </div>
                        <span className="w-32 text-right"><Delta value={r.change} suffix="" /></span>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <Empty />}
              <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">Cash vs Online</p>
                <div className="flex h-3 rounded-full overflow-hidden gap-[2px] bg-white">
                  <div style={{ width: `${(1 - d.cashOnline.onlineShare) * 100}%`, background: SLOT[3] }} title={`Cash ${inr(d.cashOnline.cash)}`} />
                  <div style={{ width: `${d.cashOnline.onlineShare * 100}%`, background: SLOT[0] }} title={`Online ${inr(d.cashOnline.online)}`} />
                </div>
                <div className="flex justify-between text-xs mt-1.5 text-slate-700">
                  <span><span className="inline-block w-2 h-2 rounded-full mr-1" style={{ background: SLOT[3] }} />Cash {inr(d.cashOnline.cash)} · {pct(1 - d.cashOnline.onlineShare)}</span>
                  <span><span className="inline-block w-2 h-2 rounded-full mr-1" style={{ background: SLOT[0] }} />Online {inr(d.cashOnline.online)} · {pct(d.cashOnline.onlineShare)}</span>
                </div>
                {d.cashOnline.onlineSharePrev != null && <p className="text-[11px] text-slate-500 mt-1">Online share last year: {pct(d.cashOnline.onlineSharePrev)}</p>}
              </div>
            </Section>

            <Section title="Income mix by month" subtitle="Each bar is one month's income, split by source">
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={d.incomeMix} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis dataKey="label" {...axis} />
                    <YAxis {...axis} tickFormatter={inrShort} width={56} />
                    <Tooltip {...tooltipStyle} cursor={{ fill: 'rgba(0,0,0,0.04)' }} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 11, color: INK2 }} />
                    {INCOME_GROUPS.filter((g) => d.incomeByGroup.some((r) => r.group === g && r.amount)).map((g) => (
                      <Bar key={g} dataKey={g} stackId="inc" fill={SLOT[INCOME_GROUPS.indexOf(g)]} stroke="#fff" strokeWidth={1} maxBarSize={26} />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Section>
          </div>

          <Section title="Sunday giving trend" subtitle={`Offerings + tithes per Sunday · average ${inr(d.avgSunday)} a week`}>
            {d.sundayGiving.length ? (
              <div className="h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={d.sundayGiving} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis dataKey="label" {...axis} interval="preserveStartEnd" minTickGap={24} />
                    <YAxis {...axis} tickFormatter={inrShort} width={56} />
                    <Tooltip {...tooltipStyle} cursor={{ fill: 'rgba(0,0,0,0.04)' }} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 12, color: INK2 }} />
                    <Bar dataKey="amount" name="That Sunday" fill="#9dc8f7" radius={[4, 4, 0, 0]} maxBarSize={14} />
                    <Line dataKey="avg4" name="4-week average" stroke={SLOT[0]} strokeWidth={2} dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            ) : <Empty>No offerings or tithes recorded for this year.</Empty>}
          </Section>

          {/* ── 4. Department-wise expense ── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Section title="Spending by department" subtitle={`Share of ${inr(t.expense)} · change vs last year`}>
              {d.depts.length ? (
                <ul className="space-y-2.5">
                  {d.depts.filter((r) => r.amount).map((r) => (
                    <li key={r.dept}>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-800 truncate">{r.dept}</span>
                        <span className="tabular-nums text-slate-700 whitespace-nowrap">{inr(r.amount)} · {pct(r.share)}</span>
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div className="h-full rounded-full" style={{ width: `${Math.max(r.share * 100, 1)}%`, background: deptColor[r.dept] || NEUTRAL }} />
                        </div>
                        <span className="w-32 text-right"><Delta value={r.change} goodWhenUp={false} suffix="" /></span>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <Empty />}
            </Section>

            <Section title="Department spending by month" subtitle={d.hasOtherDept ? 'Top 7 departments; the rest are grouped as Other' : 'Each bar is one month, split by department'}>
              <div className="h-80">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={d.deptMix} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis dataKey="label" {...axis} />
                    <YAxis {...axis} tickFormatter={inrShort} width={56} />
                    <Tooltip {...tooltipStyle} cursor={{ fill: 'rgba(0,0,0,0.04)' }} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 11, color: INK2 }} />
                    {Object.keys(deptColor).map((dep) => (
                      <Bar key={dep} dataKey={dep} stackId="dept" fill={deptColor[dep]} stroke="#fff" strokeWidth={1} maxBarSize={26} />
                    ))}
                    {d.hasOtherDept && <Bar dataKey="Other" stackId="dept" fill={NEUTRAL} stroke="#fff" strokeWidth={1} maxBarSize={26} />}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Section>
          </div>

          <Section title="Department × month heatmap" subtitle="Darker = more spent · hover a cell for the amount">
            {d.depts.some((r) => r.amount) ? (
              <div className="overflow-x-auto">
                <table className="w-full text-[11px] border-separate" style={{ borderSpacing: 2 }}>
                  <thead>
                    <tr><th className="text-left font-semibold text-slate-500 pr-2">Department</th>
                      {MONTHS.map((m) => <th key={m} className="font-semibold text-slate-500 w-[7%]">{m}</th>)}
                      <th className="text-right font-semibold text-slate-500 pl-2">Total</th></tr>
                  </thead>
                  <tbody>
                    {d.depts.filter((r) => r.amount).map((r) => (
                      <tr key={r.dept}>
                        <td className="pr-2 py-0.5 font-medium text-slate-800 whitespace-nowrap">{r.dept}</td>
                        {r.months.map((v, i) => {
                          const step = v > 0 && d.heatMax ? Math.min(HEAT.length - 1, 1 + Math.floor((v / d.heatMax) * (HEAT.length - 1))) : 0
                          return (
                            <td key={i} title={`${r.dept} · ${MONTHS[i]}: ${inr(v)}`}
                              className="h-7 rounded text-center tabular-nums"
                              style={{ background: v ? HEAT[step] : '#f8fafc', color: step >= 4 ? '#fff' : '#334155' }}>
                              {v ? inrShort(v).replace('₹', '') : ''}
                            </td>
                          )
                        })}
                        <td className="pl-2 text-right font-semibold tabular-nums text-slate-800 whitespace-nowrap">{inr(r.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty />}
          </Section>

          {/* ── 5. Most repeated expense items ── */}
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
            <Section className="lg:col-span-3" title="Most repeated expense items" subtitle="Things bought again and again (food, petrol, snacks…) — small repeats add up">
              {d.repeatedItems.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-[10px] uppercase tracking-wider text-slate-500">
                      <tr><th className="text-left py-1.5">Item</th><th className="text-right">Times</th><th className="text-right">Total</th><th className="text-right">Average</th><th className="text-left pl-3">Departments</th><th className="text-right">Last</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {d.repeatedItems.map((r) => (
                        <tr key={r.key}>
                          <td className="py-1.5 font-semibold text-slate-800">{r.label}</td>
                          <td className="text-right tabular-nums">
                            <span className="inline-flex items-center gap-1.5 justify-end">
                              <span className="h-1.5 rounded-full" style={{ width: `${Math.max(6, (r.count / d.repeatedItems[0].count) * 48)}px`, background: SLOT[0] }} />
                              {r.count}×
                            </span>
                          </td>
                          <td className="text-right tabular-nums font-semibold">{inr(r.total)}</td>
                          <td className="text-right tabular-nums text-slate-600">{inr(r.avg)}</td>
                          <td className="pl-3 text-slate-600">{r.depts.slice(0, 2).join(', ')}{r.depts.length > 2 ? ` +${r.depts.length - 2}` : ''}</td>
                          <td className="text-right text-slate-500 whitespace-nowrap">{fmtDay(r.last)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty>No item was entered more than once this year.</Empty>}
            </Section>
            <Section className="lg:col-span-2" title="Costliest items" subtitle="Top 10 by total amount this year">
              {d.costliestItems.length ? (
                <div className="h-80">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={d.costliestItems} layout="vertical" margin={{ top: 0, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid stroke={GRID} horizontal={false} />
                      <XAxis type="number" {...axis} tickFormatter={inrShort} />
                      <YAxis type="category" dataKey="label" {...axis} width={110} />
                      <Tooltip {...tooltipStyle} cursor={{ fill: 'rgba(0,0,0,0.04)' }}
                        formatter={(v, n, p) => [`${inr(v)} · ${p.payload.count}×`, 'Total']} />
                      <Bar dataKey="total" name="Total" fill={SLOT[1]} radius={[0, 4, 4, 0]} maxBarSize={14} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : <Empty />}
            </Section>
          </div>

          {/* ── 6. Budget vs actual + forecast ── */}
          <Section title="Budget vs actual"
            subtitle={d.forecast.applies
              ? `Spent so far, and where each department ends the year at its current pace · total budget ${inr(d.totalBudget)}`
              : `Total budget ${inr(d.totalBudget)}`}>
            {d.budgetRows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-[10px] uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="text-left py-1.5">Department</th><th className="text-right">Budget</th><th className="text-right">Spent</th>
                      <th className="text-left pl-3 w-[30%]">Used</th>
                      {d.forecast.applies && <th className="text-right">Year-end at this pace</th>}
                      <th className="text-right">Suggested next year</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {d.budgetRows.map((r) => (
                      <tr key={r.dept}>
                        <td className="py-2 font-semibold text-slate-800 whitespace-nowrap">{r.dept}</td>
                        <td className="text-right tabular-nums">{r.budget ? inr(r.budget) : <span className="text-slate-400">No budget</span>}</td>
                        <td className="text-right tabular-nums font-semibold">{inr(r.spent)}</td>
                        <td className="pl-3">
                          {r.budget ? (
                            <div className="flex items-center gap-2">
                              <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                                <div className="h-full rounded-full" style={{ width: `${Math.min(100, (r.used || 0) * 100)}%`, background: r.over ? CRITICAL : SLOT[0] }} />
                              </div>
                              <span className={`whitespace-nowrap font-semibold ${r.over ? 'text-red-700' : 'text-slate-600'}`}>
                                {r.over ? `⚠ Over · ${pct(r.used)}` : r.willOver && d.forecast.applies ? `🔸 ${pct(r.used)} · heading over` : pct(r.used)}
                              </span>
                            </div>
                          ) : <span className="text-slate-400">—</span>}
                        </td>
                        {d.forecast.applies && <td className="text-right tabular-nums text-slate-600">{inr(r.projected)}</td>}
                        <td className="text-right tabular-nums text-slate-800">{inr(r.suggested)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-[11px] text-slate-400 mt-2">Budget items dated in another year are left out; undated items count for every year. "Suggested next year" = this year's spend {d.forecast.applies ? 'projected to December' : ''}, rounded up to ₹1,000.</p>
              </div>
            ) : <Empty>No budget items or expenses for this year.</Empty>}
          </Section>

          {d.forecast.applies && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Kpi label="Projected income (Dec)" value={inr(d.forecast.income)} sub={`From ${t.monthsElapsed} months so far`} />
              <Kpi label="Projected expense (Dec)" value={inr(d.forecast.expense)} sub="Same monthly pace for the rest of the year" />
              <Kpi label={d.forecast.net >= 0 ? 'Projected surplus' : 'Projected deficit'} value={`${d.forecast.net < 0 ? '−' : ''}${inr(Math.abs(d.forecast.net))}`}
                sub="A simple run-rate estimate, not a promise" />
            </div>
          )}
        </>
      )}
    </div>
  )
}
