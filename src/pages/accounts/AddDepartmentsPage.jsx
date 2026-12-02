import { useState, useEffect } from 'react'
import { EXPENSE_CATEGORIES, DEPARTMENT_NAME_ALIAS_NAMES } from '../../constants/roles'
import { DEPARTMENT_LIST, displayDeptName } from '../../constants/departments'
import PersonSearchInput from '../../components/PersonSearchInput'
import {
  getExpenseDepartments,
  addExpenseDepartment,
  deleteExpenseDepartment,
} from '../../services/firestore'

export default function AddDepartmentsPage() {
  const [departments, setDepartments] = useState([])
  const [loading, setLoading] = useState(true)
  const [newName, setNewName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [deletingId, setDeletingId] = useState(null)

  useEffect(() => {
    load()
  }, [])

  async function load() {
    setLoading(true)
    try {
      const data = await getExpenseDepartments()
      setDepartments(data)
    } catch {
      // list stays empty
    } finally {
      setLoading(false)
    }
  }

  const existingNamesLower = [
    ...EXPENSE_CATEGORIES.map(n => n.toLowerCase()),
    // Aliases ('Event M', 'Cell', …) already mean a default department.
    ...DEPARTMENT_NAME_ALIAS_NAMES.map(n => n.toLowerCase()),
    ...departments.map(d => d.name.toLowerCase()),
  ]

  // RFF is deliberately kept off the church-wide department roster (see
  // docs/superpowers/specs/2026-08-26-rff-department-design.md) — excluded
  // here too since this page is reachable by Accounts staff generally, not
  // just Founder.
  const departmentSuggestions = DEPARTMENT_LIST
    .filter(d => d.slug !== 'rff')
    .map(d => displayDeptName(d.name))
    .filter(name => !existingNamesLower.includes(name.toLowerCase()))
    .map(name => ({ id: name, name }))

  async function handleAdd(e) {
    e.preventDefault()
    const trimmed = newName.trim()
    if (!trimmed) { setError('Department name is required.'); return }
    if (existingNamesLower.includes(trimmed.toLowerCase())) {
      setError('This department already exists.')
      return
    }
    setError('')
    setSaving(true)
    try {
      await addExpenseDepartment(trimmed)
      setNewName('')
      await load()
    } catch (err) {
      console.error('addExpenseDepartment error:', err)
      setError(err?.message || err?.code || 'Failed to add. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(id) {
    try {
      await deleteExpenseDepartment(id)
      setDeletingId(null)
      setDepartments(prev => prev.filter(d => d.id !== id))
    } catch {
      setError('Failed to delete. Please try again.')
    }
  }

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-4">
        <h3 className="text-sm font-semibold text-slate-700">Add Department</h3>
        <form onSubmit={handleAdd} className="flex items-center gap-3">
          <div className="flex-1">
            <PersonSearchInput
              value={newName}
              onChange={val => { setNewName(val); setError('') }}
              people={departmentSuggestions}
              placeholder="Department name"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium disabled:opacity-50 transition"
          >
            {saving ? 'Adding…' : 'Add'}
          </button>
        </form>
        {error && <p className="text-xs font-medium text-red-600">{error}</p>}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100">
          <p className="text-sm font-semibold text-slate-700">
            Departments in dropdown
            <span className="ml-2 text-xs font-normal text-slate-400">
              ({EXPENSE_CATEGORIES.length} default · {departments.length} added)
            </span>
          </p>
        </div>

        {loading ? (
          <div className="p-5 text-center text-slate-500 text-sm">Loading…</div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {EXPENSE_CATEGORIES.map(name => (
              <li key={name} className="flex items-center justify-between px-4 py-3">
                <span className="text-sm text-slate-700">{name}</span>
                <span className="text-xs text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">Default</span>
              </li>
            ))}
            {departments.map(dept => (
              <li key={dept.id} className="flex items-center justify-between px-4 py-3">
                <span className="text-sm text-slate-700">{dept.name}</span>
                {deletingId === dept.id ? (
                  <span className="flex items-center gap-2 text-xs">
                    <span className="text-slate-600">Delete?</span>
                    <button
                      type="button"
                      onClick={() => handleDelete(dept.id)}
                      className="text-red-600 font-medium hover:underline"
                    >
                      Yes
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingId(null)}
                      className="text-slate-500 hover:underline"
                    >
                      No
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setDeletingId(dept.id)}
                    className="text-xs text-red-500 hover:text-red-700 hover:underline"
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
            {departments.length === 0 && (
              <li className="px-4 py-6 text-center text-slate-400 text-sm">
                No custom departments added yet.
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  )
}
