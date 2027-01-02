// Finance → Insights (Founder only): pure aggregation over finance_income,
// finance_expense, finance_savings and finance_budget for one calendar year and the
// year before. No React here — InsightsPage.jsx renders what this returns.
// Spec: docs/superpowers/specs/2026-12-02-finance-insights-design.md
import { normalizeDepartmentName, EXPENSE_CATEGORIES, DEPARTMENT_NAME_ALIAS_NAMES } from '../../../constants/roles'
import { SAVINGS_FUNDS } from '../../../constants/savingsFunds'
import { isOnlineEntry, categorizeEntries } from '../income/incomeCategorize'
import { DEPT_ROWS } from '../tally/selectors'

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const amt = (e) => Number(e?.amount) || 0
const sum = (list) => list.reduce((s, e) => s + amt(e), 0)
const toDate = (d) => (d instanceof Date ? d : d?.toDate ? d.toDate() : d ? new Date(d) : null)
const yearOf = (e) => toDate(e.date)?.getFullYear()
const monthOf = (e) => toDate(e.date)?.getMonth()
const pctChange = (now, before) => (before ? (now - before) / Math.abs(before) : null)

// Expense: pending payout requests are not spending yet (same rule as Tally).
export const countedExpense = (list) => list.filter((e) => e.status !== 'pending')
// Department names are matched whatever their capitals / spacing, and by the Tally
// sheet's other spellings ('HR', 'Missions'), so one department is never two rows.
const plain = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase()
const DEPT_BY_NAME = new Map([...EXPENSE_CATEGORIES, ...DEPARTMENT_NAME_ALIAS_NAMES].map((n) => [plain(n), normalizeDepartmentName(n)]))
DEPT_ROWS.forEach(({ label, match }) => {
  const canon = [label, ...match].map((n) => DEPT_BY_NAME.get(plain(n))).find(Boolean)
  if (canon) [label, ...match].forEach((n) => { if (!DEPT_BY_NAME.has(plain(n))) DEPT_BY_NAME.set(plain(n), canon) })
})
export const expenseDept = (e) => {
  const name = String(e.department || '').trim() || String(e.category || '').trim()
  return DEPT_BY_NAME.get(plain(name)) || name || 'Unassigned'
}
/** The year an expense counts in: the month sheet it was filed under, else its date — as on the Expense tab. */
export const expenseSheetYear = (e) => (e.sheetYear != null && e.sheetMonth != null ? Number(e.sheetYear) : yearOf(e))

// Income categories → the groups the charts show (fixed order = fixed colour slot).
export const INCOME_GROUPS = ['Tithes', 'Offerings', 'Contributions', 'Support from ROLCC', 'RSM / RFF', 'Other']
// Grouped exactly as the Income page's sections (categorizeEntries), including the old
// category names it still reads: 'DON U' = Support from ROLCC, 'Tithe' = Tithe - English.
const SECTION_GROUP = {
  titheEnglish: 'Tithes', titheTamil: 'Tithes', englishOffering: 'Offerings', tamilOffering: 'Offerings', onlineOffering: 'Offerings',
  contribution: 'Contributions', supportFromROLCC: 'Support from ROLCC', rsm: 'RSM / RFF', otherIncome: 'Other',
}
const groupCache = new Map()
export function incomeGroup(category) {
  if (!groupCache.has(category)) {
    const section = Object.entries(categorizeEntries([{ category }])).find(([, list]) => list.length)?.[0]
    groupCache.set(category, SECTION_GROUP[section] || 'Other')
  }
  return groupCache.get(category)
}
const isSundayGiving = (e) => {
  const g = incomeGroup(e.category)
  return g === 'Tithes' || g === 'Offerings'
}

