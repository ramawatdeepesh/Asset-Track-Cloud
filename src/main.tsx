import {Capacitor} from '@capacitor/core';
import {registerSW} from 'virtual:pwa-register';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import {
  clearAccessibleCookies,
  refreshBuildSessionIfNeeded,
  triggerGuardedReload,
} from './services/sessionRefresh.ts';
import './index.css';

if (typeof window !== 'undefined') {
  // Strip one-time cache-bust query param after a forced clean reload
  try {
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.has('_refresh')) {
      currentUrl.searchParams.delete('_refresh');
      window.history.replaceState({}, '', currentUrl.toString());
    }
  } catch {
    // Ignore history API errors
  }

  // Refresh stale domain cookies and non-active caches whenever a new build deploys
  refreshBuildSessionIfNeeded();

  // Recover automatically if a stale tab requests an old hashed chunk after a deploy
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    clearAccessibleCookies();
    triggerGuardedReload();
  });
}

if (
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  !Capacitor.isNativePlatform()
) {
  if (import.meta.env.PROD) {
    const hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      clearAccessibleCookies();
      triggerGuardedReload();
    });

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        clearAccessibleCookies();
        void updateSW(true);
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;

        const checkForUpdates = () => {
          void registration.update().catch(() => {});
        };

        // Check immediately, whenever the tab regains visibility, and every 15 minutes
        checkForUpdates();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkForUpdates();
          }
        });
        window.setInterval(checkForUpdates, 15 * 60 * 1000);
      },
    });
  } else {
    navigator.serviceWorker.getRegistrations().then((regs) => {
      regs.forEach((reg) => reg.unregister());
    }).catch(() => {});
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
