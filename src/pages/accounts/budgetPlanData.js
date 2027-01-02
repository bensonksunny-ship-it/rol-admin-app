// The figures behind the Founder's Budget Planner (Accounts → Budget). No React here.
import { getFinanceIncome, getFinanceExpense, getFinanceSavings } from '../../services/firestore'
import { countedExpense, expenseDept, expenseSheetYear, incomeGroup, reservesAt } from './insights/financeInsights'

export const inr = (n) => `${Math.round(Number(n) || 0) < 0 ? '−' : ''}₹${Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-IN')}`
/** Number boxes: no up/down arrows, and scrolling over one never changes its figure. */
export const PLAIN_NUMBER = '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none'
export const noScrollChange = (e) => e.currentTarget.blur()
export const num = (v) => Math.max(0, Number(v) || 0)
export const sumOf = (obj) => Object.values(obj || {}).reduce((s, v) => s + (Number(v) || 0), 0)

/** `part` as a share of `whole`: "12.5%", "under 0.1%", "0%". */
export function shareText(part, whole) {
  const p = whole > 0 && part > 0 ? (part / whole) * 100 : 0
  return p > 0 && p < 0.1 ? 'under 0.1%' : `${Math.round(p * 10) / 10}%`
}

/** "12% more than 2026" / "Same as 2026"; '' when that year had nothing to compare with. */
export function changeText(now, before, year) {
  if (!(before > 0)) return ''
  const p = Math.round(((now - before) / before) * 100)
  return p ? `${Math.abs(p)}% ${p > 0 ? 'more' : 'less'} than ${year}` : `Same as ${year}`
}

/**
 * Each department's expense: { years: [2027, 2026, 2025], byDept: { [department]: { [year]: amount } } }.
 * This year, last year and any of the 3 before with entries.
 */
export async function departmentSpending(thisYear) {
  const all = [0, 1, 2, 3, 4].map((n) => thisYear - n)
  // One day either side of a year can be filed under the other's month sheet, so the
  // whole span is read once and each expense placed by its sheet, like the Expense tab.
  const list = countedExpense(await getFinanceExpense({ startDate: new Date(thisYear - 4, 0, 1), endDate: new Date(thisYear + 1, 11, 31, 23, 59, 59) }))
  const lists = all.map((y) => list.filter((e) => expenseSheetYear(e) === y))
  const years = all.filter((y, i) => i < 2 || lists[i].length)
  const byDept = {}
  all.forEach((y, i) => lists[i].forEach((e) => {
    const d = (byDept[expenseDept(e)] ||= {})
    d[y] = (d[y] || 0) + (Number(e.amount) || 0)
  }))
  return { years, byDept }
}

/** Income by source for this year and the 3 before: { [year]: { [source]: amount } }. */
export async function incomeBySource(thisYear) {
  const years = [0, 1, 2, 3].map((n) => thisYear - n)
  const all = await Promise.all(years.map((year) => getFinanceIncome({ year })))
  return Object.fromEntries(years.map((y, i) => {
    const by = {}
    all[i].forEach((e) => { const g = incomeGroup(e.category); by[g] = (by[g] || 0) + (Number(e.amount) || 0) })
    return [y, by]
  }))
}

/** Savings reserves as of today. */
export async function reservesNow() {
  return reservesAt(await getFinanceSavings(), new Date().getFullYear())
}

/** What each department has asked for in its budget lines for `year` (no date = counted; disapproved = not). */
export function requestsByDept(items, year) {
  const by = {}
  items.forEach((i) => {
    if (i.status === 'disapproved' || !i.department) return
    const y = Number(String(i.expectedDate || '').slice(0, 4))
    if (y && y !== year) return
    const d = expenseDept({ department: i.department })
    by[d] = (by[d] || 0) + (Number(i.totalCost) || 0)
  })
  return by
}

const list = (names) => (names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', '))

/**
 * Things worth a second look before saving: [{ level: 'warn' | 'info', text }].
 * depts: [{ name, amount, base, asked }] with base = spent in `baseYear`, the last full year.
 */
export function pointsToCheck({ year, baseYear, expected, baseIncome, baseExpense, total, assigned, depts }) {
  const out = []
  const warn = (text) => out.push({ level: 'warn', text })
  const info = (text) => out.push({ level: 'info', text })
  if (baseExpense > baseIncome && baseIncome > 0) warn(`${baseYear} spending was ${inr(baseExpense - baseIncome)} more than its income.`)
  if (expected && assigned > expected) warn(`Department budgets are ${inr(assigned - expected)} more than the income expected in ${year}.`)
  else if (expected && total > expected) warn(`The total budget is ${inr(total - expected)} more than the income expected in ${year}.`)
  if (total && assigned > total) warn(`Department budgets are ${inr(assigned - total)} more than the total budget.`)
  if (baseIncome > 0 && expected > baseIncome * 1.15) warn(`Expected income is ${changeText(expected, baseIncome, baseYear)}.`)
  if (assigned) {
    const none = depts.filter((d) => !d.amount && d.base > 0)
    if (none.length) warn(`Spent in ${baseYear} but no budget yet: ${list(none.map((d) => d.name))}.`)
    const low = depts.filter((d) => d.amount && d.amount < d.base * 0.9)
    if (low.length) info(`Budget is over 10% below ${baseYear} spending: ${list(low.map((d) => d.name))}.`)
    const high = depts.filter((d) => d.base > 0 && d.amount > d.base * 1.25)
    if (high.length) info(`Budget is over 25% above ${baseYear} spending: ${list(high.map((d) => d.name))}.`)
    const short = depts.filter((d) => d.amount && d.asked > d.amount)
    if (short.length) info(`Asked for more than you assigned: ${list(short.map((d) => d.name))}.`)
  }
  return out
}