/** Expense item text → a grouping key ("Petrol 500" / "petrol." → "petrol"). */
export function itemKey(item) {
  return String(item || '')
    .toLowerCase()
    .replace(/[0-9₹]+/g, ' ')
    .replace(/[^\p{L}\p{M}\s&]/gu, ' ')
    .replace(/\b(for|the|and|of|to|rs|inr|bill|no)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase())

const monthly = (list) => {
  const m = Array(12).fill(0)
  list.forEach((e) => { const i = monthOf(e); if (i >= 0) m[i] += amt(e) })
  return m
}

/** Reserve balance of the real savings funds as of the end of `year`. */
export function reservesAt(savings, year) {
  const end = new Date(year, 11, 31, 23, 59, 59)
  return savings
    .filter((s) => SAVINGS_FUNDS.includes(s.fund) && toDate(s.date) && toDate(s.date) <= end)
    .reduce((t, s) => t + (s.type === 'withdrawal' ? -amt(s) : amt(s)), 0)
}

/**
 * Everything the Insights page shows for `year`.
 * income / expense hold entries of both `year` and `year - 1`.
 */
/**
 * Which months of `year` the year-on-year comparison uses.
 * - A past year: all 12.
 * - The running year: only the months whose Income AND Expense entry the finance
 *   team has marked completed ("Mark entry completed" → finance_month_unlocks
 *   `completed: true`; doc ids 'yyyy-MM' for expense, 'income_yyyy-MM' for income),
 *   so half-entered months don't make this year look smaller than it is.
 *   If no month is completed yet, the months so far are used instead.
 */
export function comparisonMonths({ year, isCurrent, monthsElapsed, monthLocks = {} }) {
  const all = [...Array(12).keys()]
  const key = (i) => `${year}-${String(i + 1).padStart(2, '0')}`
  const incomeDone = all.filter((i) => monthLocks[`income_${key(i)}`]?.completed === true)
  const expenseDone = all.filter((i) => monthLocks[key(i)]?.completed === true)
  if (!isCurrent) return { months: all, source: 'full', incomeDone, expenseDone }
  const both = incomeDone.filter((i) => expenseDone.includes(i))
  if (both.length) return { months: both, source: 'completed', incomeDone, expenseDone }
  return { months: all.slice(0, monthsElapsed || 12), source: 'elapsed', incomeDone, expenseDone }
}

/** "Jan–Sep" for a run from January, else "Jan, Feb, Apr". */
export function monthsLabel(list) {
  if (!list.length) return '—'
  if (list.length === 12) return 'Jan–Dec'
  const contiguous = list.every((m, i) => i === 0 || m === list[i - 1] + 1)
  return contiguous ? (list.length === 1 ? MONTHS[list[0]] : `${MONTHS[list[0]]}–${MONTHS[list[list.length - 1]]}`) : list.map((m) => MONTHS[m]).join(', ')
}

export function buildInsights({ year, income = [], expense = [], savings = [], budget = [], monthLocks = {}, now = new Date() }) {
  const incNow = income.filter((e) => yearOf(e) === year)
  const incPrev = income.filter((e) => yearOf(e) === year - 1)
  const exAll = countedExpense(expense)
  const exNow = exAll.filter((e) => yearOf(e) === year)
  const exPrev = exAll.filter((e) => yearOf(e) === year - 1)

  // Months that have happened: the whole year for a past year, up to this month now.
  const isCurrent = year === now.getFullYear()
  const monthsElapsed = year < now.getFullYear() ? 12 : isCurrent ? now.getMonth() + 1 : 0
  // Both years are compared over the same months: for the running year, only the
  // months whose entries are marked completed (see comparisonMonths).
  const compare = comparisonMonths({ year, isCurrent, monthsElapsed, monthLocks })
  compare.label = monthsLabel(compare.months)
  const sameSpan = (list) => list.filter((e) => compare.months.includes(monthOf(e)))

  const totals = {
    income: sum(incNow), expense: sum(exNow),
    incomePrev: sum(incPrev), expensePrev: sum(exPrev),
    // Comparison basis: this year and last year over the same (completed) months.
    incomeCmp: sum(sameSpan(incNow)), expenseCmp: sum(sameSpan(exNow)),
    incomePrevSameSpan: sum(sameSpan(incPrev)), expensePrevSameSpan: sum(sameSpan(exPrev)),
    compare,
  }
  totals.net = totals.income - totals.expense
  totals.netCmp = totals.incomeCmp - totals.expenseCmp
  totals.netPrevSameSpan = totals.incomePrevSameSpan - totals.expensePrevSameSpan
  totals.savingsRate = totals.income ? totals.net / totals.income : null
  totals.savingsRatePrev = totals.incomePrevSameSpan ? totals.netPrevSameSpan / totals.incomePrevSameSpan : null
  totals.reserves = reservesAt(savings, year)
  totals.reservesPrev = reservesAt(savings, year - 1)
  totals.avgMonthlyExpense = monthsElapsed ? totals.expense / monthsElapsed : 0
  totals.runwayMonths = totals.avgMonthlyExpense ? totals.reserves / totals.avgMonthlyExpense : null
  totals.monthsElapsed = monthsElapsed
  // The running year is "so far" even in December (the month isn't over yet).
  totals.isPartYear = isCurrent && monthsElapsed > 0
  totals.change = {
    income: pctChange(totals.incomeCmp, totals.incomePrevSameSpan),
    expense: pctChange(totals.expenseCmp, totals.expensePrevSameSpan),
    net: pctChange(totals.netCmp, totals.netPrevSameSpan),
    reserves: pctChange(totals.reserves, totals.reservesPrev),
  }

  // ── Monthly trend ──
  const incM = monthly(incNow), exM = monthly(exNow), incPM = monthly(incPrev), exPM = monthly(exPrev)
  let cum = 0, cumPrev = 0
  const months = MONTHS.map((label, i) => {
    cum += incM[i] - exM[i]
    cumPrev += incPM[i] - exPM[i]
    const future = isCurrent && i >= monthsElapsed
    return {
      label, income: incM[i], expense: exM[i], net: incM[i] - exM[i],
      incomePrev: incPM[i], expensePrev: exPM[i],
      cumNet: future ? null : cum, cumNetPrev: cumPrev, future,
    }
  })
  const deficitMonths = months.filter((m) => !m.future && (m.income || m.expense) && m.net < 0)

  // ── Income ──
  const groupTotals = (list) => Object.fromEntries(INCOME_GROUPS.map((g) => [g, sum(list.filter((e) => incomeGroup(e.category) === g))]))
  const gNow = groupTotals(incNow), gNowCmp = groupTotals(sameSpan(incNow)), gPrev = groupTotals(sameSpan(incPrev))
  const incomeByGroup = INCOME_GROUPS
    .map((g) => ({ group: g, amount: gNow[g], prev: gPrev[g], share: totals.income ? gNow[g] / totals.income : 0, change: pctChange(gNowCmp[g], gPrev[g]) }))
    .filter((r) => r.amount || r.prev)
  const incomeMix = MONTHS.map((label, i) => {
    const row = { label }
    INCOME_GROUPS.forEach((g) => { row[g] = sum(incNow.filter((e) => monthOf(e) === i && incomeGroup(e.category) === g)) })
    return row
  })
  const online = sum(incNow.filter(isOnlineEntry))
  const cashOnline = { online, cash: totals.income - online, onlineShare: totals.income ? online / totals.income : 0 }
  const prevOnline = sum(incPrev.filter(isOnlineEntry))
  cashOnline.onlineSharePrev = totals.incomePrev ? prevOnline / totals.incomePrev : null

  // Sunday giving: offerings + tithes, bucketed to the Sunday on or before each date.
  const byWeek = new Map()
  incNow.filter(isSundayGiving).forEach((e) => {
    const d = toDate(e.date); if (!d) return
    const sun = new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay())
    const k = sun.getTime()
    byWeek.set(k, (byWeek.get(k) || 0) + amt(e))
  })
  const weeks = [...byWeek].sort((a, b) => a[0] - b[0])
  const sundayGiving = weeks.map(([t, v], i) => {
    const win = weeks.slice(Math.max(0, i - 3), i + 1)
    return {
      label: new Date(t).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
      amount: v,
      avg4: Math.round(win.reduce((s, [, x]) => s + x, 0) / win.length),
    }
  })
  const avgSunday = weeks.length ? weeks.reduce((s, [, v]) => s + v, 0) / weeks.length : 0

  // ── Departments ──
  const deptTotals = (list) => {
    const m = new Map()
    list.forEach((e) => { const d = expenseDept(e); m.set(d, (m.get(d) || 0) + amt(e)) })
    return m
  }
  const dNow = deptTotals(exNow), dNowCmp = deptTotals(sameSpan(exNow)), dPrev = deptTotals(sameSpan(exPrev))
  const depts = [...new Set([...dNow.keys(), ...dPrev.keys()])]
    .map((d) => ({
      dept: d, amount: dNow.get(d) || 0, prev: dPrev.get(d) || 0,
      share: totals.expense ? (dNow.get(d) || 0) / totals.expense : 0,
      change: pctChange(dNowCmp.get(d) || 0, dPrev.get(d) || 0),
      months: monthly(exNow.filter((e) => expenseDept(e) === d)),
    }))
    .filter((r) => r.amount || r.prev)
    .sort((a, b) => b.amount - a.amount)
  // Stacked monthly: top 7 departments keep their own colour slot; the rest fold into "Other".
  const topDepts = depts.filter((d) => d.amount > 0).slice(0, 7).map((d) => d.dept)
  const deptMix = MONTHS.map((label, i) => {
    const row = { label, Other: 0 }
    depts.forEach((d) => {
      if (topDepts.includes(d.dept)) row[d.dept] = d.months[i]
      else row.Other += d.months[i]
    })
    return row
  })
  const hasOtherDept = depts.some((d) => !topDepts.includes(d.dept) && d.amount > 0)
  const heatMax = Math.max(0, ...depts.flatMap((d) => d.months))

  // ── Repeated items ──
  const items = new Map()
  exNow.forEach((e) => {
    const k = itemKey(e.item || e.description)
    if (!k) return
    const r = items.get(k) || { key: k, label: titleCase(k), count: 0, total: 0, depts: new Set(), last: null }
    r.count += 1
    r.total += amt(e)
    r.depts.add(expenseDept(e))
    const d = toDate(e.date)
    if (d && (!r.last || d > r.last)) r.last = d
    items.set(k, r)
  })
  const itemRows = [...items.values()].map((r) => ({ ...r, avg: r.count ? r.total / r.count : 0, depts: [...r.depts] }))
  const repeatedItems = itemRows.filter((r) => r.count > 1).sort((a, b) => b.count - a.count || b.total - a.total).slice(0, 15)
  const costliestItems = [...itemRows].sort((a, b) => b.total - a.total).slice(0, 10)

  // ── Budget vs actual + forecast ──
  const budgetFor = new Map()
  budget.forEach((b) => {
    const when = b.expectedDate ? new Date(b.expectedDate) : null
    if (when && !isNaN(when) && when.getFullYear() !== year) return
    const d = normalizeDepartmentName(b.department) || 'Unassigned'
    budgetFor.set(d, (budgetFor.get(d) || 0) + (Number(b.totalCost) || 0))
  })
  const project = (v) => (isCurrent && monthsElapsed ? (v / monthsElapsed) * 12 : v)
  const budgetRows = [...new Set([...budgetFor.keys(), ...dNow.keys()])]
    .map((d) => {
      const spent = dNow.get(d) || 0
      const b = budgetFor.get(d) || 0
      const projected = project(spent)
      return {
        dept: d, budget: b, spent, used: b ? spent / b : null, projected,
        over: b > 0 && spent > b, willOver: b > 0 && projected > b && spent <= b,
        suggested: Math.ceil(projected / 1000) * 1000,
      }
    })
    .filter((r) => r.budget || r.spent)
    .sort((a, b) => (b.budget || b.spent) - (a.budget || a.spent))
  const forecast = {
    income: project(totals.income), expense: project(totals.expense),
    applies: isCurrent && monthsElapsed > 0 && monthsElapsed < 12,
  }
  forecast.net = forecast.income - forecast.expense
  const totalBudget = [...budgetFor.values()].reduce((a, b) => a + b, 0)

  // ── Key findings (plain sentences) ──
  const inr = (n) => `₹${Math.round(n).toLocaleString('en-IN')}`
  const pct = (x) => `${Math.round(Math.abs(x) * 100)}%`
  const findings = []
  if (totals.income || totals.expense) {
    findings.push(totals.net >= 0
      ? { tone: 'good', text: `Income covered expense with ${inr(totals.net)} left over (${pct(totals.savingsRate || 0)} of income)${totals.isPartYear ? ' so far this year' : ''}.` }
      : { tone: 'bad', text: `Expense exceeded income by ${inr(-totals.net)}${totals.isPartYear ? ' so far this year' : ''}.` })
  }
  if (totals.change.income != null && totals.change.expense != null && totals.change.expense > totals.change.income + 0.05) {
    findings.push({ tone: 'bad', text: `Expense is growing faster than income (${totals.change.expense >= 0 ? '+' : '−'}${pct(totals.change.expense)} vs ${totals.change.income >= 0 ? '+' : '−'}${pct(totals.change.income)} on last year).` })
  }
  if (deficitMonths.length) findings.push({ tone: 'warn', text: `${deficitMonths.length} month${deficitMonths.length > 1 ? 's' : ''} ran a deficit: ${deficitMonths.map((m) => m.label).join(', ')}.` })
  if (depts[0]?.amount) findings.push({ tone: 'info', text: `${depts[0].dept} is the largest spender at ${inr(depts[0].amount)} (${pct(depts[0].share)} of all expense).` })
  const jump = depts.filter((d) => d.prev >= 5000 && d.change != null && d.change > 0.3).sort((a, b) => b.change - a.change)[0]
  if (jump) findings.push({ tone: 'warn', text: `${jump.dept} spending is up ${pct(jump.change)} on last year (${inr(jump.prev)} → ${inr(jump.amount)}).` })
  if (repeatedItems[0]) findings.push({ tone: 'info', text: `Most repeated expense: "${repeatedItems[0].label}", ${repeatedItems[0].count} times, ${inr(repeatedItems[0].total)} in total.` })
  if (totals.runwayMonths != null) findings.push({ tone: totals.runwayMonths >= 6 ? 'good' : totals.runwayMonths >= 3 ? 'warn' : 'bad', text: `Reserves of ${inr(totals.reserves)} would cover about ${totals.runwayMonths.toFixed(1)} months of average spending.` })
  const overs = budgetRows.filter((r) => r.over)
  if (overs.length) findings.push({ tone: 'bad', text: `Over budget: ${overs.map((r) => r.dept).join(', ')}.` })
  const willOvers = forecast.applies ? budgetRows.filter((r) => r.willOver) : []
  if (willOvers.length) findings.push({ tone: 'warn', text: `On course to exceed budget by year end: ${willOvers.map((r) => r.dept).join(', ')}.` })
  if (forecast.applies) findings.push({ tone: forecast.net >= 0 ? 'good' : 'bad', text: `At this pace the year ends with ${inr(forecast.income)} income and ${inr(forecast.expense)} expense (${forecast.net >= 0 ? 'surplus' : 'deficit'} ${inr(Math.abs(forecast.net))}).` })

  const report = buildAnnualReport({ year, totals, months, totalBudget, isCurrent, monthsElapsed })

  return {
    totals, months, incomeByGroup, incomeMix, cashOnline, sundayGiving, avgSunday,
    depts, topDepts, deptMix, hasOtherDept, heatMax,
    repeatedItems, costliestItems, budgetRows, totalBudget, forecast, findings, report,
  }
}

