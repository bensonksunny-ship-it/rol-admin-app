import { sharedDocOnFile, sharedDocSourceText } from '../../utils/sharedDocuments'

/**
 * Public application forms: "✓ Already on file" under a photo / document that was
 * pre-attached from the person's shared documents (another application of theirs).
 * Shown while the value in the form is still that shared copy (or, for a paper-only
 * document, always). `what` names the thing ("photo", "ID proof").
 */
export default function SharedDocNote({ doc, current, what = 'document', replaceHint = true, className = '' }) {
  if (!sharedDocOnFile(doc)) return null
  if (doc.url && current !== doc.url) return null
  const how = doc.url ? sharedDocSourceText(doc).replace(/^From /, 'from your ') : 'handed to the church office earlier'
  return (
    <p className={`text-xs font-semibold text-emerald-700 ${className}`}>
      ✓ Your {what} is already on file ({how}){doc.url && replaceHint ? ' — no need to upload it again. Tap to replace it if needed.' : ' — no need to submit it again.'}
    </p>
  )
}
