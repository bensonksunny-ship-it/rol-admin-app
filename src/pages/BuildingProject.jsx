import { useEffect, useMemo, useState } from 'react'
import { format } from 'date-fns'
import { Building2, Download, FileText, Pencil, Plus, Trash2, Users } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import {
  subscribeBuildingSettings, saveBuildingSettings, subscribeBuildingEntries,
  addBuildingEntry, updateBuildingEntry, deleteBuildingEntry,
  uploadBuildingBill, deleteBuildingBillFile, getAllUsers, getMergedPeopleDirectory,
} from '../services/firestore'
import { compressImage } from '../utils/missionTrip'
import FinanceModal from '../components/finance/FinanceModal'
import PersonSearchInput from '../components/PersonSearchInput'
import DateInput from '../components/DateInput'

// Building Project — a standalone project page (not a department) for the church
// building. Expenses, donations and pledges live in their own collections
// (building_expenses / building_donations / building_pledges), so the regular
// Accounts books never include them. Access: Founder + the people the Founder
// picks in the Access tab (building_project/settings.memberUids).

const EXPENSE_CATEGORIES = ['Materials', 'Labour', 'Contractor', 'Permits & Fees', 'Equipment', 'Other']
const PAYMENT_MODES = ['Cash', 'UPI', 'Bank Transfer', 'Cheque', 'Other']
const CATEGORY_COLORS = {
  Materials: 'bg-indigo-500', Labour: 'bg-amber-500', Contractor: 'bg-emerald-500',
  'Permits & Fees': 'bg-sky-500', Equipment: 'bg-rose-500', Other: 'bg-slate-400',
}

const todayIso = () => format(new Date(), 'yyyy-MM-dd')
const fmtAmt = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN')}`
function fmtDate(d) {
  const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '—'
}
const nameKey = (n) => String(n || '').trim().toLowerCase().replace(/\s+/g, ' ')
const sum = (rows) => rows.reduce((t, r) => t + (Number(r.amount) || 0), 0)

const inputCls = 'w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300 bg-white'
const labelCls = 'block text-xs font-medium text-slate-600 mb-1'
const cardCls = 'bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-sm'

function Field({ label, children }) {
  return <div><label className={labelCls}>{label}</label>{children}</div>
}

function ProgressBar({ value, max, color = 'bg-indigo-500' }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0
  return (
    <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

// ── Expense form ──────────────────────────────────────────────────────────────
const EMPTY_EXPENSE = { date: '', category: 'Materials', item: '', paidTo: '', billNo: '', amount: '', paymentMode: 'Cash', notes: '' }

function ExpenseForm({ initial, onSave, onCancel }) {
  const [f, setF] = useState(() => ({ ...EMPTY_EXPENSE, date: todayIso(), ...(initial || {}) }))
  const [file, setFile] = useState(null)
  const [removeBill, setRemoveBill] = useState(false)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }))

  const submit = async (e) => {
    e.preventDefault()
    if (!f.date || !f.item.trim() || !(Number(f.amount) > 0)) { setErr('Date, description and an amount above 0 are required.'); return }
    if (file && file.type !== 'application/pdf' && !file.type.startsWith('image/')) { setErr('The bill must be a photo or a PDF.'); return }
    if (file && file.type === 'application/pdf' && file.size > 10 * 1024 * 1024) { setErr('The PDF is larger than 10 MB.'); return }
    setSaving(true); setErr('')
    try {
      let bill = {}
      if (file) {
        const blob = file.type === 'application/pdf' ? file : await compressImage(file)
        const up = await uploadBuildingBill(blob, file.name)
        bill = { billUrl: up.url, billPath: up.path, billName: up.name, billType: up.type }
      } else if (removeBill) {
        bill = { billUrl: '', billPath: '', billName: '', billType: '' }
      }
      const oldPath = initial?.billPath
      await onSave({
        date: f.date, category: f.category, item: f.item, paidTo: f.paidTo, billNo: f.billNo,
        amount: f.amount, paymentMode: f.paymentMode, notes: f.notes, ...bill,
      })
      if (oldPath && (file || removeBill)) await deleteBuildingBillFile(oldPath)
    } catch (ex) {
      setErr(ex?.message || 'Could not save. Please try again.')
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date *"><DateInput type="date" value={f.date} onChange={set('date')} className={inputCls} /></Field>
        <Field label="Category">
          <select value={f.category} onChange={set('category')} className={inputCls}>
            {EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Description *"><input value={f.item} onChange={set('item')} className={inputCls} placeholder="e.g. 200 bags cement" /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Paid to"><input value={f.paidTo} onChange={set('paidTo')} className={inputCls} placeholder="Vendor / person" /></Field>
        <Field label="Bill no."><input value={f.billNo} onChange={set('billNo')} className={inputCls} /></Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount (₹) *"><input type="number" min="0" step="0.01" inputMode="decimal" value={f.amount} onChange={set('amount')} className={inputCls} /></Field>
        <Field label="Payment mode">
          <select value={f.paymentMode} onChange={set('paymentMode')} className={inputCls}>
            {PAYMENT_MODES.map((m) => <option key={m}>{m}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Notes"><textarea rows={2} value={f.notes} onChange={set('notes')} className={inputCls} /></Field>
      <Field label="Bill photo or PDF">
        {initial?.billUrl && !removeBill && !file && (
          <div className="flex items-center gap-3 mb-2 text-sm">
            <a href={initial.billUrl} target="_blank" rel="noreferrer" className="text-indigo-600 underline">View current bill</a>
            <button type="button" onClick={() => setRemoveBill(true)} className="text-rose-600 text-xs">Remove</button>
          </div>
        )}
        <input type="file" accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] || null)} className="block w-full text-sm text-slate-600 file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-indigo-50 file:text-indigo-700" />
      </Field>
      {err && <p className="text-sm text-rose-600">{err}</p>}
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100">Cancel</button>
        <button disabled={saving} className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white disabled:opacity-60">{saving ? 'Saving…' : 'Save expense'}</button>
      </div>
    </form>
  )
}

