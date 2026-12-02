# Finance → Insights (Founder only) — design

**Date:** 2026-12-02
**Route:** `/department/accounts?tab=insights` (new hub tab, after Summary)
**Audience:** Founder only. `filterTabsForUser` drops `insights` for everyone else.

## Goal
One page that shows the real financial condition of a **calendar year** (Jan–Dec),
compared with the year before, so the Founder can decide next year's priorities
and budgets.

## Data (read-only, no new collections, no rules change)
| Source | Use |
|---|---|
| `finance_income` (`getFinanceIncome({startDate,endDate})`) | selected year + previous year |
| `finance_expense` (`getFinanceExpense`) | same; **pending payout requests excluded** (same as Tally) |
| `finance_savings` (`getFinanceSavings`) | reserve balances of the 3 `SAVINGS_FUNDS` at year end |
| `finance_budget` (`getFinanceBudgetItems`) | budget per department; items with an `expectedDate` in another year are left out, undated items count for every year |

Department of an expense = `normalizeDepartmentName(e.department || e.category)`.
Income groups: Tithes, Offerings, Contributions, Support from ROLCC, RSM / RFF, Other.

## Sections
1. **Health overview.** KPI tiles, each with the change vs last year:
   - Income, Expense, Net surplus/deficit and Savings rate.
   - Reserves (fund balances at year end) and Runway (reserves ÷ average monthly expense).
   - Auto-written key findings (plain sentences).
2. **Trends.**
   - Monthly income vs expense (grouped bars).
   - Monthly net surplus/deficit (diverging bars).
   - Cumulative net for this year vs last year (2 lines).
3. **Income deep-dive.**
   - Income by group, with share and YoY.
   - Monthly income mix (stacked bars).
   - Cash vs Online split.
   - Sunday giving trend (offerings + tithes per Sunday, with a 4-week average).
4. **Department-wise expense.**
   - Ranked departments with share and YoY.
   - Department × month heatmap (single-hue sequential).
   - Monthly spend of the top 7 departments plus Other (stacked bars).
5. **Most repeated expense items.** Items normalised (lower-case, numbers and
   punctuation stripped), ranked by how often they repeat, with times, total, average,
   departments and last date. A second ranking by total amount.
6. **Budget vs actual + forecast.**
   - Per department: budget, spent, % used, over/under (status icon + label), year-end projection.
   - A suggested next-year budget (the projection, rounded up to ₹1,000).
   - Year-end projection of income and expense from the run rate (current year only).

## Chart rules (dataviz skill)
- Reference categorical palette in fixed slot order, with no cycling; a 9th series folds into "Other".
- No dual axis.
- Legend for any chart with 2+ series, and a tooltip on every chart.
- Thin bars with 4px rounded ends.
- Over-budget uses the status critical colour with ⚠ and a label, never colour alone.
- The monthly table view is available under the trends chart.

## Files
- `src/pages/accounts/insights/financeInsights.js`: pure aggregation (no React).
- `src/pages/accounts/InsightsPage.jsx`: the page (Recharts).
- Touched: `constants/departmentTabs.js` (tab list), `utils/departmentSubpages.js` (Founder gate), `pages/DepartmentHub.jsx` (render).

## Out of scope
- Financial-year (Apr–Mar) view.
- Exports.
- Editing anything from this page.
