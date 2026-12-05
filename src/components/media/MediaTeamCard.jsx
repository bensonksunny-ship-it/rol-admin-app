import { useState } from 'react'
import { MoreVertical, Eye, Pencil, Link2, Trash2 } from 'lucide-react'
import { getMemberDisplayName } from '../../utils/displayName'

// Media → The Team member card, laid out like the Worship Team's card
// (DepartmentWorship.jsx → WorshipMemberCard): a pastel Bento tile with the
// everyday Display Name + a ⋮ menu on top, a one-line tenure note, and a compact
// pill row at the bottom. The full sub-department list, attendance and assignments
// live in the member's record (tap the card), so every card stays the same height.
// Internal ids are never shown.
const TINTS = [
  { bg: 'from-sky-100 to-indigo-100', ring: 'ring-indigo-200/70', text: 'text-indigo-950' },
  { bg: 'from-rose-100 to-pink-100', ring: 'ring-pink-200/70', text: 'text-rose-950' },
  { bg: 'from-emerald-100 to-teal-100', ring: 'ring-teal-200/70', text: 'text-emerald-950' },
  { bg: 'from-violet-100 to-fuchsia-100', ring: 'ring-fuchsia-200/70', text: 'text-violet-950' },
  { bg: 'from-cyan-100 to-sky-100', ring: 'ring-sky-200/70', text: 'text-cyan-950' },
  { bg: 'from-lime-100 to-emerald-100', ring: 'ring-emerald-200/70', text: 'text-emerald-950' },
  { bg: 'from-purple-100 to-indigo-100', ring: 'ring-purple-200/70', text: 'text-purple-950' },
  { bg: 'from-orange-50 to-rose-100', ring: 'ring-rose-200/70', text: 'text-rose-950' },
]
const hashString = (s) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

/**
 * subDepts: the member's live sub-department names (first one shows on the card).
 * tenure: short "Since 03/2024 · 2 yrs 4 mos" text, worked out by the caller.
 * Actions are optional: a menu item shows only when its handler is given.
 */
export default function MediaTeamCard({ member: m, isFormer = false, subDepts = [], tenure = '', onOpen, onEdit, onLink, linkLabel = 'Link to profile', onDelete }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const tint = TINTS[hashString(String(m.id || m.name || '')) % TINTS.length]
  const hasMenu = !!(onEdit || onLink || onDelete)
  const cardClass = isFormer
    ? 'rounded-xl border border-slate-200 bg-slate-50 p-3 min-h-[112px] shadow-sm'
    : `rounded-3xl p-4 min-h-[128px] bg-gradient-to-br ${tint.bg} ring-1 ${tint.ring} shadow-sm hover:shadow-md hover:-translate-y-0.5`
  const pill = isFormer ? 'bg-slate-200/70 text-slate-600' : 'bg-white/70 text-slate-700 ring-1 ring-white'
  const item = 'w-full flex items-center gap-2 px-3 py-2 text-xs font-medium transition-colors'

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpen?.(m)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen?.(m) } }}
      className={`relative h-full flex flex-col justify-between gap-2 transition cursor-pointer ${menuOpen ? 'z-40' : ''} ${cardClass}`}
    >
      {/* Top: Display Name + ⋮ menu */}
      <div className="relative flex items-start justify-between gap-2">
        <span className={isFormer
          ? 'font-semibold text-sm leading-snug break-words text-slate-700'
          : `font-bold text-lg leading-tight tracking-tight break-words ${tint.text}`}>
          {getMemberDisplayName(m)}
        </span>
        {hasMenu && (
          <div className="relative shrink-0 -mt-1 -mr-1" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => setMenuOpen((v) => !v)} aria-label="Member actions"
              className={`w-7 h-7 flex items-center justify-center rounded-full transition-colors ${isFormer ? 'text-slate-400 hover:bg-slate-100 hover:text-slate-600' : 'text-slate-500/70 hover:bg-white/60 hover:text-slate-700'}`}>
              <MoreVertical size={16} />
            </button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} aria-hidden />
                <div className="absolute right-0 top-full mt-1 z-50 w-52 py-1 bg-white rounded-xl border border-slate-200 shadow-xl text-left">
                  <button type="button" onClick={() => { setMenuOpen(false); onOpen?.(m) }} className={`${item} text-slate-600 hover:bg-slate-50`}>
                    <Eye size={13} className="shrink-0" /> View Individual Record
                  </button>
                  {onEdit && (
                    <button type="button" onClick={() => { setMenuOpen(false); onEdit(m) }} className={`${item} text-slate-600 hover:bg-slate-50`}>
                      <Pencil size={13} className="shrink-0" /> Edit member &amp; sub-departments
                    </button>
                  )}
                  {onLink && (
                    <button type="button" onClick={() => { setMenuOpen(false); onLink(m) }} className={`${item} text-indigo-600 hover:bg-indigo-50`}>
                      <Link2 size={13} className="shrink-0" /> {linkLabel}
                    </button>
                  )}
                  {onDelete && (
                    <button type="button" onClick={() => { setMenuOpen(false); onDelete(m) }} className={`${item} text-red-600 hover:bg-red-50`}>
                      <Trash2 size={13} className="shrink-0" /> Delete
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {tenure && <p className={`text-[11px] leading-snug ${isFormer ? 'text-slate-400' : 'text-slate-600/80'}`}>{tenure}</p>}

      {/* Bottom: Director / first sub-department (+N) / Guest */}
      <div className="flex flex-wrap items-center gap-1.5">
        {m.isDirector && !isFormer && (
          <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-bold text-white">⭐ Director</span>
        )}
        {subDepts.length > 0 ? (
          <span className={`max-w-full truncate rounded-full px-2 py-0.5 text-[11px] font-semibold ${pill}`} title={subDepts.join(', ')}>
            {subDepts[0]}{subDepts.length > 1 ? ` +${subDepts.length - 1}` : ''}
          </span>
        ) : (
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${pill} opacity-70`}>No sub-department</span>
        )}
        {m.memberType === 'guest' && (
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-amber-200">Guest</span>
        )}
        {m.childId && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700">River Kids</span>
        )}
      </div>
    </div>
  )
}
