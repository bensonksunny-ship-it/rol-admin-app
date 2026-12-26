# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev          # start Vite dev server (hot reload)
npm run build        # production build → dist/ (also copies index.html → 404.html for SPA routing)
npm run lint         # ESLint
npm run preview      # preview prod build locally
npm run deploy       # build + deploy Firestore rules, hosting, and Cloud Functions
```

No test suite exists. Verification is manual in the browser.

## Environment

Copy `.env.example` → `.env` and fill in Firebase project credentials. All env vars are `VITE_FIREBASE_*` and are injected at build time via Vite's `import.meta.env`.

## Architecture Overview

### Stack
React 19 + Vite + Tailwind CSS v4 + Firebase (Auth, Firestore, Storage, Cloud Functions). Deployed as a PWA to Firebase Hosting.

### Routing & Page Model
`src/App.jsx` defines all routes inside a single `ProtectedRoute → MainLayout` shell. Most department pages resolve to `/department/:slug` → `DepartmentHub.jsx`. Exceptions are worship (custom page), cell (has `ShepherdView`), and a few standalone pages (Sunday, Finance, etc.).

### The Two Giant Files
- **`src/pages/DepartmentHub.jsx`** (~8000+ lines): Generic hub used by almost every department. A single `slug` param (from the URL) controls which tabs render, which Firestore collections are read, and which panels appear. Tab sets per slug are defined in `src/constants/departmentTabs.js`. All feature code for every department lives inline here.
- **`src/services/firestore.js`**: Single module exporting every Firestore read/write/subscribe function used by the whole app. No per-collection service files.

### Auth & Roles
`src/context/AuthContext.jsx` reads the Firebase user's Firestore profile (`users/{uid}`) and enriches it with:
- `positions[]` – array of `{department, role|position}` objects (new schema uses `role: 'DIRECTOR'|'LEADER'`, legacy uses `position: 'Director'|'Cell Leader'`)
- `departments[]` – derived from positions, synced back to Firestore automatically
- `globalRole: 'FOUNDER'` – from Firebase custom claims; bypasses all access checks

Access helpers live in `src/utils/access.js` (`hasAccess`, `getDepartmentRole`, `isFounder`) and `src/utils/cellReportPermissions.js` (`isCellDirectorInPositions`, `isCellLeaderInPositions`, `canEditCellReport`).

Role hierarchy (highest → lowest): `Founder (FOUNDER globalRole) → Director → Coordinator/Cell Leader → Viewer`.

### Cell Department
The Cell department is more complex than others:
- `/department/cell` loads `DepartmentHub.jsx` for tabs: `summary | cellGroups | reports | leaderEntry | operations`
- **`ShepherdView.jsx`** is rendered inside `DepartmentHub` as the `leaderEntry` tab content. It contains `ShepherdCareTab` (director view) and `MyFellowshipTab` (cell leader view).
- Cell leader identity: `isCellLeaderInPositions(userProfile)` + `userProfile.cellId` / `userProfile.cellGroupId` linking to a cell group doc
- Cell director identity: `isCellDirectorInPositions(userProfile)`

### PCS (Personal Caring System)
Lives in the `caring` slug of `DepartmentHub`. Key collections:
- `caring_pcs` – PCS entries; soft-deleted via `status: 'inactive'`
- `pcs_fill_invitations` – Caring Director → Cell Leader profile-fill requests
- `pcs_add_notifications` – Cell Leader → Caring "add this person to PCS" requests
- `pcs_lookup` – denormalized name/phone lookup for fast search

### Relocated = former everywhere (rule)
Marking a PCS person **Relocated** (Caring Director / Founder, not the Caring Assistant) moves them to PCS → Former and makes them former in their cell roster, cell leadership, department + Worship teams, Deacon Office, Director Board, Sunday Leader list and app roles. **Bring back** (or Active, or adding them to PCS again) restores all of it. Both run in one transaction in `functions/relocation.js` (callable `pcsRelocation`); what each record held is saved in `pcs_relocations/{pcsEntryId}` (server-only). Never write `relocated` from the client. A new kind of membership / role record must be added to both `relocatePerson` and `restorePerson`. `getPCSEntries()` still returns relocated people: filter with `isRelocated` for active lists and counts.

### Applications Progress (rule)
Levels for every application made through the app (Baptism, Baby Dedication, Marriage, Membership, and any future type) come from `utils/applicationProgress.js` (`applicationLevels`). On My Workspace (Founder, Caring staff, Caring Assistant, First Lady) — Nov 2026, user's call: the **Membership Onboarding Pipeline** covers Membership (no separate Membership ribbon); **Baptism, Dedication and Marriage** each get a ribbon (`components/workspace/ApplicationsProgressWidget.jsx`, `only` prop) laid out exactly like the pipeline (three-level row accordion, dot tracker "Stage X of Y", badge, Show completed). Every type — Membership included — uses the same **Withhold Application / Cancel Application** panel (`components/caring/ApplicationHoldPanel.jsx`; `withholdApplication` / `resumeApplication` / `cancelApplication(type, app)` in `firestore.js`); a withheld one leaves the ribbons + notifications and shows on the PCS profile with **Continue Application** (`BaptismEntryProgress`, `WithheldApplicationCard`, `WithheldMembershipCard`). The combined **"Applications & Form Requests"** review card was removed (Nov 2026, user's call: each type already has its own ribbon) — don't re-add a combined view unasked. Approve / Request Info / Reject / Link to event / Mark completed now live inside the expanded ribbon rows: Baptism via `BaptismStageActions.jsx`, Dedication / Marriage via `components/workspace/EventStageActions.jsx`. Rows share `utils/applicationRow.js` + `components/workspace/applicationRowParts.jsx`. Inline stage actions (Nov 2026): an expanded Baptism row shows the current stage's own controls (`components/workspace/BaptismStageActions.jsx`: send link / mark submitted, cell selector + notify / record sign-off, exam link / mark passed via `exam.manualPass`, approve / request info, batch selector + link, mark batch completed, then the certificate stages: Documentation = print + tick the application form, exam paper and government ID card, then file them under a file number (`archiveFile.no`, also `member_profiles.baptismFileNo`) (`BaptismDocumentation.jsx`), enter certificate number, print + mark certificate issued — the application stays in progress until the certificate is issued, Dec 2026, user's call) — in the stage card at summary level, under the current step at full level; `rights.canAct` / `rights.canDecide` come from `MyWorkspace.jsx`. Membership rows get the same via `components/caring/MembershipStageQuickActions.jsx` (Stage 3 link resend; stages 4–8 open the tracker's stage window via `initialOpenStageKey`). A new application type must: be added to `APPLICATION_TYPE_KEYS`/`APPLICATION_TYPES` (`utils/pastoralApplications.js`) and to `APPLICATION_COLLECTIONS` (`services/firestore.js`), get a case in `applicationLevels`, and have its collection's `list` opened to `canAccessDept('First Lady')` in `firestore.rules`.

### Verification = government ID check (rule)
The Verification stage of Baptism, Marriage (both partners) and Membership needs the government ID's type, its document number, and staff confirming the application's name matches the card (`utils/idVerification.js`, `components/caring/IdCheckFields.jsx`; Dec 2026, user's call). Stored on the application only (`idVerification`; marriage: `pipeline.stages.verification`), or `person_documents` for a paper membership form. Never write the number to `caring_pcs`: every signed-in user can read it. Being on a baptism batch does not count as verified (`baptismVerified`).

### Key Firestore Collections
| Collection | Purpose |
|---|---|
| `users` | User profiles + roles |
| `cell_groups` | Cell group definitions |
| `cell_members` | Members per cell group |
| `cell_reports` | Weekly cell meeting reports |
| `sunday_reports` | Sunday service reports; `sundayCellAttendance[cellId]` holds member name arrays |
| `sunday_service_attendance` | Sunday attendance by member doc ID |
| `caring_pcs` | PCS care entries |
| `baptism_exam_bank` / `baptism_exam_keys` | Baptism exam: the 3 question sets with answers, and the answer key bound to each exam link. Staff only. Never copy answers or a score onto `baptism_applications` before Caring releases the result (the applicant's link can read it); release then copies that set's key to `exam.answerKey` so the applicant sees their answer sheet + PDF (Dec 2026, user's call) |
| `tasks` | Cross-department tasks |
| `department_assignments` | Per-slug assignment data (Worship, D Light, etc.) |
| `dismissed_notifications` | Per-user "Ignore" state for My Workspace's notification bell; doc id `{uid}_{notificationId}` |
| `notification_todo_additions` | Per-user "already added to To-Do" flag for the bell (separate from dismissal); doc id `{uid}_{notificationId}` |

### Sunday Attendance Pattern
Name-based matching is preferred over doc-ID matching. `sunday_reports.sundayCellAttendance[cellId]` stores lowercased member names; use `getRecentSundayAttendanceNamesByCell(cellId)` and compare against `String(member.name).trim().toLowerCase()`.

### Tailwind CSS v4
Uses the new `@tailwindcss/vite` plugin. No `tailwind.config.js` — configuration is done in CSS via `@theme`. Utility classes work the same but the config system is different from v3.

### Firestore Security Rules
`firestore.rules` uses helper functions `isSignedIn()`, `isFullAccess()`, `canAccessDept(deptName)`. When adding a new collection, add a matching `match` block following the existing pattern — `canAccessDept('Cell')` for cell-scoped writes, `canAccessDept('Caring')` for caring-scoped writes, etc.

### Caring Assistant (role)
A `Caring Assistant` position (Caring only) — or an `Associate` position under Caring, which gets the identical access (`CARING_ASSISTANT_POSITIONS` in `constants/roles.js`) — runs Caring's day-to-day operations (PCS, applications, events, moving applications through stages) and sees Applications Progress. It is treated as `COORDINATOR` by `getDepartmentRole`, but `isCaringAssistantOnly()` / `canMakeCaringDecisions()` (`utils/access.js`) hold back Director decisions: approve/reject applications, Pastoral Approval, withdrawing submitted applications, Remove from PCS, duplicate merges, deleting events, Caring Team and Finance tabs. `firestore.rules` mirrors this with `isCaringAssistantOnly()`, `caringAppUpdate()`, `caringAppDelete()`.