// ── Annual Financial Report (Findings · Analysis Table · Year-over-Year) ──────────

/**
 * Quarters, monthly averages and the previous-year comparison, laid out like the
 * church's annual financial report. Totals are everything entered so far; the
 * averages and every comparison use the comparison months (comparisonMonths).
 */
function buildAnnualReport({ year, totals, months, totalBudget, isCurrent, monthsElapsed }) {
  const activeMonths = monthsElapsed || 12
  const quarters = [0, 1, 2, 3]
    .filter((q) => !isCurrent || q * 3 < monthsElapsed)
    .map((q) => {
      const ms = months.slice(q * 3, q * 3 + 3).filter((m) => !m.future)
      const income = ms.reduce((s, m) => s + m.income, 0)
      const expense = ms.reduce((s, m) => s + m.expense, 0)
      return { label: `Q${q + 1}`, span: `${MONTHS[q * 3]}–${MONTHS[q * 3 + 2]}`, income, expense, net: income - expense, partial: isCurrent && (q + 1) * 3 > monthsElapsed }
    })
  const pick = (key, dir) => quarters.length
    ? quarters.reduce((best, q) => (dir > 0 ? q[key] > best[key] : q[key] < best[key]) ? q : best)
    : null
  const worstNet = pick('net', -1)
  const bestNet = pick('net', 1)

  // Everything compared is measured over the comparison months (all 12 for a past
  // year; the completed months for the running year — see comparisonMonths), the
  // same months for both years, so averages aren't pulled down by half-entered months.
  const cmp = totals.compare
  const n = cmp.months.length || 1
  const avgExpense = totals.expenseCmp / n
  const avgIncome = totals.incomeCmp / n
  const avgExpensePrev = totals.expensePrevSameSpan / n
  const avgIncomePrev = totals.incomePrevSameSpan / n
  const change = (now, before) => ({ diff: now - before, pct: before ? (now - before) / Math.abs(before) : null })
  const shareBase = totals.incomePrevSameSpan + totals.incomeCmp

  return {
    year, activeMonths, isPartYear: totals.isPartYear,
    compare: cmp, avgMonths: n,
    basisLabel: cmp.source === 'full' ? 'full years'
      : cmp.source === 'completed' ? `the ${n} completed month${n > 1 ? 's' : ''} (${cmp.label}) of both years`
      : `${cmp.label} of both years (no month marked completed yet)`,
    quarters,
    highestIncome: pick('income', 1), lowestIncome: pick('income', -1),
    highestExpense: pick('expense', 1), lowestExpense: pick('expense', -1),
    deficitQuarter: worstNet && worstNet.net < 0 ? worstNet : null, lowestSurplusQuarter: worstNet && worstNet.net >= 0 ? worstNet : null,
    surplusQuarter: bestNet && bestNet.net > 0 ? bestNet : null,
    totalBudget,
    analysis: { totalExpense: totals.expense, avgExpense, totalIncome: totals.income, avgIncome },
    yoy: {
      prevYear: year - 1,
      expense: change(totals.expenseCmp, totals.expensePrevSameSpan),
      income: change(totals.incomeCmp, totals.incomePrevSameSpan),
      avgExpense: change(avgExpense, avgExpensePrev),
      avgIncome: change(avgIncome, avgIncomePrev),
      incomeShare: shareBase ? { prev: totals.incomePrevSameSpan / shareBase, now: totals.incomeCmp / shareBase } : null,
      hasPrev: !!(totals.incomePrev || totals.expensePrev),
    },
  }
}

