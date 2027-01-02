import { useEffect, useState } from 'react'
import { getAssignedBudgets } from '../../services/firestore'

const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`

/**
 * A department's Budget page: the yearly amount the Founder assigned to it (this year,
 * and next year once set). Only its own — never the church total or a percentage, which
 * would give the total away. Hidden for anyone the rules don't let read it.
 */
export default function AssignedBudgetCard({ department }) {
  const [data, setData] = useState(null) // { department, budgets } | { department, error }
  useEffect(() => {
    let on = true
    const y = new Date().getFullYear()
    getAssignedBudgets(department, [y, y + 1])
      .then((budgets) => { if (on) setData({ department, budgets }) })
      .catch((e) => {
        if (e?.code !== 'permission-denied') console.error('Assigned budget', e)
        if (on) setData({ department, error: e?.code === 'permission-denied' ? 'denied' : 'failed' })
      })
    return () => { on = false }
  }, [department])

  if (data?.department !== department || data.error === 'denied') return null
  const thisYear = new Date().getFullYear()
  const shown = (data.budgets || []).filter((b) => b.amount || b.year === thisYear)
  return (
    <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
      <h3 className="text-sm font-bold text-slate-800">Budget assigned to {department}</h3>
      {data.error ? <p className="mt-1 text-sm text-red-600">Could not load it. Refresh the page to try again.</p> : (
        <dl className="mt-2 flex flex-wrap gap-x-10 gap-y-2">
          {shown.map((b) => (
            <div key={b.year}>
              <dt className="text-xs text-slate-500">{b.year}</dt>
              <dd className={b.amount ? 'text-xl font-bold text-indigo-700 tabular-nums' : 'text-sm text-slate-500'}>{b.amount ? inr(b.amount) : 'Not assigned yet'}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}
