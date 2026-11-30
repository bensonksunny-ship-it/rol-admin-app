import { useEffect, useState } from 'react'
import { subscribeApplicationReviewTemplates } from '../services/firestore'
import { normalizeTemplate } from '../constants/applicationReviewTemplates'

/**
 * Live instructions + questions for one reviewer form ('baptismCellLeader' |
 * 'membershipCellLeader' | 'membershipDeacon'). Starts on the built-in defaults
 * and switches to the saved template once it loads, so a form is never blank.
 */
export default function useApplicationReviewTemplate(key) {
  const [saved, setSaved] = useState(null)
  useEffect(() => subscribeApplicationReviewTemplates((data) => setSaved(data?.[key] || null), () => setSaved(null)), [key])
  return normalizeTemplate(key, saved)
}
