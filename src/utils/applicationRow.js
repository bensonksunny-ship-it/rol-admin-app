// Helpers for application rows laid out like the Membership Onboarding Pipeline
// (components/workspace/applicationRowParts.jsx holds the matching components).
// Levels come from utils/applicationProgress.js → applicationLevels.

export const ROW_CLS = 'bg-white border border-slate-200/80 hover:border-slate-300 rounded-xl px-4 py-3 shadow-sm hover:shadow transition-all cursor-pointer my-2'

// Row click cycles: one line → current-stage card → full details → one line.
export const NEXT_LEVEL = { collapsed: 'summary', summary: 'full', full: 'collapsed' }

export const TONES = {
  green: 'bg-emerald-600 text-white',
  amber: 'bg-amber-50 text-amber-900 border border-amber-200',
  sky: 'bg-sky-600 text-white',
  orange: 'bg-orange-50 text-orange-900 border border-orange-300',
  red: 'bg-red-50 text-red-800 border border-red-200',
}

export const stageText = (levels, cur) => `Stage ${levels.indexOf(cur) + 1} of ${levels.length}`

/** The one status worth surfacing on a collapsed row (most urgent first), or null. */
export function priorityBadge(app, cur) {
  if (app.status === 'rejected') return { label: 'Not approved', cls: 'bg-red-100 text-red-700 border-red-200' }
  if (app.pipeline?.completed?.at) return { label: 'Completed', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' }
  if (app.closedAt) return { label: 'Closed', cls: 'bg-slate-100 text-slate-600 border-slate-200' }
  if (app.status === 'info_requested') return { label: 'More info requested', cls: 'bg-orange-100 text-orange-800 border-orange-200' }
  // Marriage "Suggest Change" requests waiting for Caring.
  const changes = (app.changeRequests || []).filter((r) => r.status === 'pending').length
  if (changes) return { label: `${changes} change${changes > 1 ? 's' : ''} to review`, cls: 'bg-violet-100 text-violet-800 border-violet-200' }
  if (app.cellLeaderRequest?.status === 'Requested') return { label: 'Cell Leader Sign-off Requested', cls: 'bg-sky-100 text-sky-800 border-sky-200' }
  if (cur?.state === 'blocked') return { label: cur.note || 'Blocked', cls: 'bg-red-100 text-red-700 border-red-200' }
  if (app.status === 'pending') return { label: 'Link sent', cls: 'bg-slate-100 text-slate-600 border-slate-200' }
  return null
}

/** Card for the current stage (accordion level 1): { tone, title, detail }. */
export function stageSummaryCard(app, levels, cur) {
  if (app.status === 'rejected') return { tone: 'red', title: 'Not approved', detail: app.decidedBy ? `by ${app.decidedBy}` : '' }
  if (!cur) return { tone: 'green', title: `✔ All ${levels.length} stages complete`, detail: '' }
  if (app.status === 'info_requested') return { tone: 'orange', title: 'More information requested', detail: 'Waiting for the applicant.' }
  return { tone: cur.state === 'blocked' ? 'red' : 'amber', title: `${stageText(levels, cur)}: ${cur.label}`, detail: cur.note || '' }
}
