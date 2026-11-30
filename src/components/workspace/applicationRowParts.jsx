import { ChevronDown } from 'lucide-react'
import { TONES, stageText } from '../../utils/applicationRow'

// Shared pieces for application rows laid out like the Membership Onboarding
// Pipeline (components/caring/MembershipPipelineWidget.jsx): used by the per-type
// ribbons (ApplicationsProgressWidget). Levels come from
// utils/applicationProgress.js → applicationLevels.

/** Mini progress dots + "Stage X of Y • … Pending" (collapsed row). */
export function StageProgress({ levels, cur }) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <span className="flex items-center gap-0.5 flex-shrink-0" aria-hidden="true">
        {levels.map((l) => (
          <span key={l.key} className={`w-1.5 h-1.5 rounded-full ${l.state === 'done' ? 'bg-emerald-500'
            : l.state === 'blocked' ? 'bg-red-400'
            : cur?.key === l.key ? 'bg-amber-400 ring-2 ring-amber-100' : 'bg-slate-200'}`} />
        ))}
      </span>
      <span className={`text-xs truncate ${cur ? 'text-slate-600' : 'text-emerald-700 font-semibold'}`}>
        {cur ? `${stageText(levels, cur)} • ${cur.label} Pending` : `All ${levels.length} stages complete`}
      </span>
    </div>
  )
}

/** Level 1: the current stage's card. `actions` (optional) = inline controls for
 *  that stage, rendered under the title; clicks on them don't toggle the row. */
export function StageSummaryCard({ card, level, actions = null }) {
  if (!card) return null
  return (
    <div className={`mt-3 rounded-xl px-4 py-3 min-w-0 rol-accordion-slide-open ${TONES[card.tone]}`}>
      <div className="flex items-center gap-3 min-w-0">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold break-words">{card.title}</p>
          {card.detail && <p className="text-xs opacity-90 break-words mt-0.5">{card.detail}</p>}
        </div>
        {level === 'summary' && <span className="flex-shrink-0 text-xs font-semibold underline underline-offset-2 opacity-90 whitespace-nowrap">Full details ▾</span>}
      </div>
      {actions && <div className="mt-2.5 cursor-default" onClick={(ev) => ev.stopPropagation()}>{actions}</div>}
    </div>
  )
}

/** Level 2: every stage, one per line, with its note. `currentActions` (optional) =
 *  inline controls shown under the current stage. */
export function StageList({ levels, cur, currentActions = null }) {
  return (
    <ol className="space-y-1.5">
      {levels.map((l, i) => {
        const isCur = cur?.key === l.key
        const dot = l.state === 'done' ? 'bg-emerald-500 text-white'
          : l.state === 'blocked' ? 'bg-red-500 text-white'
          : isCur ? 'bg-amber-400 text-white ring-2 ring-amber-100'
          : 'bg-slate-200 text-slate-500'
        return (
          <li key={l.key} className="flex items-start gap-2.5">
            <span className={`mt-0.5 w-5 h-5 flex-shrink-0 rounded-full text-[10px] font-bold flex items-center justify-center ${dot}`}>
              {l.state === 'done' ? '✓' : l.state === 'blocked' ? '!' : i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`text-sm ${l.state === 'done' ? 'text-slate-700' : isCur ? 'text-slate-900 font-semibold' : 'text-slate-400'}`}>
                {l.label}{isCur && l.state !== 'blocked' ? ' — Pending' : ''}
              </p>
              {l.note && <p className="text-xs text-slate-500 break-words">{l.note}</p>}
              {isCur && currentActions && <div className="mt-2">{currentActions}</div>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** The row's chevron: down = collapsed, right = summary, up = full. */
export function RowChevron({ level, name }) {
  return (
    <button type="button" aria-expanded={level !== 'collapsed'}
      aria-label={`${level === 'collapsed' ? 'Show summary for' : level === 'summary' ? 'Show full details for' : 'Collapse'} ${name}`}
      className="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:bg-slate-100">
      <ChevronDown size={18} className={`transition-transform duration-200 ${level === 'full' ? 'rotate-180' : level === 'summary' ? '-rotate-90' : ''}`} />
    </button>
  )
}