// ── Donation form ─────────────────────────────────────────────────────────────
const EMPTY_DONATION = { date: '', donorName: '', anonymous: false, amount: '', paymentMode: 'Cash', receiptNo: '', reference: '', notes: '' }

function DonationForm({ initial, people, onSave, onCancel }) {
  const [f, setF] = useState(() => ({ ...EMPTY_DONATION, date: todayIso(), ...(initial || {}) }))
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }))

  const submit = async (e) => {
    e.preventDefault()
    if (!f.date || !(Number(f.amount) > 0)) { setErr('Date and an amount above 0 are required.'); return }
    if (!f.anonymous && !f.donorName.trim()) { setErr('Enter the donor’s name, or tick Anonymous.'); return }
    setSaving(true); setErr('')
    try {
      await onSave({
        date: f.date, donorName: f.anonymous ? '' : f.donorName, anonymous: !!f.anonymous,
        amount: f.amount, paymentMode: f.paymentMode, receiptNo: f.receiptNo, reference: f.reference, notes: f.notes,
      })
    } catch (ex) {
      setErr(ex?.message || 'Could not save. Please try again.')
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label="Date *"><DateInput type="date" value={f.date} onChange={set('date')} className={inputCls} /></Field>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={f.anonymous} onChange={(e) => setF((p) => ({ ...p, anonymous: e.target.checked }))} />
        Anonymous donation
      </label>
      {!f.anonymous && (
        <PersonSearchInput label="Donor *" value={f.donorName} onChange={(v) => setF((p) => ({ ...p, donorName: v }))} people={people} placeholder="Search people or type a name" />
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount (₹) *"><input type="number" min="0" step="0.01" inputMode="decimal" value={f.amount} onChange={set('amount')} className={inputCls} /></Field>
        <Field label="Payment mode">
          <select value={f.paymentMode} onChange={set('paymentMode')} className={inputCls}>
            {PAYMENT_MODES.map((m) => <option key={m}>{m}</option>)}
          </select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Receipt no."><input value={f.receiptNo} onChange={set('receiptNo')} className={inputCls} /></Field>
        <Field label="UPI / cheque / txn ref."><input value={f.reference} onChange={set('reference')} className={inputCls} /></Field>
      </div>
      <Field label="Notes"><textarea rows={2} value={f.notes} onChange={set('notes')} className={inputCls} /></Field>
      {err && <p className="text-sm text-rose-600">{err}</p>}
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100">Cancel</button>
        <button disabled={saving} className="px-4 py-2 rounded-xl text-sm font-semibold bg-emerald-600 text-white disabled:opacity-60">{saving ? 'Saving…' : 'Save donation'}</button>
      </div>
    </form>
  )
}

// ── Pledge form ───────────────────────────────────────────────────────────────
const EMPTY_PLEDGE = { date: '', donorName: '', amount: '', notes: '' }

function PledgeForm({ initial, people, onSave, onCancel }) {
  const [f, setF] = useState(() => ({ ...EMPTY_PLEDGE, date: todayIso(), ...(initial || {}) }))
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }))

  const submit = async (e) => {
    e.preventDefault()
    if (!f.donorName.trim() || !(Number(f.amount) > 0)) { setErr('Donor name and a pledged amount above 0 are required.'); return }
    setSaving(true); setErr('')
    try {
      await onSave({ date: f.date, donorName: f.donorName, amount: f.amount, notes: f.notes })
    } catch (ex) {
      setErr(ex?.message || 'Could not save. Please try again.')
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <PersonSearchInput label="Donor *" value={f.donorName} onChange={(v) => setF((p) => ({ ...p, donorName: v }))} people={people} placeholder="Search people or type a name" />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Pledged amount (₹) *"><input type="number" min="0" step="0.01" inputMode="decimal" value={f.amount} onChange={set('amount')} className={inputCls} /></Field>
        <Field label="Pledge date"><DateInput type="date" value={f.date} onChange={set('date')} className={inputCls} /></Field>
      </div>
      <Field label="Notes"><textarea rows={2} value={f.notes} onChange={set('notes')} className={inputCls} placeholder="e.g. paying monthly till March" /></Field>
      <p className="text-xs text-slate-500">Received amounts are counted from donations recorded under the same donor name.</p>
      {err && <p className="text-sm text-rose-600">{err}</p>}
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100">Cancel</button>
        <button disabled={saving} className="px-4 py-2 rounded-xl text-sm font-semibold bg-violet-600 text-white disabled:opacity-60">{saving ? 'Saving…' : 'Save pledge'}</button>
      </div>
    </form>
  )
}