/**
 * Where the closing-balance sum must start, mirroring the Tally tab: the latest
 * manual opening balance (finance_tally anchor) on or before January of year+1,
 * else 1 Jan 2000 with a zero base.
 */
export function closingBalanceBase(anchors, year) {
  const nextKey = `${year + 1}-01`
  const base = [...(anchors || [])].filter((a) => a.monthKey <= nextKey).sort((a, b) => a.monthKey.localeCompare(b.monthKey)).pop() || null
  if (base && base.monthKey === nextKey) return { exact: Number(base.openingBalance) || 0 }
  const start = base ? new Date(Number(base.monthKey.slice(0, 4)), Number(base.monthKey.slice(5, 7)) - 1, 1) : new Date(2000, 0, 1)
  return { start, base: base ? Number(base.openingBalance) || 0 : 0, anchorKey: base?.monthKey || null }
}

/** Balance at 31 Dec of `year` = Tally's opening balance for January of year+1. */
export function closingBalance({ base, income = [], expense = [], savings = [], start, end }) {
  const inRange = (d) => { const x = toDate(d); return x && x >= start && x <= end }
  const reserved = savings
    .filter((s) => SAVINGS_FUNDS.includes(s.fund) && inRange(s.date))
    .reduce((t, s) => t + (s.type === 'withdrawal' ? -amt(s) : amt(s)), 0)
  return base + sum(income) - sum(countedExpense(expense)) - reserved
}
