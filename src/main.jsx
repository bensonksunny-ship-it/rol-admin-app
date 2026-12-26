import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary'
import { getFirebaseInitError, isFirebaseConfigured } from './lib/firebase'

function SetupMessage() {
  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
      fontFamily: 'system-ui, sans-serif',
      background: '#f8fafc',
      color: '#1e293b',
    }}>
      <div style={{ maxWidth: 480, textAlign: 'center' }}>
        <h1 style={{ fontSize: '1.5rem', marginBottom: 12 }}>River Of Life Admin App</h1>
        <p style={{ marginBottom: 16, color: '#64748b' }}>
          Firebase is not configured. Add a <strong>.env</strong> file in the project root with your Firebase keys.
        </p>
        <p style={{ fontSize: '0.875rem', color: '#64748b', textAlign: 'left' }}>
          Required variables: VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_STORAGE_BUCKET, VITE_FIREBASE_MESSAGING_SENDER_ID, VITE_FIREBASE_APP_ID
        </p>
        <p style={{ fontSize: '0.875rem', marginTop: 12, color: '#64748b' }}>
          See DEPLOYMENT.md for how to get these from Firebase Console.
        </p>
      </div>
    </div>
  )
}

function FirebaseInitFailedMessage() {
  const err = getFirebaseInitError()
  const msg = err?.message || String(err || 'Unknown error')
  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
      fontFamily: 'system-ui, sans-serif',
      background: '#fef2f2',
      color: '#7f1d1d',
    }}>
      <div style={{ maxWidth: 560, textAlign: 'left' }}>
        <h1 style={{ fontSize: '1.25rem', marginBottom: 12 }}>Firebase could not start</h1>
        <p style={{ marginBottom: 12, color: '#991b1b' }}>
          Check your <strong>.env</strong> values and restart the dev server (<code style={{ background: '#fee2e2', padding: '2px 6px', borderRadius: 4 }}>npm run dev</code>).
        </p>
        <pre style={{ fontSize: 12, overflow: 'auto', background: '#fff', padding: 12, borderRadius: 8, border: '1px solid #fecaca' }}>{msg}</pre>
      </div>
    </div>
  )
}

function Root() {
  if (getFirebaseInitError()) {
    return <FirebaseInitFailedMessage />
  }
  if (!isFirebaseConfigured()) {
    return <SetupMessage />
  }
  return (
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  )
}

// When a new service worker takes over (skipWaiting activated), reload so the
// page runs the updated bundle instead of the old cached one.
if (import.meta.env.DEV && 'serviceWorker' in navigator) {
  // The dev server never registers a worker, so any registration here is a stale
  // production one that would shadow live code. Drop it and its caches.
  navigator.serviceWorker.getRegistrations().then(async (regs) => {
    if (!regs.length) return
    await Promise.all(regs.map((r) => r.unregister()))
    const keys = await caches.keys()
    await Promise.all(keys.map((k) => caches.delete(k)))
    window.location.reload()
  })
} else if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    window.location.reload()
  })
  // On mobile PWA the SW update check only fires on page load.
  // Re-check whenever the user brings the app to the foreground.
  navigator.serviceWorker.ready.then(reg => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update()
    })
  })
}

// Some parts (PDF downloads) load on demand. After an app update their old files are gone
// from the server, so a tab opened before it can't load them until it is refreshed.
window.addEventListener('vite:preloadError', () => {
  if (navigator.onLine && window.confirm('The app has been updated. Refresh now, then try again? Anything typed but not saved will be lost.')) window.location.reload()
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
