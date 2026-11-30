// My Workspace auto-popups (the D-Light To-Do ribbon popups, "People Waiting for
// Your Action"): one at a time, lowest `priority` first, and only shortly after the
// user lands on My Workspace — never in the middle of their work. Each caller does
// its own once-per-session bookkeeping inside its `open` callback.

const OPEN_WINDOW_MS = 20000 // only auto-open this soon after landing
const PICK_DELAY_MS = 400 // gather near-simultaneous requests, then pick by priority

const waiting = new Map() // id -> { priority, open }
let active = null
let timer = null
let landedAt = 0

/** Call when My Workspace mounts. */
export function markWorkspaceLanding() {
  landedAt = Date.now()
}

function pump() {
  if (active || timer || !waiting.size) return
  timer = setTimeout(() => {
    timer = null
    if (active || !waiting.size) return
    const [id, entry] = [...waiting].sort((a, b) => a[1].priority - b[1].priority)[0]
    waiting.delete(id)
    active = id
    entry.open()
  }, PICK_DELAY_MS)
}

/** Ask to auto-open popup `id`; `open` runs when it's this popup's turn. */
export function requestAutoPopup(id, priority, open) {
  if (!landedAt || Date.now() - landedAt > OPEN_WINDOW_MS) return
  if (active === id || waiting.has(id)) return
  waiting.set(id, { priority, open })
  pump()
}

/** Withdraw a request that hasn't opened yet (e.g. the item was handled first). */
export function cancelAutoPopup(id) {
  waiting.delete(id)
}

/** The popup closed (or unmounted) — let the next one open. */
export function releaseAutoPopup(id) {
  if (active !== id) return
  active = null
  pump()
}
