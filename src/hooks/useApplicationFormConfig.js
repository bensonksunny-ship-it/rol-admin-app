import { useEffect, useState } from 'react'
import { getApplicationFormPublic } from '../services/firestore'

/**
 * Apply pages: the live form settings from Application Questions — the added
 * questions and the built-in field layout (wording, required, hidden, order).
 * Falls back to the questions copied onto the link (app.customQuestions) and the
 * built-in fields as they are when the live settings can't be read.
 * → { questions, layout (null = no edits), ready }
 */
export default function useApplicationFormConfig(form, app) {
  const [live, setLive] = useState(undefined) // undefined = loading, null = unavailable
  useEffect(() => {
    let on = true
    getApplicationFormPublic(form).then((v) => { if (on) setLive(v) })
    return () => { on = false }
  }, [form])
  return {
    questions: live ? live.questions : (app?.customQuestions || []),
    layout: live ? live.layout : null,
    ready: live !== undefined,
  }
}
