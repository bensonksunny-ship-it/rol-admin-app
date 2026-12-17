// Reads multiple-choice questions out of pasted text (Word, WhatsApp, ChatGPT…) for
// Application Questions → Baptism Confirmation Exam → Paste Questions (Bulk).
//
//   Questions  1.  1)  Q1)  Q1.  Question 1:  — or no number, separated by a blank line
//   Options    A)  a.  (b)  A -   - text   • text   — one per line, or A) … B) … on one line
//   Correct    *B) …   B) … *   (correct)   ✓   **bold option**   Answer: B   Ans: <option text>
//              or an answer key at the end ("Answers: 1. B 2. C")
//
// Never guesses: when no answer, or more than one, is marked the question comes back
// with answer null and a note, for the admin to finish by hand.
import { EXAM_MAX_OPTIONS, EXAM_MIN_OPTIONS } from '../constants/baptismExam'

const TICK = '✓✔✅☑'
const QUESTION_Q = /^Q(?:uestion)?\s*\.?\s*(\d{1,3})\b\s*[).:\-–]*\s*(.*)$/i
const QUESTION_PLAIN_Q = /^Q(?:uestion)?\s*[).:\-–]\s*(.+)$/i
const QUESTION_NUM = /^\(?(\d{1,3})\s*[).:\-–](?!\d)\s*(.*)$/
const LETTERED = /^(?:[([]?([A-H])\s*([)\].:])|([A-H])\s+[-–]\s)\s*(.*)$/i
const BULLET = /^[-–—•·▪◦○●]\s*(?=\S)/
const ANSWER = /^(?:the\s+)?(?:(?:correct|right)\s+(?:answer|option|choice)|answer|ans|correct)\s*(?:is\b)?\s*(?:[:=\-–]|\.(?=\s*\S))\s*(.*)$/i
const ANSWER_KEY = /^(?:answer\s*key|answers|correct\s+answers)\s*[:\-–.]?\s*(.*)$/i
const KEY_PAIR = /(\d{1,3})\s*[).:\-–=]*\s*\(?([A-H])\b/gi
const ASIDE = /^(?:explanation|reason|reference|ref|note)\s*[:\-–]/i
const CORRECT_TAG = /\s*(?:[([]\s*(?:correct|right|correct answer|right answer|correct option|answer|ans)\s*[)\]]|(?:<-+|←|[-–—])\s*correct(?:\s+answer)?)\s*[.*]*$/i

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim()
const plain = (s) => squash(s).toLowerCase().replace(/[.*]+$/, '').trim()
const unbold = (s) => squash(s.replace(/\*\*|__/g, ''))
const letterIndex = (l) => l.toUpperCase().charCodeAt(0) - 65

/** Take "this one is correct" marks off one option: { text, correct, star }. */
function readMarks(raw) {
  let text = squash(raw); let correct = false; let star = false
  for (let again = true; again;) {
    again = false
    if (/^\*+/.test(text) || /\*+$/.test(text)) { text = text.replace(/^\*+\s*|\s*\*+$/g, ''); star = true; again = true }
    if (new RegExp(`^[${TICK}]|[${TICK}]\uFE0F?$`).test(text)) { text = text.replace(new RegExp(`^[${TICK}]\uFE0F?\\s*|\\s*[${TICK}]\uFE0F?$`, 'g'), ''); correct = true; again = true }
    if (CORRECT_TAG.test(text)) { text = text.replace(CORRECT_TAG, ''); correct = true; again = true }
  }
  return { text: squash(text), correct, star }
}

/** An option line → { letter, text, correct, star }, or null when it isn't one. */
function readOption(line) {
  let s = line; let star = false; let correct = false; let marked = false
  for (let again = true; again;) {
    again = false
    const before = s
    s = s.replace(/^\*+\s*/, () => { star = true; return '' })
      .replace(new RegExp(`^[${TICK}]\uFE0F?\\s*`), () => { correct = true; return '' })
      .replace(/^\[\s*([xX]?)\s*\]\s*/, (_, x) => { if (x) correct = true; marked = true; return '' })
      .replace(BULLET, () => { marked = true; return '' })
    again = s !== before
  }
  const m = s.match(LETTERED)
  if (!m && !marked && !star && !correct) return null
  const rest = readMarks(m ? m[4] : s)
  if (!m && !rest.text) return null
  return { letter: m ? (m[1] || m[3]).toUpperCase() : '', text: rest.text, correct: correct || rest.correct, star: star || rest.star }
}

/** "1. Why? A) x B) y" → ["1. Why?", "A) x", "B) y"]. Needs two letters in order. */
function splitInline(line) {
  const first = line.match(/^(?:[-–•]\s*)?[*✓✔✅]*\s*\(?([A-H])([).])/i)
  const start = first || line.match(/\s[*✓✔✅]*\(?(A)([).])\s*\S/i)
  if (!start) return [line]
  const cuts = first ? [] : [start.index]
  let from = start.index + start[0].length
  const delim = start[2] === ')' ? '\\)' : '\\.'
  for (let code = start[1].charCodeAt(0) + 1; ; code++) {
    const m = line.slice(from).match(new RegExp(`\\s[*✓✔✅]*\\(?${String.fromCharCode(code)}${delim}\\s*\\S`))
    if (!m) break
    cuts.push(from + m.index)
    from += m.index + m[0].length - 1
  }
  if (cuts.length < (first ? 1 : 2)) return [line]
  return [0, ...cuts].map((c, i, all) => line.slice(c, all[i + 1]).trim()).filter(Boolean)
}

/** Index of the option an "Answer: …" line means: { index } or { note }. */
function readAnswer(raw, options) {
  const value = unbold(raw).replace(/^option\s+/i, '')
  if (/^\(?[A-H]\)?\s*(?:,|&|\/|\+|\band\b)\s*\(?[A-H]\b\)?\W*$/i.test(value)) return { note: 'More than one answer was given' }
  const exact = options.findIndex((o) => plain(o.text) === plain(value))
  if (exact >= 0) return { index: exact }
  const m = value.match(/^\(?([A-H])(?:[).:\]]|\s+[-–]|\s*$)/i)
  if (m) {
    const byLetter = options.findIndex((o) => o.letter === m[1].toUpperCase())
    const index = byLetter >= 0 ? byLetter : letterIndex(m[1])
    if (index < options.length) return { index }
  }
  const n = value.match(/^\(?([1-8])[).]?$/)
  if (n && Number(n[1]) <= options.length) return { index: Number(n[1]) - 1 }
  return { note: `“Answer: ${value}” doesn’t match an option` }
}

