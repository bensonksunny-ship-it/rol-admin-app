import { useEffect } from 'react'

const TAP_SLOP_PX = 10

// Dismisses an inline expandable when the user clicks/taps outside `ref`, or presses Escape.
// Unlike useClickOutside, the outside click is used up by the dismissal: collapsing shifts
// the page, so letting the click through could activate whatever slides under the pointer.
// The press is recorded on mousedown/touchstart and acted on at release, so scrolling the
// page by touch does not dismiss. `onDismiss` must be stable (memoised).
export default function useOutsideDismiss(ref, onDismiss, active = true) {
  useEffect(() => {
    if (!active) return
    let pressedOutside = false
    let touch = null

    const isOutside = (e) => !!ref.current && !ref.current.contains(e.target)
    const dismiss = (e) => {
      if (e.cancelable) e.preventDefault()
      e.stopPropagation()
      onDismiss()
    }

    const onMouseDown = (e) => { pressedOutside = e.button === 0 && isOutside(e) }
    const onClick = (e) => {
      const outside = pressedOutside
      pressedOutside = false
      // detail 0 = keyboard or scripted click, not a pointer press
      if (outside && e.detail !== 0) dismiss(e)
    }
    const onTouchStart = (e) => {
      const t = e.touches[0]
      touch = e.touches.length === 1 && isOutside(e) ? { x: t.clientX, y: t.clientY } : null
    }
    const onTouchMove = (e) => {
      const t = e.touches[0]
      if (touch && Math.hypot(t.clientX - touch.x, t.clientY - touch.y) > TAP_SLOP_PX) touch = null
    }
    const onTouchCancel = () => { touch = null }
    const onTouchEnd = (e) => {
      const tapped = touch
      touch = null
      if (tapped) dismiss(e) // preventDefault also stops the click that would follow
    }
    const onKeyDown = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) onDismiss() }

    const listeners = [
      ['mousedown', onMouseDown, true],
      ['click', onClick, true],
      ['touchstart', onTouchStart, { capture: true, passive: true }],
      ['touchmove', onTouchMove, { capture: true, passive: true }],
      ['touchcancel', onTouchCancel, true],
      ['touchend', onTouchEnd, { capture: true, passive: false }],
      ['keydown', onKeyDown, false],
    ]
    listeners.forEach(([type, fn, opts]) => document.addEventListener(type, fn, opts))
    return () => listeners.forEach(([type, fn, opts]) => document.removeEventListener(type, fn, opts))
  }, [ref, onDismiss, active])
}
