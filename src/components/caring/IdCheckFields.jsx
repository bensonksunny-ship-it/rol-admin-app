import { ID_TYPES, formatIdNumber, idNumberProblem, nameMatchOf } from '../../utils/idVerification'

const inp = 'w-full min-w-0 min-h-[40px] px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-300 disabled:bg-slate-50'
const cap = 'block text-[10px] font-bold uppercase tracking-wider text-slate-500'

/**
 * Verification of one person's government ID (Baptism, Marriage, Membership): the ID
 * type, its document number, and whether the name on the application is the name on
 * the card. `value` = { idType, idNumber, nameMatch, checkedName }; onChange(patch).
 */
export default function IdCheckFields({ name, value = {}, onChange, disabled = false, mismatchHelp = '' }) {
  const problem = idNumberProblem(value.idType, value.idNumber)
  const match = nameMatchOf(value, name)
  const answer = (nameMatch) => onChange({ nameMatch, checkedName: name })
  const choice = (v, label, on) => (
    <button type="button" disabled={disabled} aria-pressed={match === v} onClick={() => answer(v)}
      className={`min-h-[36px] px-3 rounded-lg border text-xs font-bold disabled:cursor-default ${match === v ? on : 'border-slate-300 bg-white text-slate-600 enabled:hover:bg-slate-50'}`}>
      {label}
    </button>
  )
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="block min-w-0 space-y-1">
          <span className={cap}>Government ID</span>
          <select disabled={disabled} value={value.idType || ''} onChange={(e) => onChange({ idType: e.target.value })} className={inp}>
            <option value="">Select…</option>
            {ID_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
        <label className="block min-w-0 space-y-1">
          <span className={cap}>Document number</span>
          <input disabled={disabled} autoComplete="off" value={value.idNumber || ''} placeholder="As printed on the ID card"
            onChange={(e) => onChange({ idNumber: e.target.value })}
            onBlur={() => value.idNumber && onChange({ idNumber: formatIdNumber(value.idType, value.idNumber) })} className={inp} />
        </label>
      </div>
      {problem && <p className="text-[11px] text-amber-700">{problem}</p>}
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 space-y-1.5">
        <p className={cap}>Name on the application</p>
        <p className="text-sm font-bold text-slate-900 break-words">{name || '—'}</p>
        <p className="text-xs text-slate-600">Is this exactly the name on the government ID card?</p>
        <div className="flex flex-wrap gap-2">
          {choice('yes', '✓ Matches the ID', 'border-emerald-600 bg-emerald-600 text-white')}
          {choice('no', '✕ Does not match', 'border-red-600 bg-red-600 text-white')}
        </div>
        {match === 'no' && mismatchHelp && <p className="text-[11px] text-red-700">{mismatchHelp}</p>}
      </div>
    </div>
  )
}
