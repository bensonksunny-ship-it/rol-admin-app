import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import ProtectedRoute from './components/ProtectedRoute'
import MainLayout from './components/Layout/MainLayout'
import ErrorBoundary from './components/ErrorBoundary'
import Login from './pages/Login'
import MyWorkspace from './pages/MyWorkspace'
import Departments from './pages/Departments'
import DepartmentDetail from './pages/DepartmentDetail'
import Tasks from './pages/Tasks'
import SundayMinistry from './pages/SundayMinistry'
import SundayPlanning from './pages/SundayPlanning'
import Finance from './pages/Finance'
import Reports from './pages/Reports'
import DepartmentWorship from './pages/DepartmentWorship'
import SundayReport from './pages/SundayReport'
import BaptismApply from './pages/BaptismApply'
import BaptismExam from './pages/BaptismExam'
import MembershipApply from './pages/MembershipApply'
import DedicationApply from './pages/DedicationApply'
import BaptismDeclarationSign from './pages/BaptismDeclarationSign'
import MarriageApply from './pages/MarriageApply'
import WorshipApply from './pages/WorshipApply'
import MissionTripPlan from './pages/MissionTripPlan'
import SundayProgram from './pages/SundayProgram'
import SundayCrew from './pages/SundayCrew'
import Sunday from './pages/Sunday'
import SundayReportsHistory from './pages/sunday/SundayReportsHistory'
import DepartmentHub from './pages/DepartmentHub'
import DepartmentPastorView from './pages/DepartmentPastorView'
import DepartmentPastorUpdates from './pages/DepartmentPastorUpdates'
import AdminUserManagement from './pages/AdminUserManagement'
import CellUserManagement from './pages/CellUserManagement'
import SundayMinistryPastor from './pages/SundayMinistryPastor'
import SeniorPastorHub from './pages/SeniorPastorHub'
import FirstLadyHub from './pages/FirstLadyHub'
import ApplicationQuestionsSettings from './pages/ApplicationQuestionsSettings'
import EntryPage from './pages/accounts/EntryPage'
import SundayCashCountPage from './pages/SundayCashCountPage'
import DLightMembers from './pages/DLightMembers'
import PeopleDirectory from './pages/PeopleDirectory'
import WorklistSheet from './pages/WorklistSheet'
import BoardPresentView from './pages/BoardPresentView'
import MediaLiveControl from './pages/MediaLiveControl'
import WorshipLiveControl from './pages/WorshipLiveControl'
import EventLiveControl from './pages/EventLiveControl'
import RFFHub from './pages/rff/RFFHub'
import RFFProgramPage from './pages/rff/RFFProgramPage'
import FileManager from './pages/FileManager'
import BuildingProject from './pages/BuildingProject'
import OfflineBanner from './components/OfflineBanner'

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ErrorBoundary>
          <Routes>
            <Route path="/login" element={<Login />} />
            {/* Public — opened from the PCS baptism QR code; no login. Access is the
                unguessable token in the link (see firestore.rules → baptism_applications). */}
            <Route path="/baptism-apply" element={<BaptismApply />} />
            {/* Public — Baptism Stage 5 MCQ exam on the same application token; opens once approved and linked to a baptism batch. */}
            <Route path="/baptism-exam" element={<BaptismExam />} />
            {/* Public — PCS membership QR code; same token model (firestore.rules → membership_applications). */}
            <Route path="/membership-apply" element={<MembershipApply />} />
            {/* Public — PCS baby dedication QR code (firestore.rules → dedication_applications). */}
            <Route path="/dedication-apply" element={<DedicationApply />} />
            {/* Public — membership Stage 4 baptism self-declaration (firestore.rules → baptism_self_declarations). */}
            <Route path="/baptism-declaration" element={<BaptismDeclarationSign />} />
            {/* Public — PCS marriage (Holy Matrimony) QR code (firestore.rules → marriage_applications). */}
            <Route path="/marriage-apply" element={<MarriageApply />} />
            <Route path="/worship-apply" element={<WorshipApply />} />
            <Route path="/mission-trip" element={<MissionTripPlan />} />
            {/* Public — Media Control Center for the media desk; the token is the access (firestore.rules → media_live). */}
            <Route path="/media-live/:token" element={<MediaLiveControl />} />
            {/* Same, filtered to one operator station (projection, sound, lighting, stream, camera). */}
            <Route path="/media-live/:token/:station" element={<MediaLiveControl />} />
            {/* Public — Worship Control Center for team members without a login (firestore.rules → worship_live). */}
            <Route path="/worship-live/:token" element={<WorshipLiveControl />} />
            {/* Public — Event Management Live Control for volunteers without a login; ?token= is the access (firestore.rules → event_live). */}
            <Route path="/live/:eventId" element={<EventLiveControl />} />
            <Route
              path="/board-present/:meetingId"
              element={
                <ProtectedRoute>
                  <BoardPresentView />
                </ProtectedRoute>
              }
            />
            <Route
              path="/"
              element={
                <ProtectedRoute>
                  <MainLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<MyWorkspace />} />
              <Route path="analytics" element={<Navigate to="/" replace />} />
              <Route path="departments" element={<Departments />} />
              <Route path="departments/:slug" element={<DepartmentDetail />} />
              <Route path="tasks" element={<Tasks />} />
              <Route path="sunday-ministry" element={<SundayMinistry />} />
              <Route path="sunday-planning" element={<SundayPlanning />} />
              <Route path="finance" element={<Finance />} />
              <Route path="reports" element={<Reports />} />
              <Route path="admin/users" element={<AdminUserManagement />} />
              <Route path="people" element={<PeopleDirectory />} />
              <Route path="worklist" element={<WorklistSheet />} />
              <Route path="rff" element={<RFFHub />} />
              <Route path="rff/:programId" element={<RFFProgramPage />} />
              <Route path="files" element={<FileManager />} />
              <Route path="building-project" element={<BuildingProject />} />
              <Route path="cell/users" element={<CellUserManagement />} />
              <Route path="department/worship" element={<DepartmentWorship />} />
              <Route path="department/worship/applications" element={<Navigate to="/department/worship?tab=theTeam&panel=applications" replace />} />
              <Route path="department/sunday-ministry/sunday" element={<Sunday />} />
              <Route path="department/sunday-ministry/sunday-report" element={<SundayReport />} />
              <Route path="department/sunday-ministry/sunday-program" element={<SundayProgram />} />
              <Route path="department/sunday-ministry/assign" element={<SundayCrew />} />
              <Route path="department/sunday-ministry/reports" element={<SundayReportsHistory />} />
              <Route path="department/cell/cell-report" element={<Navigate to="/department/cell?tab=reports" replace />} />
              <Route path="department/cell/cell-history" element={<Navigate to="/department/cell?tab=reports" replace />} />
              <Route path="department/cell/shepherd" element={<Navigate to="/department/cell?tab=shepherdCare" replace />} />
              <Route path="department/cell/midweek" element={<Navigate to="/department/cell?tab=midweek" replace />} />
              <Route path="department/junior-c" element={<Navigate to="/department/river-kids" replace />} />
              <Route path="department/build-c" element={<Navigate to="/department/building-care" replace />} />
              <Route path="department/d-light/members" element={<DLightMembers />} />
              <Route path="department/accounts/cash-counter" element={<SundayCashCountPage />} />
              <Route path="department/:slug" element={<DepartmentHub />}>
                <Route path="entry/*" element={<EntryPage />} />
              </Route>
              <Route path="department/:slug/pastor" element={<DepartmentPastorView />} />
              <Route path="department/:slug/pastor/updates" element={<DepartmentPastorUpdates />} />
              <Route path="sunday-cash-count" element={<Navigate to="/department/accounts/cash-counter" replace />} />
              <Route path="sunday-ministry-pastor" element={<SundayMinistryPastor />} />
              <Route path="senior-pastor" element={<SeniorPastorHub />} />
              <Route path="first-lady" element={<FirstLadyHub />} />
              <Route path="settings/application-questions" element={<ApplicationQuestionsSettings />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          <OfflineBanner />
        </ErrorBoundary>
      </AuthProvider>
    </BrowserRouter>
  )
}

export default App