/**
 * The "Correct answers" box → { byNumber: { 1: 'B' }, inOrder: ['B', …] } (one is used).
 *   Numbered     1. B   2) C   1-B, 2-C   3: By grace, through faith
 *   In order     B C A D   B,C,A   BCAD   — or one answer per line
 */
export function parseAnswerKey(input) {
  const lines = String(input || '').split(/\r?\n/)
    .map((l) => unbold(l).replace(/^[-–•*#]+\s*(?=\S)/, '').replace(ANSWER_KEY, '$1').trim()).filter((l) => /[a-z0-9]/i.test(l))
  const byNumber = {}; const inOrder = []
  for (const line of lines) {
    const pairs = [...line.matchAll(KEY_PAIR)]
    const one = line.match(/^\(?(?:Q(?:uestion)?\s*\.?\s*)?(\d{1,3})(?:\s*[).:\-–=]+\s*|\s+(?=\(?[A-H]\)?\W*$))(\S.*)$/i)
    if (pairs.length > 1) pairs.forEach((p) => { byNumber[Number(p[1])] = p[2] })
    else if (one) byNumber[Number(one[1])] = one[2].replace(ANSWER, '$1')
    else if (pairs.length && squash(pairs[0][0]) === line) byNumber[Number(pairs[0][1])] = pairs[0][2]
    else if (/^\(?[A-H]\)?(?:[\s,;|/.]*\(?[A-H]\)?)*[\s,;|/.]*$/i.test(line) && (line === line.toUpperCase() || /^\W*[a-h](?:\W+[a-h])*\W*$/.test(line))) inOrder.push(...line.match(/[A-H]/gi))
    else inOrder.push(line.replace(ANSWER, '$1'))
  }
  return Object.keys(byNumber).length ? { byNumber, inOrder: [] } : { byNumber, inOrder }
}

function finish(q, key, boxed) {
  let options = q.options
  let text = q.lines
  // Options written as bare lines under the question.
  if (!options.length && q.lines.length >= 3) {
    text = q.lines.slice(0, 1)
    options = q.lines.slice(1).map((l) => ({ letter: '', ...readMarks(l) }))
  }
  // "* " on every option is a bullet, not a correct mark.
  const allStarred = options.length > 1 && options.every((o) => o.star)
  const marked = options.flatMap((o, i) => (o.correct || (o.star && !allStarred) ? [i] : []))
  const notes = []
  let answer = null
  if (marked.length > 1) notes.push('More than one answer was marked')
  else if (marked.length) answer = marked[0]
  let clash = marked.length > 1
  for (const given of [q.answer || (q.number && key[q.number]) || '', boxed]) {
    if (!given || !options.length) continue
    const a = readAnswer(given, options)
    if (a.note) { notes.push(a.note); if (/More than one/.test(a.note)) { answer = null; clash = true } }
    else if (answer !== null && answer !== a.index) { answer = null; clash = true; notes.push('Two different correct answers were given') }
    else if (!clash) answer = a.index
  }
  let list = options.map((o) => o.text)
  if (list.length > EXAM_MAX_OPTIONS) {
    notes.push(`Only the first ${EXAM_MAX_OPTIONS} options were kept`)
    list = list.slice(0, EXAM_MAX_OPTIONS)
    if (answer !== null && answer >= EXAM_MAX_OPTIONS) answer = null
  }
  while (list.length < EXAM_MIN_OPTIONS) list.push('')
  return { text: unbold(text.join(' ')).replace(/^\*+|\*+$/g, '').trim(), options: list, answer, notes }
}

/**
 * Parse pasted text → { questions: [{ text, options, answer, notes }], skipped: [line],
 * answers: { given, unused } }. `skipped` = lines that belong to no question (headings and
 * the like). `answerText` = the separate Correct answers box, matched to the questions by
 * their number, or in order when the answers aren't numbered.
 */
export function parseMcqs(input, answerText = '') {
  const lines = String(input || '').replace(/\r\n?/g, '\n').replace(/[\u200B\u200E\u200F\uFEFF]/g, '').replace(/[\u00A0\t]/g, ' ')
    .split('\n').flatMap((l) => (/[^-–—_*=\s]/.test(l) ? splitInline(l.trim()) : ['']))
  // With "Q1" questions and no lettered / bulleted options, plain numbers are the options.
  const bare = lines.map((l) => l.replace(/^[*_#\s]+/, ''))
  const numberedOptions = bare.some((l) => QUESTION_Q.test(l)) && !lines.some((l) => l && !ANSWER.test(unbold(l)) && readOption(l))

  const found = []; const skipped = []; const key = {}
  let cur = null; let blank = true; let answerNext = false; let inKey = false
  const open = (number, text, sure) => {
    cur = { number, lines: text ? [text] : [], options: [], answer: '', sure }
    found.push(cur)
  }

  lines.forEach((line, i) => {
    if (!line) { blank = true; return }
    const afterBlank = blank; blank = false
    const clean = unbold(line).replace(/^#+\s*/, '')
    const readKey = (s) => { const pairs = [...s.matchAll(KEY_PAIR)]; pairs.forEach((p) => { key[Number(p[1])] = p[2] }); return pairs.length }

    if (inKey && readKey(clean)) return
    inKey = false
    if (answerNext && cur) { cur.answer = clean; answerNext = false; return }

    const k = clean.match(ANSWER_KEY)
    if (k && found.length && (!k[1] || [...k[1].matchAll(KEY_PAIR)].length)) { inKey = true; readKey(k[1]); return }
    const a = clean.match(ANSWER)
    if (a && cur && (cur.options.length || cur.lines.length)) {
      if (a[1]) cur.answer = a[1]; else answerNext = true
      return
    }
    if (ASIDE.test(clean) && cur?.options.length) return

    const q = clean.match(QUESTION_Q)
    if (q) { open(Number(q[1]), q[2], true); return }
    const n = clean.match(QUESTION_NUM)
    if (n) {
      if (numberedOptions && cur) cur.options.push({ letter: '', ...readMarks(line.replace(/^([*✓✔✅\s]*)\(?\d{1,3}\s*[).:\-–]\s*/, '$1')) })
      else open(Number(n[1]), n[2], true)
      return
    }
    const pq = clean.match(QUESTION_PLAIN_Q)
    if (pq) { open(0, pq[1], true); return }

    // A fully bold line that starts a block is a question heading, not a starred option.
    const boldHeading = /^\*\*[^*]+\*\*:?$/.test(line) && !LETTERED.test(clean) && (!cur || cur.options.length) && afterBlank
    const o = boldHeading ? null : readOption(line)
    if (o && cur) { cur.options.push(o); return }

    // Plain text: more of the question, more of the last option, or a new unnumbered question.
    if (!cur || cur.answer || (cur.options.length && afterBlank)) { open(0, clean, false); cur.line = i; return }
    if (cur.options.length) {
      const last = cur.options[cur.options.length - 1]
      const more = readMarks(line)
      last.text = squash(`${last.text} ${more.text}`); last.correct ||= more.correct; last.star ||= more.star
    } else cur.lines.push(line)
  })

  const kept = found.filter((q) => {
    // An unnumbered block without options is a heading or stray text.
    if (!q.options.length && !(q.sure || q.lines.length >= 3)) { skipped.push(...q.lines); return false }
    return q.options.length || q.lines.length
  })
  // By the question's own number; by position when the numbers are missing or repeat.
  const numbered = kept.every((q) => q.number) && new Set(kept.map((q) => q.number)).size === kept.length
  const { byNumber, inOrder } = parseAnswerKey(answerText)
  const used = new Set()
  const questions = kept.map((q, i) => {
    const no = numbered ? q.number : i + 1
    const boxed = inOrder.length ? inOrder[i] : byNumber[no]
    if (boxed) used.add(inOrder.length ? i : no)
    return finish(q, key, boxed || '')
  })
  const given = inOrder.length || Object.keys(byNumber).length
  return { questions, skipped: skipped.map(unbold).filter(Boolean), answers: { given, unused: given - used.size } }
}

/**
 * Paste Answers (Bulk): match an answer key to a set's EXISTING questions.
 * → { rows: [{ index, given, answer, note }], given, unused }. One row per question
 * the key names; `answer` is the option index, or null with a `note` when it can't be read.
 * Numbered keys go by question number; un-numbered ones by order (question 1 first).
 */
export function readAnswerKey(questions, text) {
  const { byNumber, inOrder } = parseAnswerKey(text)
  const rows = []
  let unused = 0
  const entries = inOrder.length
    ? inOrder.map((raw, i) => [i + 1, raw])
    : Object.entries(byNumber).map(([n, raw]) => [Number(n), raw]).sort((a, b) => a[0] - b[0])
  for (const [no, raw] of entries) {
    const q = questions[no - 1]
    if (!q) { unused += 1; continue }
    const options = q.options.map((o) => ({ text: o, letter: '' }))
    const filled = q.options.filter((o) => o.trim()).length
    const a = readAnswer(String(raw), options)
    if (a.note) rows.push({ index: no - 1, given: String(raw).trim(), answer: null, note: a.note.replace(/^“Answer: /, '“') })
    else if (!q.options[a.index]?.trim()) rows.push({ index: no - 1, given: String(raw).trim(), answer: null, note: filled ? `Option ${String.fromCharCode(65 + a.index)} is empty` : 'This question has no options yet' })
    else rows.push({ index: no - 1, given: String(raw).trim(), answer: a.index, note: '' })
  }
  return { rows, given: entries.length, unused }
}
