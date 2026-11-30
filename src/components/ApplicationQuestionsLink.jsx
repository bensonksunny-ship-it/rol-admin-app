import { Link } from 'react-router-dom'
import { ListChecks, ChevronRight } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { canEditApplicationQuestions, getDepartmentRole } from '../utils/access'

export const APPLICATION_QUESTIONS_PATH = '/settings/application-questions'
// Caring staff (incl. the Caring Assistant / Associate) edit it in the Caring Hub's "Application Questions" tab.
export const CARING_APPLICATION_QUESTIONS_PATH = '/department/caring?tab=applicationQuestions'

/**
 * Entry point to Application Questions & Instructions settings — rendered on My
 * Workspace (applications area), the SP Office Control Center and the Senior Pastor
 * hub. Renders nothing for anyone who can't edit them.
 */
export default function ApplicationQuestionsLink({ className = '' }) {
  const { userProfile, isFounder, isSeniorPastor } = useAuth()
  if (!(isFounder || isSeniorPastor || canEditApplicationQuestions(userProfile))) return null
  const inCaring = isFounder || !!getDepartmentRole(userProfile, 'Caring')
  return (
    <Link to={inCaring ? CARING_APPLICATION_QUESTIONS_PATH : APPLICATION_QUESTIONS_PATH}
      className={`group flex items-center gap-3 rounded-2xl border border-slate-200/80 bg-white/80 dark:bg-slate-900/80 dark:border-slate-700 px-4 py-3 shadow-sm hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors ${className}`}>
      <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center flex-shrink-0">
        <ListChecks size={18} />
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-sm font-bold text-slate-800 dark:text-slate-100">Application Questions & Instructions</span>
        <span className="block text-xs text-slate-500 dark:text-slate-400 truncate">Edit what Cell Leaders and Deacons answer for Baptism &amp; Membership</span>
      </span>
      <ChevronRight size={18} className="text-slate-400 group-hover:translate-x-0.5 transition-transform" />
    </Link>
  )
}
