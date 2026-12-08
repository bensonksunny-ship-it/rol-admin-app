import { useEffect, useState } from 'react'
import { subscribeApplicationReviewTemplates } from '../services/firestore'
import { normalizeTemplate, TEMPLATE_KEYS } from '../constants/applicationReviewTemplates'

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

/** Every reviewer template at once (normalized), keyed by template key — live. */
export function useAllApplicationReviewTemplates() {
  const [saved, setSaved] = useState(null)
  useEffect(() => subscribeApplicationReviewTemplates((data) => setSaved(data || null), () => setSaved(null)), [])
  return Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, normalizeTemplate(k, saved?.[k] || null)]))
}
