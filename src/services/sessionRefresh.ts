const BUILD_ID_STORAGE_KEY = 'asset_track_active_build_id';
const RELOAD_GUARD_STORAGE_KEY = 'asset_track_last_auto_reload_ms';
const RELOAD_COOLDOWN_MS = 15_000;

/**
 * Expires all JS-accessible cookies across the current host, parent apex domain,
 * and common paths so stale domain cookies from older builds/hosts never linger.
 * Note: Firebase Cloud Auth persists tokens in IndexedDB (`firebaseLocalStorageDb`),
 * so clearing document cookies will not sign users out unexpectedly.
 */
export function clearAccessibleCookies(): void {
  if (typeof document === 'undefined' || !document.cookie) return;

  const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
  const hostParts = hostname.split('.').filter(Boolean);
  const domains: (string | null)[] = [null];

  if (hostname && hostname !== 'localhost' && !/^\d+(\.\d+){3}$/.test(hostname)) {
    domains.push(hostname, `.${hostname}`);
    if (hostParts.length >= 2) {
      const apex = hostParts.slice(-2).join('.');
      domains.push(apex, `.${apex}`);
    }
  }

  const paths = ['/'];
  if (typeof window !== 'undefined' && window.location.pathname && window.location.pathname !== '/') {
    paths.push(window.location.pathname);
  }

  const cookies = document.cookie.split(';');
  const expiry = 'Thu, 01 Jan 1970 00:00:00 GMT';

  for (const rawCookie of cookies) {
    const eqIndex = rawCookie.indexOf('=');
    const name = (eqIndex > -1 ? rawCookie.slice(0, eqIndex) : rawCookie).trim();
    if (!name) continue;

    for (const path of paths) {
      for (const domain of domains) {
        const domainAttr = domain ? `; domain=${domain}` : '';
        document.cookie = `${name}=; expires=${expiry}; max-age=0; path=${path}${domainAttr}; SameSite=Lax`;
        if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
          document.cookie = `${name}=; expires=${expiry}; max-age=0; path=${path}${domainAttr}; Secure; SameSite=None`;
        }
      }
    }
  }
}

/**
 * Clears Cache Storage buckets. When `includeWorkboxPrecache` is false,
 * active Workbox precaches are left to Workbox's own `cleanupOutdatedCaches`.
 */
export async function clearBrowserCaches(includeWorkboxPrecache = false): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const cacheNames = await window.caches.keys();
    await Promise.all(
      cacheNames
        .filter((name) => includeWorkboxPrecache || !name.startsWith('workbox-precache-'))
        .map((name) => window.caches.delete(name))
    );
  } catch {
    // Ignore cache access errors in restricted webviews
  }
}

/**
 * Runs once per deployment when a newer build ID is detected.
 * Refreshes stale browser cookies and non-active caches so returning
 * browsers match a fresh Incognito session automatically.
 */
export function refreshBuildSessionIfNeeded(): void {
  if (typeof window === 'undefined') return;

  const currentBuildId =
    typeof __APP_BUILD_ID__ === 'string' && __APP_BUILD_ID__.length > 0
      ? __APP_BUILD_ID__
      : 'dev';

  try {
    const previousBuildId = window.localStorage.getItem(BUILD_ID_STORAGE_KEY);
    if (previousBuildId === currentBuildId) {
      return;
    }

    window.localStorage.setItem(BUILD_ID_STORAGE_KEY, currentBuildId);
    clearAccessibleCookies();
    void clearBrowserCaches(false);
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

/**
 * Safely guards automatic reloads (e.g. SW controller change or chunk load error)
 * so the page never enters a reload loop.
 */
export function triggerGuardedReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const lastReload = Number(window.sessionStorage.getItem(RELOAD_GUARD_STORAGE_KEY) || '0');
    if (now - lastReload < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(RELOAD_GUARD_STORAGE_KEY, String(now));
  } catch {
    // Proceed even if sessionStorage is unavailable
  }

  window.location.reload();
  return true;
}

/**
 * Full manual recovery: clears cookies, wipes all Cache Storage buckets,
 * unregisters stale Service Workers, and reloads cleanly from the network.
 */
export async function forceCleanReload(): Promise<void> {
  if (typeof window === 'undefined') return;

  clearAccessibleCookies();
  await clearBrowserCaches(true);

  if ('serviceWorker' in navigator) {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((reg) => reg.unregister()));
    } catch {
      // Ignore SW unregister errors
    }
  }

  try {
    const url = new URL(window.location.href);
    url.searchParams.set('_refresh', String(Date.now()));
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
}
