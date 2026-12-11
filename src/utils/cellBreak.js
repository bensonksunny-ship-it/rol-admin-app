// Cell meetings on an indefinite break (Dec 2026). Set / cleared only by a Cell
// Director or the Founder (setCellGroupBreak in services/firestore.js; mirrored in
// firestore.rules). A cell on break keeps its roster, reports and history, but is
// left out of Active Cells counts, missing / overdue report checks and reminders.
//
// Fields on cell_groups/{id}: onBreak (bool), breakSince (timestamp),
// breakSetBy / breakSetByName.

export const isCellOnBreak = (group) => group?.onBreak === true

// Active and meeting — the cells expected to file a weekly report.
export const isCellReporting = (group) => !!group && group.status !== 'inactive' && !isCellOnBreak(group)