// ── Access & settings (Founder only) ──────────────────────────────────────────
function SettingsPanel({ settings }) {
  const [name, setName] = useState(settings?.name || '')
  const [budget, setBudget] = useState(settings?.budget ? String(settings.budget) : '')
  const [memberUids, setMemberUids] = useState(() => settings?.memberUids || [])
  const [users, setUsers] = useState([])
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    getAllUsers()
      .then((list) => setUsers(list
        .map((u) => ({ uid: u.id, name: u.displayName || u.name || u.email || u.id, email: u.email || '' }))
        .sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => setUsers([]))
  }, [])

  const q = search.trim().toLowerCase()
  const shown = users.filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
  const toggle = (uid) => setMemberUids((p) => (p.includes(uid) ? p.filter((x) => x !== uid) : [...p, uid]))

  const save = async () => {
    setSaving(true); setMsg('')
    try {
      const members = memberUids.map((uid) => ({ uid, name: users.find((u) => u.uid === uid)?.name || '' }))
      await saveBuildingSettings({ name: name.trim(), budget: Number(budget) || 0, memberUids, members })
      setMsg('Saved.')
    } catch (ex) {
      setMsg(ex?.message || 'Could not save.')
    }
    setSaving(false)
  }

  return (
    <div className="space-y-5">
      <div className={`${cardCls} p-5 space-y-3`}>
        <h3 className="font-semibold text-slate-800 dark:text-slate-100">Project details</h3>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Project name"><input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder="Church Building Project" /></Field>
          <Field label="Total budget (₹)"><input type="number" min="0" value={budget} onChange={(e) => setBudget(e.target.value)} className={inputCls} /></Field>
        </div>
      </div>
      <div className={`${cardCls} p-5 space-y-3`}>
        <div>
          <h3 className="font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2"><Users size={16} /> Who can open this page</h3>
          <p className="text-xs text-slate-500">You always have access. Ticked people can view and add expenses, donations and pledges.</p>
        </div>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search users" className={inputCls} />
        <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl">
          {shown.map((u) => (
            <label key={u.uid} className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-slate-50">
              <input type="checkbox" checked={memberUids.includes(u.uid)} onChange={() => toggle(u.uid)} />
              <span className="flex-1 min-w-0">
                <span className="block font-medium text-slate-800 truncate">{u.name}</span>
                {u.email && <span className="block text-xs text-slate-500 truncate">{u.email}</span>}
              </span>
            </label>
          ))}
          {shown.length === 0 && <p className="px-3 py-4 text-sm text-slate-500">No users found.</p>}
        </div>
        <p className="text-xs text-slate-500">{memberUids.length} {memberUids.length === 1 ? 'person' : 'people'} selected</p>
      </div>
      <div className="flex items-center justify-end gap-3">
        {msg && <span className="text-sm text-slate-600">{msg}</span>}
        <button onClick={save} disabled={saving} className="px-5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white disabled:opacity-60">{saving ? 'Saving…' : 'Save settings'}</button>
      </div>
    </div>
  )
}

// ── Excel export ──────────────────────────────────────────────────────────────
// ExcelJS writes Date cells as UTC, so pin each date to UTC noon or IST dates
// land a day early.
function excelDate(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)) : null
}

