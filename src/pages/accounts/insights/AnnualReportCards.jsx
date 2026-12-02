import { Printer } from 'lucide-react'
import { CHURCH_HEADER, reportLines } from './annualReport'

/**
 * Finance → Insights: the Annual Financial Report block, laid out like the church's
 * annual financial report — numbered Findings, the Analysis Table and the
 * Previous Year – Selected Year Comparison — plus a Print / Export (PDF) that opens
 * the same three parts on a clean A4 sheet under the church header. The on-screen
 * cards and the printed sheet are built from the same lines (reportLines), so
 * they always say the same thing.
 */

function Card({ title, children, right }) {
  return (
    <section className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:p-5 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h3 className="text-sm font-bold text-slate-900">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  )
}

export default function AnnualReportCards({ report, closing, onPrint }) {
  const { findings, analysis, yoy } = reportLines(report, closing)
  const y = report.year
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">{CHURCH_HEADER}</p>
          <h3 className="text-base font-black text-slate-900">Annual Financial Report {y}{report.isPartYear ? ' (year to date)' : ''}</h3>
        </div>
        <button type="button" onClick={onPrint} data-print-hide
          className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl bg-[#005044] text-white text-xs font-bold hover:bg-[#003d34] shadow-sm">
          <Printer size={16} aria-hidden="true" /> Print / Export Report (PDF)
        </button>
      </div>

      <Card title={`Findings ${y}`}>
        <ol className="space-y-2">
          {findings.map((f, i) => (
            <li key={i} className="flex gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2">
              <span className="w-6 h-6 flex-shrink-0 rounded-full bg-[#005044] text-white text-[11px] font-bold flex items-center justify-center">{i + 1}</span>
              <div className="min-w-0 flex-1 sm:flex sm:items-baseline sm:justify-between sm:gap-4">
                <p className="text-xs font-semibold text-slate-600">{f.label}</p>
                <div className="sm:text-right min-w-0">
                  <p className="text-sm font-bold text-slate-900 break-words">{f.value}</p>
                  {f.note && <p className="text-[11px] text-slate-500 break-words">{f.note}</p>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card title={`Analysis table ${y}`}>
          <table className="w-full text-sm">
            <tbody className="divide-y divide-slate-100">
              {analysis.map((a) => (
                <tr key={a.label}>
                  <td className="py-2 pr-3 text-slate-600">{a.label}{a.note && <span className="block text-[11px] text-slate-400">{a.note}</span>}</td>
                  <td className="py-2 text-right font-bold tabular-nums text-slate-900 whitespace-nowrap">{a.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title={`Previous year – selected year comparison (${y - 1} → ${y})`}>
          {yoy.length ? (
            <ol className="space-y-2">
              {yoy.map((c, i) => (
                <li key={c.label} className="flex gap-3">
                  <span className="w-5 flex-shrink-0 text-xs font-bold text-slate-400 pt-0.5">{i + 1}.</span>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-600">{c.label}</p>
                    <p className="text-sm font-bold text-slate-900 break-words">{c.value}</p>
                    {c.note && <p className="text-[11px] text-slate-400">{c.note}</p>}
                  </div>
                </li>
              ))}
            </ol>
          ) : <p className="py-6 text-center text-sm text-slate-400">No entries for {y - 1} to compare with.</p>}
        </Card>
      </div>
    </div>
  )
}

