import { useEffect, useState } from 'react'
import { subscribePersonDocuments } from '../../services/firestore'
import { SHARED_DOC_KEYS, SHARED_DOC_LABELS, sharedDocOnFile, sharedDocSourceText, applicationDisplayName } from '../../utils/sharedDocuments'

/**
 * Admin verification views (Baptism / Membership / Marriage): the documents already
 * on file for this person in the member-level vault, each with where it came from
 * ("From Baptism application"). Live from person_documents; falls back to the copy
 * on the application (sharedDocuments) when the vault can't be read. Shows the
 * person's name only, never ids. `only` limits it to some document keys.
 */
export default function SharedDocumentsPanel({ app, only = SHARED_DOC_KEYS, title = 'Documents on file (shared across applications)', compact = false }) {
  const pcsEntryId = app?.pcsEntryId || ''
  const [vault, setVault] = useState(undefined)
  useEffect(() => subscribePersonDocuments(pcsEntryId, setVault, () => setVault(null)), [pcsEntryId])

  const docs = vault?.documents || app?.sharedDocuments || {}
  const list = only.filter((k) => sharedDocOnFile(docs[k])).map((k) => [k, docs[k]])
  if (!list.length) return null
  const name = vault?.displayName || applicationDisplayName(app)

  return (
    <div className={`rounded-xl border border-emerald-200 bg-emerald-50/60 ${compact ? 'p-2.5' : 'p-3'} space-y-2`}>
      <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800">
        {title}{name ? ` · ${name}` : ''}
      </p>
      <div className="flex flex-wrap gap-3">
        {list.map(([k, d]) => (
          <div key={k} className="w-32 text-[10px] text-slate-600">
            {d.url ? (
              <a href={d.url} target="_blank" rel="noreferrer" download={`${SHARED_DOC_LABELS[k]}.jpg`}>
                <img src={d.url} alt={SHARED_DOC_LABELS[k]} className="w-32 h-20 object-cover rounded-lg border border-slate-200 bg-white" />
              </a>
            ) : (
              <div className="w-32 h-20 rounded-lg border border-dashed border-emerald-300 bg-white flex items-center justify-center text-center px-2 text-[10px] font-semibold text-emerald-700">
                {d.purged ? 'Printed copy on file (deleted from storage)' : 'Paper copy handed over'}
              </div>
            )}
            <p className="mt-1 font-semibold text-slate-700 leading-tight">✓ {SHARED_DOC_LABELS[k]}</p>
            <p className="text-slate-500 leading-tight">{sharedDocSourceText(d)}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