async function exportWorkbook({ projectName, budget, expenses, donations, pledgeRows, totals }) {
  const mod = await import('exceljs')
  const ExcelJS = mod.default || mod
  const wb = new ExcelJS.Workbook()
  const money = '₹#,##0.00'
  const head = (ws) => { ws.getRow(1).font = { bold: true }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E7FF' } } }

  const s = wb.addWorksheet('Summary')
  s.columns = [{ header: projectName, key: 'k', width: 32 }, { header: '', key: 'v', width: 18 }]
  head(s)
  ;[
    ['Budget', budget], ['Total donations received', totals.raised], ['Total expenses', totals.spent],
    ['Balance in hand', totals.raised - totals.spent], ['Total pledged', totals.pledged],
    ['Pledges outstanding', totals.pledgeDue], ['Budget remaining', budget - totals.spent],
  ].forEach(([k, v]) => { const r = s.addRow({ k, v }); r.getCell('v').numFmt = money })
  s.addRow({})
  s.addRow({ k: 'Expenses by category' }).font = { bold: true }
  EXPENSE_CATEGORIES.forEach((c) => {
    const r = s.addRow({ k: c, v: sum(expenses.filter((e) => (e.category || 'Other') === c)) })
    r.getCell('v').numFmt = money
  })
  s.addRow({})
  s.addRow({ k: `Exported ${format(new Date(), 'dd/MM/yyyy HH:mm')}` }).font = { italic: true, color: { argb: 'FF64748B' } }

  const e = wb.addWorksheet('Expenses')
  e.columns = [
    { header: 'Date', key: 'date', width: 12, style: { numFmt: 'dd/mm/yyyy' } },
    { header: 'Category', key: 'category', width: 16 }, { header: 'Description', key: 'item', width: 34 },
    { header: 'Paid to', key: 'paidTo', width: 22 }, { header: 'Bill no.', key: 'billNo', width: 12 },
    { header: 'Payment mode', key: 'paymentMode', width: 14 }, { header: 'Amount', key: 'amount', width: 14, style: { numFmt: money } },
    { header: 'Notes', key: 'notes', width: 30 }, { header: 'Bill link', key: 'billUrl', width: 20 },
    { header: 'Entered by', key: 'by', width: 18 },
  ]
  head(e)
  ;[...expenses].reverse().forEach((x) => e.addRow({
    ...x, date: excelDate(x.date), amount: Number(x.amount) || 0, by: x.createdByName || '',
    billUrl: x.billUrl ? { text: 'Open bill', hyperlink: x.billUrl } : '',
  }))
  e.addRow({ item: 'TOTAL', amount: totals.spent }).font = { bold: true }

  const d = wb.addWorksheet('Donations')
  d.columns = [
    { header: 'Date', key: 'date', width: 12, style: { numFmt: 'dd/mm/yyyy' } },
    { header: 'Donor', key: 'donor', width: 28 }, { header: 'Payment mode', key: 'paymentMode', width: 14 },
    { header: 'Receipt no.', key: 'receiptNo', width: 12 }, { header: 'Reference', key: 'reference', width: 20 },
    { header: 'Amount', key: 'amount', width: 14, style: { numFmt: money } }, { header: 'Notes', key: 'notes', width: 30 },
    { header: 'Entered by', key: 'by', width: 18 },
  ]
  head(d)
  ;[...donations].reverse().forEach((x) => d.addRow({
    ...x, date: excelDate(x.date), donor: x.anonymous ? 'Anonymous' : x.donorName, amount: Number(x.amount) || 0, by: x.createdByName || '',
  }))
  d.addRow({ donor: 'TOTAL', amount: totals.raised }).font = { bold: true }

  const p = wb.addWorksheet('Pledges')
  p.columns = [
    { header: 'Donor', key: 'donorName', width: 28 }, { header: 'Pledge date', key: 'date', width: 12, style: { numFmt: 'dd/mm/yyyy' } },
    { header: 'Pledged', key: 'amount', width: 14, style: { numFmt: money } }, { header: 'Received', key: 'received', width: 14, style: { numFmt: money } },
    { header: 'Balance due', key: 'due', width: 14, style: { numFmt: money } }, { header: 'Notes', key: 'notes', width: 30 },
  ]
  head(p)
  pledgeRows.forEach((x) => p.addRow({ ...x, date: excelDate(x.date), amount: Number(x.amount) || 0 }))

  const buf = await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${projectName.replace(/[^\w\s-]/g, '').trim() || 'Building Project'} ${format(new Date(), 'yyyy-MM-dd')}.xlsx`
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

// ── Page ──────────────────────────────────────────────────────────────────────
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'expenses', label: 'Expenses' },
  { key: 'donations', label: 'Donations' },
  { key: 'pledges', label: 'Pledges' },
]

export default function BuildingProject() {
  const { user, userProfile, isFounder } = useAuth()
  const [settings, setSettings] = useState(undefined) // undefined = loading, null = no access
  const [expenses, setExpenses] = useState([])
  const [donations, setDonations] = useState([])
  const [pledges, setPledges] = useState([])
  const [loadErr, setLoadErr] = useState('')
  const [tab, setTab] = useState('overview')
  const [modal, setModal] = useState(null) // { kind, entry? }
  const [people, setPeople] = useState([])
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('All')
  const [exporting, setExporting] = useState(false)

  useEffect(() => subscribeBuildingSettings(setSettings), [])

  const hasAccess = isFounder || (!!settings && (settings.memberUids || []).includes(user?.uid))

  useEffect(() => {
    if (!hasAccess) return undefined
    const onErr = () => setLoadErr('Could not load the project data. Check your connection and that you still have access.')
    const subs = [
      subscribeBuildingEntries('expense', setExpenses, onErr),
      subscribeBuildingEntries('donation', setDonations, onErr),
      subscribeBuildingEntries('pledge', setPledges, onErr),
    ]
    return () => subs.forEach((u) => u())
  }, [hasAccess])

  // People for the donor picker — loaded once, the first time a donor form opens.
  useEffect(() => {
    if (!modal || modal.kind === 'expense' || people.length) return
    getMergedPeopleDirectory()
      .then(({ people: list = [] } = {}) => {
        const seen = new Set()
        setPeople(list.filter((p) => p.name && !seen.has(nameKey(p.name)) && seen.add(nameKey(p.name)))
          .map((p, i) => ({ id: p.id || String(i), name: String(p.name).trim() })))
      })
      .catch(() => {})
  }, [modal, people.length])



  const projectName = settings?.name || 'Church Building Project'
  const budget = Number(settings?.budget) || 0
  const byName = userProfile?.displayName || userProfile?.name || user?.email || ''

  const receivedByDonor = useMemo(() => {
    const m = {}
    donations.forEach((d) => { if (!d.anonymous) { const k = nameKey(d.donorName); m[k] = (m[k] || 0) + (Number(d.amount) || 0) } })
    return m
  }, [donations])

  // One row per donor: several pledges by the same person are added together.
  const pledgeRows = useMemo(() => {
    const groups = {}
    pledges.forEach((p) => {
      const k = nameKey(p.donorName)
      if (!groups[k]) groups[k] = { key: k, donorName: p.donorName, amount: 0, date: p.date, notes: [], entries: [] }
      groups[k].amount += Number(p.amount) || 0
      if (p.notes) groups[k].notes.push(p.notes)
      if (p.date && (!groups[k].date || p.date < groups[k].date)) groups[k].date = p.date
      groups[k].entries.push(p)
    })
    return Object.values(groups).map((g) => {
      const received = receivedByDonor[g.key] || 0
      return { ...g, notes: g.notes.join('; '), received, due: Math.max(0, g.amount - received) }
    }).sort((a, b) => b.due - a.due || a.donorName.localeCompare(b.donorName))
  }, [pledges, receivedByDonor])

  const totals = useMemo(() => {
    const pledged = sum(pledges)
    return {
      spent: sum(expenses), raised: sum(donations), pledged,
      pledgeDue: pledgeRows.reduce((t, r) => t + r.due, 0),
    }
  }, [expenses, donations, pledges, pledgeRows])

  const byCategory = useMemo(() => EXPENSE_CATEGORIES.map((c) => ({
    category: c, total: sum(expenses.filter((e) => (EXPENSE_CATEGORIES.includes(e.category) ? e.category : 'Other') === c)),
  })), [expenses])

  if (settings === undefined && !isFounder) {
    return <div className="p-6 text-slate-500">Loading…</div>
  }
  if (!hasAccess) {
    return (
      <div className="p-6 text-slate-600">
        <p className="font-semibold text-slate-800 mb-2">Building Project</p>
        <p>You don’t have access to this page. Ask Pastor to add you.</p>
      </div>
    )
  }

  const save = async (kind, data) => {
    if (modal?.entry?.id) await updateBuildingEntry(kind, modal.entry.id, data, byName)
    else await addBuildingEntry(kind, data, byName)
    setModal(null)
  }
  const remove = async (kind, entry, label) => {
    if (!window.confirm(`Delete this ${label}? This cannot be undone.`)) return
    try { await deleteBuildingEntry(kind, entry.id, entry.billPath) } catch (ex) { alert(ex?.message || 'Could not delete.') }
  }
  const doExport = async () => {
    setExporting(true)
    try { await exportWorkbook({ projectName, budget, expenses, donations, pledgeRows, totals }) }
    catch (ex) { alert(ex?.message || 'Could not create the Excel file.') }
    setExporting(false)
  }

  const q = search.trim().toLowerCase()
  const shownExpenses = expenses.filter((e) => (category === 'All' || (e.category || 'Other') === category)
    && (!q || [e.item, e.paidTo, e.billNo, e.notes].some((v) => String(v || '').toLowerCase().includes(q))))
  const shownDonations = donations.filter((d) => !q
    || [d.anonymous ? 'anonymous' : d.donorName, d.receiptNo, d.reference, d.notes].some((v) => String(v || '').toLowerCase().includes(q)))
  const shownPledges = pledgeRows.filter((p) => !q || p.donorName.toLowerCase().includes(q))

  const tabs = isFounder ? [...TABS, { key: 'settings', label: 'Access & Settings' }] : TABS
  const balance = totals.raised - totals.spent

  const addButton = {
    expenses: { label: 'Add expense', kind: 'expense', cls: 'bg-indigo-600' },
    donations: { label: 'Add donation', kind: 'donation', cls: 'bg-emerald-600' },
    pledges: { label: 'Add pledge', kind: 'pledge', cls: 'bg-violet-600' },
  }[tab]

  return (
    <div className="w-full space-y-5 pb-12">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white flex items-center justify-center shadow">
            <Building2 size={22} />
          </div>
          <div>
            <h1 className="text-xl font-black text-slate-800 dark:text-slate-100">{projectName}</h1>
            <p className="text-sm text-slate-500">Building expenses, donations and pledges — kept separate from the church accounts.</p>
          </div>
        </div>
        <button onClick={doExport} disabled={exporting} className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-60">
          <Download size={16} /> {exporting ? 'Preparing…' : 'Export Excel'}
        </button>
      </div>

      {loadErr && <div className="px-4 py-3 rounded-xl bg-rose-50 text-rose-700 text-sm">{loadErr}</div>}

      <div className="flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-700">
        {tabs.map((t) => (
          <button key={t.key} onClick={() => { setTab(t.key); setSearch(''); setCategory('All') }}
            className={`px-4 py-2 text-sm font-semibold whitespace-nowrap border-b-2 -mb-px transition-colors ${
              tab === t.key ? 'border-indigo-600 text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { label: 'Donations received', value: totals.raised, cls: 'text-emerald-600' },
              { label: 'Total spent', value: totals.spent, cls: 'text-rose-600' },
              { label: 'Balance in hand', value: balance, cls: balance < 0 ? 'text-rose-600' : 'text-slate-800 dark:text-slate-100' },
              { label: 'Pledges outstanding', value: totals.pledgeDue, cls: 'text-violet-600' },
            ].map((c) => (
              <div key={c.label} className={`${cardCls} p-4`}>
                <p className="text-xs font-medium text-slate-500">{c.label}</p>
                <p className={`text-xl font-black mt-1 ${c.cls}`}>{fmtAmt(c.value)}</p>
              </div>
            ))}
          </div>

          <div className={`${cardCls} p-5 space-y-4`}>
            <div className="flex items-baseline justify-between">
              <h3 className="font-semibold text-slate-800 dark:text-slate-100">Budget</h3>
              <span className="text-sm text-slate-500">{budget ? fmtAmt(budget) : (isFounder ? 'Set it in Access & Settings' : 'Not set')}</span>
            </div>
            {budget > 0 && (
              <>
                <div className="space-y-1">
                  <div className="flex justify-between text-sm"><span className="text-slate-600">Raised</span><span className="font-semibold">{fmtAmt(totals.raised)} · {Math.round((totals.raised / budget) * 100)}%</span></div>
                  <ProgressBar value={totals.raised} max={budget} color="bg-emerald-500" />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-sm"><span className="text-slate-600">Spent</span><span className="font-semibold">{fmtAmt(totals.spent)} · {Math.round((totals.spent / budget) * 100)}%</span></div>
                  <ProgressBar value={totals.spent} max={budget} color={totals.spent > budget ? 'bg-rose-600' : 'bg-indigo-500'} />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-sm"><span className="text-slate-600">Raised + pledged</span><span className="font-semibold">{fmtAmt(totals.raised + totals.pledgeDue)} · {Math.round(((totals.raised + totals.pledgeDue) / budget) * 100)}%</span></div>
                  <ProgressBar value={totals.raised + totals.pledgeDue} max={budget} color="bg-violet-500" />
                </div>
                <p className="text-sm text-slate-600">Budget remaining after spending: <span className={`font-semibold ${budget - totals.spent < 0 ? 'text-rose-600' : ''}`}>{fmtAmt(budget - totals.spent)}</span></p>
              </>
            )}
          </div>

          <div className={`${cardCls} p-5 space-y-3`}>
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">Expenses by category</h3>
            {totals.spent === 0 ? <p className="text-sm text-slate-500">No expenses yet.</p> : byCategory.map((c) => (
              <div key={c.category} className="space-y-1">
                <div className="flex justify-between text-sm">
                  <span className="text-slate-600">{c.category}</span>
                  <span className="font-semibold">{fmtAmt(c.total)} <span className="text-slate-400 font-normal">· {Math.round((c.total / totals.spent) * 100)}%</span></span>
                </div>
                <ProgressBar value={c.total} max={totals.spent} color={CATEGORY_COLORS[c.category]} />
              </div>
            ))}
          </div>

          <div className="grid lg:grid-cols-2 gap-5">
            <div className={`${cardCls} p-5`}>
              <h3 className="font-semibold text-slate-800 dark:text-slate-100 mb-3">Latest expenses</h3>
              {expenses.slice(0, 5).map((e) => (
                <div key={e.id} className="flex justify-between gap-3 py-2 border-b border-slate-100 last:border-0 text-sm">
                  <span className="min-w-0 truncate"><span className="text-slate-400 mr-2">{fmtDate(e.date)}</span>{e.item}</span>
                  <span className="font-semibold text-rose-600 whitespace-nowrap">{fmtAmt(e.amount)}</span>
                </div>
              ))}
              {expenses.length === 0 && <p className="text-sm text-slate-500">None yet.</p>}
            </div>
            <div className={`${cardCls} p-5`}>
              <h3 className="font-semibold text-slate-800 dark:text-slate-100 mb-3">Latest donations</h3>
              {donations.slice(0, 5).map((d) => (
                <div key={d.id} className="flex justify-between gap-3 py-2 border-b border-slate-100 last:border-0 text-sm">
                  <span className="min-w-0 truncate"><span className="text-slate-400 mr-2">{fmtDate(d.date)}</span>{d.anonymous ? 'Anonymous' : d.donorName}</span>
                  <span className="font-semibold text-emerald-600 whitespace-nowrap">{fmtAmt(d.amount)}</span>
                </div>
              ))}
              {donations.length === 0 && <p className="text-sm text-slate-500">None yet.</p>}
            </div>
          </div>
        </div>
      )}

      {addButton && (
        <div className="space-y-3">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search" className={inputCls} />
          <div className="flex flex-wrap items-center gap-2">
            {tab === 'expenses' && ['All', ...EXPENSE_CATEGORIES].map((c) => (
              <button key={c} onClick={() => setCategory(c)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${category === c ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200'}`}>
                {c}
              </button>
            ))}
            <div className="flex-1" />
            <button onClick={() => setModal({ kind: addButton.kind })} className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold text-white ${addButton.cls}`}>
              <Plus size={16} /> {addButton.label}
            </button>
          </div>
        </div>
      )}

      {tab === 'expenses' && (
        <div className={`${cardCls} overflow-x-auto`}>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase tracking-wide">
              <tr>
                <th className="text-left px-4 py-3">Date</th><th className="text-left px-4 py-3">Category</th>
                <th className="text-left px-4 py-3">Description</th><th className="text-left px-4 py-3">Paid to</th>
                <th className="text-left px-4 py-3">Bill</th><th className="text-right px-4 py-3">Amount</th><th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shownExpenses.map((e) => (
                <tr key={e.id} className="align-top">
                  <td className="px-4 py-3 whitespace-nowrap">{fmtDate(e.date)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{e.category || 'Other'}</td>
                  <td className="px-4 py-3 min-w-[180px]">
                    <div className="font-medium text-slate-800">{e.item}</div>
                    {(e.paymentMode || e.notes) && <div className="text-xs text-slate-500">{[e.paymentMode, e.notes].filter(Boolean).join(' · ')}</div>}
                  </td>
                  <td className="px-4 py-3">{e.paidTo || '—'}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {e.billUrl
                      ? <a href={e.billUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-indigo-600"><FileText size={14} />{e.billNo || 'View'}</a>
                      : (e.billNo || '—')}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold whitespace-nowrap">{fmtAmt(e.amount)}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-right">
                    <button onClick={() => setModal({ kind: 'expense', entry: e })} className="p-1.5 text-slate-400 hover:text-indigo-600" aria-label="Edit"><Pencil size={15} /></button>
                    <button onClick={() => remove('expense', e, 'expense')} className="p-1.5 text-slate-400 hover:text-rose-600" aria-label="Delete"><Trash2 size={15} /></button>
                  </td>
                </tr>
              ))}
              {shownExpenses.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-500">No expenses.</td></tr>}
            </tbody>
            {shownExpenses.length > 0 && (
              <tfoot><tr className="bg-slate-50 font-semibold">
                <td colSpan={5} className="px-4 py-3">Total ({shownExpenses.length})</td>
                <td className="px-4 py-3 text-right">{fmtAmt(sum(shownExpenses))}</td><td />
              </tr></tfoot>
            )}
          </table>
        </div>
      )}

      {tab === 'donations' && (
        <div className={`${cardCls} overflow-x-auto`}>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-xs uppercase tracking-wide">
              <tr>
                <th className="text-left px-4 py-3">Date</th><th className="text-left px-4 py-3">Donor</th>
                <th className="text-left px-4 py-3">Mode</th><th className="text-left px-4 py-3">Receipt / Ref.</th>
                <th className="text-right px-4 py-3">Amount</th><th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shownDonations.map((d) => (
                <tr key={d.id} className="align-top">
                  <td className="px-4 py-3 whitespace-nowrap">{fmtDate(d.date)}</td>
                  <td className="px-4 py-3 min-w-[160px]">
                    <div className={`font-medium ${d.anonymous ? 'italic text-slate-500' : 'text-slate-800'}`}>{d.anonymous ? 'Anonymous' : d.donorName}</div>
                    {d.notes && <div className="text-xs text-slate-500">{d.notes}</div>}
                  </td>
                  <td className="px-4 py-3">{d.paymentMode || '—'}</td>
                  <td className="px-4 py-3">{[d.receiptNo, d.reference].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="px-4 py-3 text-right font-semibold text-emerald-700 whitespace-nowrap">{fmtAmt(d.amount)}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-right">
                    <button onClick={() => setModal({ kind: 'donation', entry: d })} className="p-1.5 text-slate-400 hover:text-indigo-600" aria-label="Edit"><Pencil size={15} /></button>
                    <button onClick={() => remove('donation', d, 'donation')} className="p-1.5 text-slate-400 hover:text-rose-600" aria-label="Delete"><Trash2 size={15} /></button>
                  </td>
                </tr>
              ))}
              {shownDonations.length === 0 && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">No donations.</td></tr>}
            </tbody>
            {shownDonations.length > 0 && (
              <tfoot><tr className="bg-slate-50 font-semibold">
                <td colSpan={4} className="px-4 py-3">Total ({shownDonations.length})</td>
                <td className="px-4 py-3 text-right">{fmtAmt(sum(shownDonations))}</td><td />
              </tr></tfoot>
            )}
          </table>
        </div>
      )}

      {tab === 'pledges' && (
        <div className="space-y-3">
          {shownPledges.map((p) => (
            <div key={p.key} className={`${cardCls} p-4 space-y-2`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <p className="font-semibold text-slate-800">{p.donorName}</p>
                  <p className="text-xs text-slate-500">Pledged {fmtAmt(p.amount)}{p.date ? ` · since ${fmtDate(p.date)}` : ''}{p.notes ? ` · ${p.notes}` : ''}</p>
                </div>
                <p className="text-sm">
                  <span className="text-emerald-700 font-semibold">{fmtAmt(p.received)}</span> received ·{' '}
                  {p.due > 0 ? <span className="text-violet-700 font-semibold">{fmtAmt(p.due)} due</span> : <span className="text-emerald-700 font-semibold">Fulfilled</span>}
                </p>
              </div>
              <ProgressBar value={p.received} max={p.amount} color={p.due > 0 ? 'bg-violet-500' : 'bg-emerald-500'} />
              <div className="flex flex-wrap gap-2 pt-1">
                {p.entries.map((en) => (
                  <span key={en.id} className="inline-flex items-center gap-1 text-xs bg-slate-50 border border-slate-200 rounded-lg pl-2">
                    {fmtAmt(en.amount)}{en.date ? ` · ${fmtDate(en.date)}` : ''}
                    <button onClick={() => setModal({ kind: 'pledge', entry: en })} className="p-1 text-slate-400 hover:text-indigo-600" aria-label="Edit pledge"><Pencil size={12} /></button>
                    <button onClick={() => remove('pledge', en, 'pledge')} className="p-1 text-slate-400 hover:text-rose-600" aria-label="Delete pledge"><Trash2 size={12} /></button>
                  </span>
                ))}
              </div>
            </div>
          ))}
          {shownPledges.length === 0 && <p className={`${cardCls} p-6 text-center text-sm text-slate-500`}>No pledges.</p>}
          {shownPledges.length > 0 && (
            <p className="text-sm text-slate-600 text-right">Total pledged <b>{fmtAmt(totals.pledged)}</b> · outstanding <b className="text-violet-700">{fmtAmt(totals.pledgeDue)}</b></p>
          )}
        </div>
      )}

      {tab === 'settings' && isFounder && <SettingsPanel key={settings ? 'loaded' : 'empty'} settings={settings} />}

      <FinanceModal
        open={!!modal}
        onClose={() => setModal(null)}
        title={modal ? `${modal.entry ? 'Edit' : 'Add'} ${modal.kind}` : ''}
      >
        {modal?.kind === 'expense' && <ExpenseForm initial={modal.entry} onSave={(d) => save('expense', d)} onCancel={() => setModal(null)} />}
        {modal?.kind === 'donation' && <DonationForm initial={modal.entry} people={people} onSave={(d) => save('donation', d)} onCancel={() => setModal(null)} />}
        {modal?.kind === 'pledge' && <PledgeForm initial={modal.entry} people={people} onSave={(d) => save('pledge', d)} onCancel={() => setModal(null)} />}
      </FinanceModal>
    </div>
  )
}
