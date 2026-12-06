// ShelfyAI Supabase Authentication

// ---------- Native app (Google Play / App Store) mode ----------
// The Capacitor wrapper in ../../shelfy-app loads this same live site and
// appends "ShelfyApp/<version>" to the WebView's user agent
// (capacitor.config.json -> appendUserAgent). Store payment policies don't
// allow selling digital goods (subscriptions, scan packs) inside an app
// through Stripe, so in the app every purchase entry point is hidden and
// /pricing + /plan are unreachable -- plans are bought on the website,
// the app just uses whatever tier the account already has.
// "Continue with Google": Google refuses OAuth inside an embedded WebView
// (403 disallowed_useragent), so the app opens it in the system browser
// (shelfyNativeGoogle below); app builds without that plugin hide the button.
// auth.js is the one script every app page (and login.html) loads, which
// is why this lives here instead of in each page.
window.SHELFY_NATIVE_APP = /ShelfyApp\//.test(navigator.userAgent);
/** a native plugin the app has (its JS proxy, or at least its header from the native side) */
window.shelfyHasPlugin = (name) => !!(window.Capacitor && (window.Capacitor.Plugins?.[name]
  || (window.Capacitor.PluginHeaders || []).some((h) => h.name === name)));
if (window.SHELFY_NATIVE_APP) {
  const _path = location.pathname.replace(/\.html$/, '');
  if (_path === '/pricing' || _path === '/plan') location.replace('/settings');
  document.documentElement.classList.add('native-app');
  const _nativeCss = document.createElement('style');
  _nativeCss.textContent = [
    'a[href="/pricing"]', 'a[href^="/pricing#"]', 'a[href="/plan"]',
    '.user-menu-item[onclick="goToPlanPage()"]',
    '#analyticsPaywall .btn-upgrade',
    '#stPool .st-buy-primary', '#stPool .st-buy-second', '#upgradeRow',
    '#stSheet .st-opt[onclick="buyScanPack()"]', '#stSheet .st-opt[onclick="openCustomerPortal()"]',
    '.scm-upsell', '#aimBuyBtn', '#uimBuyBtn', '#uimOutOfScans',
    '.notif-open-link[onclick*="/pricing"]',
    // (Google: only where the app can do it in the system browser, see
    // shelfyNativeGoogle below -- app builds before 1.1 have no Browser plugin)
    ...(window.shelfyHasPlugin('Browser') ? [] : ['.google-btn', '.google-btn + .divider']),
    // The website's chrome has no place in the app: no footer, no light/dark switch
    // (the theme stays in Settings), no hamburger menu (the bottom nav and the
    // user menu cover it), and on the login page none of the site's links.
    'footer', '.navbar .theme-toggle-wrapper', '.navbar .hamburger',
    // (no cookie banner either: nothing reads the consent, Shelfy only uses what it needs
    // to work. If analytics ever comes in, the app needs its own consent for it.)
    '#shelfy-cookie-banner',
    ...(_path === '/login' ? ['.navbar .nav-links'] : [])
  ].join(',') + '{display:none !important}'
    // (phones: the bottom nav does the navigating; a tablet keeps the top links)
    + '@media (max-width:768px){.navbar .nav-links{display:none !important}}';
  document.head.appendChild(_nativeCss);
}
// Eagerly hydrate store from localStorage so it's available synchronously
// before any async auth/store setup has a chance to run.
window.currentStoreId   = localStorage.getItem('shelfy_store_id')   || null;
window.currentStoreName = localStorage.getItem('shelfy_store_name') || null;

// Replace these with your actual Supabase credentials
const SUPABASE_URL = 'https://qakldmfmdlwvehseaksy.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFha2xkbWZtZGx3dmVoc2Vha3N5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njg0MzUyNjksImV4cCI6MjA4NDAxMTI2OX0.9lJCzZMUzAUeKEtRTvSpubK6Zp2Pem757IStLd-ZV8E';

// Initialize Supabase client (only if not already initialized)
if (typeof window.supabaseClient === 'undefined') {
  try {
    window.supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: window.localStorage
      }
    });
  } catch (error) {
    console.error('Failed to initialize Supabase:', error);
    // If Supabase fails to initialize, redirect to login
    if (!window.location.pathname.includes('/login') && window.location.pathname !== '/') {
      window.location.href = '/login';
    }
  }
}

const supabaseClient = window.supabaseClient;

// ---------- Google sign-in in the native app ----------
// Google refuses OAuth inside the WebView, so the app (1.1 on, with the
// @capacitor/browser plugin) opens it in the system browser (a Custom Tab).
// Supabase then sends the tokens to com.shelfyai.app://login-callback (an
// intent filter in the app's AndroidManifest; the address must be in
// Supabase -> Auth -> URL Configuration -> Redirect URLs), the app gets it
// as appUrlOpen, and the session is set here in the WebView.
const NATIVE_GOOGLE_CALLBACK = 'com.shelfyai.app://login-callback';
if (window.SHELFY_NATIVE_APP && window.shelfyHasPlugin('Browser') && window.shelfyHasPlugin('App')) {
  // (straight through the bridge where the plugin's JS proxy isn't there)
  const cap = window.Capacitor;
  const Browser = cap.Plugins?.Browser || {
    open: (o) => cap.nativePromise('Browser', 'open', o),
    close: () => cap.nativePromise('Browser', 'close', {})
  };
  const App = cap.Plugins?.App || { addListener: (ev, cb) => cap.addListener('App', ev, cb) };
  /** Google sign-in for the app; `returnTo`: where to go once signed in */
  window.shelfyNativeGoogle = async function (returnTo) {
    sessionStorage.setItem('shelfy_google_return', returnTo || '/operations');
    const { data, error } = await supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: NATIVE_GOOGLE_CALLBACK, skipBrowserRedirect: true }
    });
    if (error) throw error;
    await Browser.open({ url: data.url });
  };
  App.addListener('appUrlOpen', async ({ url }) => {
    if (!url || !url.startsWith(NATIVE_GOOGLE_CALLBACK)) return;
    Browser.close().catch(() => {});
    const params = new URLSearchParams(url.split('#')[1] || url.split('?')[1] || '');
    const access_token = params.get('access_token'), refresh_token = params.get('refresh_token');
    if (!access_token || !refresh_token) {
      const why = params.get('error_description') || params.get('error') || 'no session came back';
      alert('Google sign-in failed: ' + why);
      return;
    }
    const { error } = await supabaseClient.auth.setSession({ access_token, refresh_token });
    if (error) { alert('Google sign-in failed: ' + error.message); return; }
    const to = sessionStorage.getItem('shelfy_google_return') || '/operations';
    sessionStorage.removeItem('shelfy_google_return');
    location.href = to;
  });
} else if (window.SHELFY_NATIVE_APP && /^\/login(\.html)?$/.test(location.pathname)) {
  // (no Google here: say on the login page why -- what the app hands this page)
  document.addEventListener('DOMContentLoaded', () => {
    const cap = window.Capacitor;
    const box = document.querySelector('.login-box');
    if (!box) return;
    const note = document.createElement('p');
    note.style.cssText = 'font-size:11px;color:#94a3b8;margin-top:16px;word-break:break-word';
    note.textContent = 'Google sign-in needs app 1.1 or newer. App: '
      + (cap ? 'bridge ' + (cap.getPlatform?.() || '?') + ', plugins: '
        + ((cap.PluginHeaders || []).map((h) => h.name).join(', ') || Object.keys(cap.Plugins || {}).join(', ') || 'none')
        : 'no bridge');
    box.appendChild(note);
  });
}

// When a new service worker takes control (after a deploy), offer a refresh
// so the page can run the freshly-cached code instead of the previous
// version. This used to reload immediately and unconditionally -- but the
// new worker finishes installing in the background on its own schedule,
// which could land at ANY moment (mid-form, mid-upload, mid-anything), and
// an unannounced reload silently threw away whatever the user was doing.
// Now it's the user's call, not a surprise.
if ('serviceWorker' in navigator) {
  let _bannerShown = false;
  // (the very first worker taking control is no update: on a first visit, or
  // the app's first start, there's nothing newer to refresh to)
  const _hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (_bannerShown || !_hadController) return;
    _bannerShown = true;
    showUpdateAvailableBanner();
  });

  // Every page's own `register('/sw.js')` call on window.load is what
  // actually triggers an update check -- but a mobile browser/PWA reopened
  // from the home screen or app switcher typically restores the already-
  // open page (from bfcache, or the OS just un-suspending the process)
  // instead of firing a fresh 'load' event, so that registration call never
  // re-runs. A phone left "open" like that for days would never recheck
  // for an update at all, no matter how many deploys shipped in the
  // meantime. Force a check whenever the page is actually shown again --
  // pageshow covers the bfcache-restore case specifically (persisted:true),
  // visibilitychange covers simply switching back to the tab/app.
  const _recheckForUpdate = () => {
    navigator.serviceWorker.getRegistration().then((reg) => reg && reg.update().catch(() => {}));
  };
  window.addEventListener('pageshow', _recheckForUpdate);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') _recheckForUpdate();
  });
}

function showUpdateAvailableBanner() {
  if (document.getElementById('shelfy-update-banner')) return;
  const bar = document.createElement('div');
  bar.id = 'shelfy-update-banner';
  bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;'
    + 'display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;'
    + 'padding:12px 16px;padding-bottom:calc(12px + env(safe-area-inset-bottom));'
    + 'background:#0f172a;color:#fff;font-size:13px;font-weight:600;'
    + 'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;'
    + 'box-shadow:0 -2px 10px rgba(0,0,0,.2);';
  bar.innerHTML =
    '<span>A new version of ShelfyAI is available.</span>' +
    '<button type="button" id="shelfy-update-refresh" style="background:#06b6d4;color:#fff;border:none;'
      + 'border-radius:8px;padding:8px 16px;font-size:13px;font-weight:700;cursor:pointer;font-family:inherit;">Refresh</button>' +
    '<button type="button" id="shelfy-update-dismiss" aria-label="Dismiss" style="background:none;border:none;'
      + 'color:#94a3b8;font-size:20px;line-height:1;cursor:pointer;padding:0 4px;font-family:inherit;">&times;</button>';
  document.body.appendChild(bar);
  document.getElementById('shelfy-update-refresh').addEventListener('click', () => window.location.reload());
  document.getElementById('shelfy-update-dismiss').addEventListener('click', () => bar.remove());
  // Dismissing doesn't lose the update -- the new worker already controls
  // this page's future requests regardless; it just applies on whatever
  // reload/navigation happens next instead of this exact moment.
}

// List of protected pages (without .html extension to match clean URLs)
const protectedPages = [
  'ingredients',
  'ingredient-detail',
  'recipes',
  'recipe-detail',
  'sales',
  'expenses',
  'expense-detail',
  'operations',
  'orders',
  'order-detail',
  'analytics',
  'settings',
  'change-log'
];

// Get current page (handle both clean URLs and .html URLs)
let currentPage = window.location.pathname.split('/').pop() || window.location.href.split('/').pop().split('?')[0];
// Remove .html extension if present
currentPage = currentPage.replace('.html', '');

// Every page's own "instant load from local cache before the real fetch"
// optimization (orders.html/sales.html/ingredients.html/recipes.html/
// expenses.html/operations.html) stores its data under a flat, unscoped
// localStorage key -- not scoped to a user or store id. Neither logout()
// nor switch-account-modal.js's account-switch flows ever cleared these,
// so the NEXT account to sign in on the same browser would briefly render
// the PREVIOUS account's real cached data (orders, ingredients, etc.) on
// page load, before the fresh, correctly-scoped Supabase fetch overwrote
// it moments later. Shared here so logout() and every switch-account path
// clear the same list instead of each maintaining its own copy.
function clearShelfyDataCaches() {
  ['shelfy_cache_orders', 'shelfy_cache_sales', 'shelfy_cache_ingredients',
   'shelfy_cache_recipes', 'shelfy_cache_recipes_ingredients', 'shelfy_cache_expenses',
   'shelfy_cache_ops_inventory', 'shelfy_cache_ops_inbound'
  ].forEach(k => localStorage.removeItem(k));
}

// Logout function
async function logout() {
  try {
    // Clear all cached user data
    localStorage.removeItem('shelfy_user_email');
    localStorage.removeItem('shelfy_user_avatar');
    localStorage.removeItem('shelfy_user_tier');
    localStorage.removeItem('shelfy_store_id');
    localStorage.removeItem('shelfy_store_name');
    clearShelfyDataCaches();
    window.currentStoreId   = null;
    window.currentStoreName = null;
    
    // Sign out from Supabase (this clears the session from localStorage)
    await supabaseClient.auth.signOut();
    
    // Broadcast logout event to other tabs/windows
    const channel = new BroadcastChannel('shelfy_auth');
    channel.postMessage({ type: 'logout' });
    channel.close();
    
    // Clear service worker cache to prevent serving cached protected pages
    if ('caches' in window) {
      const cacheNames = await caches.keys();
      await Promise.all(cacheNames.map(name => caches.delete(name)));
    }
    
    // Force reload to clear any in-memory state
    window.location.replace('/');
  } catch (error) {
    console.error('Logout error:', error);
    // Even if there's an error, still redirect
    window.location.replace('/');
  }
}

// Get current user
async function getCurrentUser() {
  const { data: { user } } = await supabaseClient.auth.getUser();
  return user;
}

// Ensure a row exists in the public.profiles table for this user.
// The ingredients (and other) tables have a FK on profile_id → profiles.id,
// so this must exist before any insert.
async function ensureProfileExists(user) {
  if (!user) return;
  if (!navigator.onLine) return; // requires network; profile already exists offline
  try {
    const { error } = await supabaseClient
      .from('profiles')
      .upsert(
        { id: user.id, name: user.email.split('@')[0], role: 'user' },
        { onConflict: 'id', ignoreDuplicates: true }
      );
    if (error) console.error('ensureProfileExists error:', error);
  } catch (err) {
    console.error('ensureProfileExists exception:', err);
  }
}

// Best-effort device/browser/OS detection for the in-app analytics dashboard
// (mobile vs desktop breakdown). Heuristic UA sniffing — good enough for a
// usage breakdown, not meant to be authoritative.
function detectDeviceType() {
  const ua = navigator.userAgent;
  if (/iPad|Tablet|(?=.*Android)(?!.*Mobile)/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(ua)) return 'mobile';
  return 'desktop';
}

function detectBrowser(ua) {
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Chrome\//.test(ua) && !/Chromium/.test(ua)) return 'Chrome';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Safari\//.test(ua) && !/Chrome/.test(ua)) return 'Safari';
  return 'Other';
}

function detectOS(ua) {
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Other';
}

// Logs one row per user per calendar day with their device type, for the
// admin analytics dashboard. Fire-and-forget — never blocks page render or
// the auth flow. Deduped via localStorage so we don't upsert on every page load.
function logDeviceSession(user) {
  if (!user || !navigator.onLine) return;
  const today = new Date().toISOString().slice(0, 10);
  const cacheKey = `shelfy_device_logged_${user.id}`;
  if (localStorage.getItem(cacheKey) === today) return;

  const ua = navigator.userAgent;
  supabaseClient
    .from('device_sessions')
    .upsert(
      {
        user_id: user.id,
        session_date: today,
        device_type: detectDeviceType(),
        browser: detectBrowser(ua),
        os: detectOS(ua)
      },
      { onConflict: 'user_id,session_date' }
    )
    .then(({ error }) => {
      if (error) { console.error('logDeviceSession error:', error); return; }
      try { localStorage.setItem(cacheKey, today); } catch (e) {}
    });
}

// Fire-and-forget, once per account per device -- the server
// (api/account-email.js's 'onboarding' action) is the real dedupe via
// user_settings.onboarding_email_sent_at; this localStorage flag just
// skips the network round-trip on every subsequent page load once we
// already know it's resolved (sent, already-sent, or unsubscribed), same
// pattern as logDeviceSession() above.
function sendOnboardingEmailIfNeeded(user, session) {
  if (!user || !navigator.onLine) return;
  const cacheKey = `shelfy_onboarding_email_checked_${user.id}`;
  if (localStorage.getItem(cacheKey)) return;
  const token = session?.access_token;
  if (!token) return;

  fetch('/api/account-email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'onboarding' })
  })
    .then((res) => res.json().catch(() => ({})).then((body) => ({ ok: res.ok, body })))
    .then(({ ok, body }) => {
      if (!ok) { console.error('sendOnboardingEmailIfNeeded error:', body?.error); return; }
      try { localStorage.setItem(cacheKey, '1'); } catch (e) {}
    })
    .catch((err) => console.error('sendOnboardingEmailIfNeeded exception:', err));
}

// Track which user we last validated stores for so we don't re-fetch on every call
let _storeValidatedForUser = null;

// Ensures the user has at least one store; sets window.currentStoreId / window.currentStoreName
async function ensureStoreExists(user) {
  if (!user) return;
  // Skip only if we already validated for THIS specific user
  if (_storeValidatedForUser === user.id && window.currentStoreId) return;
  // Offline: can't query/create stores. Use whatever localStorage has and bail
  // so callers don't hang awaiting a network round-trip.
  if (!navigator.onLine) {
    window.currentStoreId   = window.currentStoreId   || localStorage.getItem('shelfy_store_id')   || null;
    window.currentStoreName = window.currentStoreName || localStorage.getItem('shelfy_store_name') || null;
    return;
  }
  try {
    const { data: stores } = await supabaseClient
      .from('stores')
      .select('id, name')
      .eq('owner_id', user.id)
      .order('created_at', { ascending: true });

    let list = stores || [];

    // Auto-create default store on first login
    if (list.length === 0) {
      const defaultName = (user.email.split('@')[0] || 'My') + "'s Store";
      const { data: created } = await supabaseClient
        .from('stores')
        .insert({ owner_id: user.id, name: defaultName })
        .select('id, name')
        .single();
      if (created) list = [created];
    }

    // Validate saved store — if it belongs to a different account, clear it
    const savedId = localStorage.getItem('shelfy_store_id');
    const valid = savedId ? list.find(s => s.id === savedId) : null;
    if (savedId && !valid) {
      // Stale store from a different account — discard it
      localStorage.removeItem('shelfy_store_id');
      localStorage.removeItem('shelfy_store_name');
      window.currentStoreId   = null;
      window.currentStoreName = null;
    }
    const active = valid || list[0];

    if (active) {
      localStorage.setItem('shelfy_store_id', active.id);
      localStorage.setItem('shelfy_store_name', active.name);
      window.currentStoreId   = active.id;
      window.currentStoreName = active.name;
    }
    _storeValidatedForUser = user.id;
  } catch (err) {
    console.error('ensureStoreExists error:', err);
    // Fallback: use whatever is in localStorage
    window.currentStoreId   = localStorage.getItem('shelfy_store_id') || null;
    window.currentStoreName = localStorage.getItem('shelfy_store_name') || null;
  }
}

// Convenience getter — safe to call before ensureStoreExists resolves
function getStoreId() {
  return window.currentStoreId || localStorage.getItem('shelfy_store_id');
}

// Every "Update Plan"/"Upgrade" link in the app used to go straight to
// /plan (the compact in-app subscription manager) regardless of screen
// size. On desktop that skipped the full public pricing page entirely --
// send desktop to /pricing instead, where there's room for the full
// comparison; mobile keeps the app-native /plan screen.
function planOrPricingPath() {
  return window.innerWidth <= 768 ? '/plan' : '/pricing';
}
function goToPlanPage() {
  // No plan/pricing pages in the native app -- see SHELFY_NATIVE_APP above.
  if (window.SHELFY_NATIVE_APP) return;
  window.location.href = planOrPricingPath();
}

// Check if user is authenticated
async function isAuthenticated() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  return !!session;
}

function _setDefaultAvatar(avatarEl) {
  avatarEl.textContent = '';
  avatarEl.style.backgroundImage = 'url(/default_avatar.png)';
  avatarEl.style.backgroundSize = 'cover';
  avatarEl.style.backgroundPosition = 'center';
  avatarEl.style.backgroundColor = '';
}

// Safely apply an avatar URL. Falls back to the default cat avatar if no URL or load fails.
function applyAvatarUrl(avatarEl, url, fallbackLetter) {
  if (!avatarEl) return;
  if (!url || url === 'null') {
    _setDefaultAvatar(avatarEl);
    return;
  }
  // Keep whatever is showing while the real image loads
  const img = new Image();
  img.onload = () => {
    avatarEl.style.backgroundImage = `url(${url})`;
    avatarEl.style.backgroundSize = 'cover';
    avatarEl.style.backgroundPosition = 'center';
    avatarEl.style.backgroundColor = '#ffffff';
    avatarEl.textContent = '';
  };
  img.onerror = () => {
    _setDefaultAvatar(avatarEl);
    try { localStorage.setItem('shelfy_user_avatar', 'null'); } catch (e) {}
  };
  img.src = url;
}

// On every page load, re-validate the inline-cache avatar so a stale/broken URL
// never leaves an empty circle (inline scripts run before this DOMContentLoaded).
document.addEventListener('DOMContentLoaded', () => {
  const avatarEl = document.getElementById('userAvatar');
  const emailEl  = document.getElementById('userMenuEmail');
  const roleEl   = document.querySelector('.user-menu-role');
  const cachedEmail  = localStorage.getItem('shelfy_user_email');
  const cachedAvatar = localStorage.getItem('shelfy_user_avatar');
  const cachedTier   = localStorage.getItem('shelfy_user_tier');
  if (cachedEmail && emailEl) emailEl.textContent = cachedEmail;
  if (cachedTier && roleEl) roleEl.textContent = cachedTier;
  if (avatarEl) {
    // Clear any placeholder text immediately so "user" never flashes on mobile.
    // Apply cat avatar synchronously (CSS background-image, no network round-trip),
    // then swap to the real avatar once the image finishes loading.
    _setDefaultAvatar(avatarEl);
    if (cachedAvatar && cachedAvatar !== 'null' && cachedEmail) {
      applyAvatarUrl(avatarEl, cachedAvatar, cachedEmail.charAt(0).toUpperCase());
    }
  }
});

// User menu functions
function toggleUserMenu() {
  const button = document.getElementById('userMenuButton');
  const dropdown = document.getElementById('userMenuDropdown');
  
  if (button && dropdown) {
    button.classList.toggle('active');
    dropdown.classList.toggle('active');
  }
}

// Close user menu when clicking outside
document.addEventListener('click', (e) => {
  const userMenu = document.querySelector('.user-menu');
  const dropdown = document.getElementById('userMenuDropdown');
  
  if (userMenu && dropdown && !userMenu.contains(e.target)) {
    document.getElementById('userMenuButton')?.classList.remove('active');
    dropdown.classList.remove('active');
  }
});

// Initialize user menu with user email and avatar
async function initUserMenu() {
  try {
    const userEmailElement = document.getElementById('userMenuEmail');
    const userAvatar = document.getElementById('userAvatar');

    // getSession() reads from localStorage — no network needed, works immediately
    // after OAuth redirect. getUser() requires a network round-trip and can fail
    // or time out on the first page load after sign-in.
    const { data: { session } } = await supabaseClient.auth.getSession();
    const user = session?.user;

    if (!user?.email) {
      if (userEmailElement) userEmailElement.textContent = 'Not logged in';
      return;
    }

    // Cache email unconditionally — DOM may not be ready yet if auth.js ran in <head>
    localStorage.setItem('shelfy_user_email', user.email);
    logDeviceSession(user);
    sendOnboardingEmailIfNeeded(user, session);
    if (userEmailElement) {
      userEmailElement.textContent = user.email;
    }
    // Only reset to the initial letter if there's no cached avatar already showing —
    // avoids the flash where the image disappears while the DB fetch runs.
    const _cachedAvatar = localStorage.getItem('shelfy_user_avatar');
    if (userAvatar && (!_cachedAvatar || _cachedAvatar === 'null')) {
      _setDefaultAvatar(userAvatar);
    }

    // Race all DB calls against a 4-second timeout so initUserMenu never hangs.
    // navigator.onLine is unreliable (true on WiFi-with-no-internet), so a timeout
    // is the only robust guard. Cached email/avatar/tier are already in the DOM
    // via the DOMContentLoaded handler above.
    await Promise.race([
      (async () => {
        await ensureProfileExists(user);
        await ensureStoreExists(user);
      })(),
      new Promise(resolve => setTimeout(resolve, 4000))
    ]);
    // If ensureStoreExists didn't complete in time, fall back to localStorage
    if (!window.currentStoreId) {
      window.currentStoreId   = localStorage.getItem('shelfy_store_id')   || null;
      window.currentStoreName = localStorage.getItem('shelfy_store_name') || null;
    }

    // Load avatar and tier (also guarded by timeout)
    const _settingsRace = await Promise.race([
      supabaseClient
        .from('user_settings')
        .select('avatar_url, tier')
        .eq('user_id', user.id)
        .single(),
      new Promise(resolve => setTimeout(() => resolve({ data: null, error: null }), 4000))
    ]);
    const settings = _settingsRace?.data ?? null;

    const tierLabels = { free: 'Free Plan', starter: 'Starter Plan', pro: 'Pro Plan' };
    const tierLabel = tierLabels[settings?.tier] || 'Free Plan';
    const roleEl = document.querySelector('.user-menu-role');
    if (roleEl) roleEl.textContent = tierLabel;
    localStorage.setItem('shelfy_user_tier', tierLabel);

    const avatarUrl = settings?.avatar_url || null;
    try { localStorage.setItem('shelfy_user_avatar', avatarUrl || 'null'); } catch (e) {}
    applyAvatarUrl(userAvatar, avatarUrl, user.email.charAt(0).toUpperCase());

    // Show active store name in menu header and nav
    if (window.currentStoreName) {
      // User menu: insert store name below the role line
      const menuHeader = document.querySelector('.user-menu-header');
      if (menuHeader && !document.getElementById('userMenuStore')) {
        const div = document.createElement('div');
        div.id = 'userMenuStore';
        div.style.cssText = 'font-size:11px;color:var(--text-muted);margin-top:2px;';
        div.textContent = window.currentStoreName;
        menuHeader.appendChild(div);
      }
    }

    // Relabel "Switch Account" → "Switch Store" and inject "Switch Accounts" below it
    document.querySelectorAll('.user-menu-item').forEach(item => {
      if (item.getAttribute('onclick')?.includes('switchAccount')) {
        const span = item.querySelector('span');
        if (span && (span.textContent.trim() === 'Switch Account' || span.textContent.trim() === 'Switch Store')) {
          span.textContent = 'Switch Store';
          // Replace the Switch Store SVG with a building/store icon
          const existingSvg = item.querySelector('svg');
          if (existingSvg) {
            existingSvg.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline stroke-linecap="round" stroke-linejoin="round" stroke-width="2" points="9 22 9 12 15 12 15 22"/>';
            existingSvg.setAttribute('viewBox', '0 0 24 24');
          }
          // Insert "Switch Accounts" sibling with the original arrows icon
          if (!item.nextElementSibling || !item.nextElementSibling.dataset.switchAccounts) {
            const sibling = document.createElement('div');
            sibling.className = 'user-menu-item';
            sibling.dataset.switchAccounts = '1';
            sibling.setAttribute('onclick', "toggleUserMenu();const m=document.getElementById('switchAccountModal');if(m)m.classList.add('active');");
            sibling.innerHTML = `<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4"></path></svg><span>Switch Accounts</span>`;
            item.parentNode.insertBefore(sibling, item.nextSibling);
          }
        }
      }
    });

    // Inject "Report a bug", right before Logout -- injected here (once,
    // globally) rather than duplicated into every page's own menu markup,
    // the same way Switch Store/Switch Accounts above already are.
    if (!document.getElementById('reportBugMenuItem')) {
      const logoutItem = document.querySelector('.user-menu-item.logout');
      if (logoutItem) {
        const bugItem = document.createElement('div');
        bugItem.className = 'user-menu-item';
        bugItem.id = 'reportBugMenuItem';
        bugItem.setAttribute('onclick', 'openReportBugModal()');
        bugItem.innerHTML = `<svg fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m8 2 1.88 1.88"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.12 3.88 16 2"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 20v-9"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 13H2"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M22 13h-4"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/></svg><span>Report a bug</span>`;
        logoutItem.parentNode.insertBefore(bugItem, logoutItem);
      }
    }
  } catch (error) {
    console.error('Error initializing user menu:', error);
  }
}

// ---------- Report a bug (modal injected globally, see initUserMenu()) ----------
// Self-contained (doesn't call showNotification -- that function only
// exists on 4 of this app's pages, so the fallback here used to be a bare
// browser alert() on everywhere else). Success swaps this same mobile
// sheet's content to a thank-you state instead, so it never leaves the
// app's own UI.
let _reportBugAutoCloseTimer = null;
function _ensureReportBugModal() {
  if (document.getElementById('reportBugModal')) return;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay modal-sheet';
  overlay.id = 'reportBugModal';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeReportBugModal(); });
  overlay.innerHTML = `
    <div class="modal-content" style="max-width:440px;">
      <div id="reportBugForm">
        <h3 style="margin-top:0;margin-bottom:8px;">Report a bug</h3>
        <p style="color:var(--text-muted);font-size:13px;margin:0 0 16px;line-height:1.4;">Tell us what happened. We'll follow up at your account email if we need more details.</p>
        <textarea id="reportBugText" rows="6" placeholder="What went wrong?"
          style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--bg-app,var(--bg-inner));color:var(--text-main);font-family:inherit;font-size:14px;resize:vertical;"></textarea>
        <div id="reportBugError" style="color:var(--danger,#dc2626);font-size:12.5px;margin-top:8px;display:none;"></div>
        <div style="display:flex;gap:12px;margin-top:20px;">
          <button type="button" class="btn" id="reportBugCancelBtn" style="flex:1;">Cancel</button>
          <button type="button" class="btn btn-primary" id="reportBugSendBtn" style="flex:1;">Send</button>
        </div>
      </div>
      <div id="reportBugThanks" hidden style="text-align:center;padding:8px 0 4px;">
        <svg viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="40" height="40" style="margin:0 auto;">
          <circle cx="12" cy="12" r="10"></circle><path d="m9 12 2 2 4-4"></path>
        </svg>
        <h3 style="margin:14px 0 4px;">Thanks for the feedback!</h3>
        <p style="color:var(--text-muted);font-size:13px;margin:0 0 20px;line-height:1.4;">We've received your report and will follow up if we need more details.</p>
        <button type="button" class="btn btn-primary" id="reportBugDoneBtn" style="width:100%;">Done</button>
      </div>
    </div>`;
  overlay.querySelector('#reportBugCancelBtn').addEventListener('click', closeReportBugModal);
  overlay.querySelector('#reportBugSendBtn').addEventListener('click', submitReportBug);
  overlay.querySelector('#reportBugDoneBtn').addEventListener('click', closeReportBugModal);
  document.body.appendChild(overlay);
}
function openReportBugModal() {
  toggleUserMenu();
  _ensureReportBugModal();
  clearTimeout(_reportBugAutoCloseTimer);
  document.getElementById('reportBugText').value = '';
  document.getElementById('reportBugError').style.display = 'none';
  document.getElementById('reportBugForm').hidden = false;
  document.getElementById('reportBugThanks').hidden = true;
  document.getElementById('reportBugModal').classList.add('active');
}
function closeReportBugModal() {
  clearTimeout(_reportBugAutoCloseTimer);
  document.getElementById('reportBugModal')?.classList.remove('active');
}
async function submitReportBug() {
  const textEl = document.getElementById('reportBugText');
  const errEl = document.getElementById('reportBugError');
  const text = textEl.value.trim();
  if (!text) {
    errEl.textContent = 'Please describe the issue.';
    errEl.style.display = 'block';
    return;
  }
  const btn = document.getElementById('reportBugSendBtn');
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Sending...';
  errEl.style.display = 'none';
  try {
    const { data: { session } } = await supabaseClient.auth.getSession();
    const token = session?.access_token;
    if (!token) throw new Error('Not signed in');
    const res = await fetch('/api/account-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ action: 'report-bug', text, pageUrl: window.location.href })
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(result.error || 'Failed to send report');
    document.getElementById('reportBugForm').hidden = true;
    document.getElementById('reportBugThanks').hidden = false;
    _reportBugAutoCloseTimer = setTimeout(closeReportBugModal, 3000);
  } catch (e) {
    errEl.textContent = e.message || 'Failed to send. Please try again.';
    errEl.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

// Settings function (placeholder)
function openSettings() {
  window.location.href = '/settings';
}

// Switch account / store — opens store switcher if available, falls back to account modal
async function switchAccount() {
  toggleUserMenu();
  if (typeof openStoreModal === 'function') {
    openStoreModal();
  } else {
    const modal = document.getElementById('switchAccountModal');
    if (modal) modal.classList.add('active');
  }
}

// Handle OAuth / magic-link callback: Supabase puts #access_token=... in the hash.
// Detect this on any page and exchange it for a session, then redirect to the app.
(function handleAuthCallback() {
  if (!window.location.hash.includes('access_token=')) return;

  // Let Supabase JS client parse the hash and establish the session
  supabaseClient.auth.getSession().then(async ({ data: { session } }) => {
    if (session) {
      // Ensure profile row exists for the newly authenticated user
      await ensureProfileExists(session.user);
      // Redirect to the app (preserve any ?return= param if present)
      const returnUrl = new URLSearchParams(window.location.search).get('return') || '/operations';
      window.location.replace(returnUrl);
    }
  });
})();

// Listen for logout events from other tabs/windows
const authChannel = new BroadcastChannel('shelfy_auth');
authChannel.onmessage = (event) => {
  if (event.data.type === 'logout') {
    // Another tab logged out, clean up and redirect
    localStorage.removeItem('shelfy_user_email');
    localStorage.removeItem('shelfy_user_avatar');
    localStorage.removeItem('shelfy_user_tier');
    window.location.replace('/');
  }
};

// Listen for Supabase auth state changes (handles cross-tab logout and token refresh)
supabaseClient.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT') {
    // User signed out, redirect to home if on protected page
    if (protectedPages.includes(currentPage)) {
      localStorage.removeItem('shelfy_user_email');
      localStorage.removeItem('shelfy_user_avatar');
      localStorage.removeItem('shelfy_user_tier');
      window.location.replace('/');
    }
  }
});

// Resolves once the DOM is fully parsed — safe to call before or after DOMContentLoaded.
const domReady = new Promise(resolve =>
  document.readyState !== 'loading'
    ? resolve()
    : document.addEventListener('DOMContentLoaded', resolve, { once: true })
);

// If on a protected page, hide content until auth is verified
if (protectedPages.includes(currentPage)) {
  // Safety fallback: always show page after 3 seconds to prevent permanent blank screen
  setTimeout(() => {
    if (document.documentElement.style.visibility === 'hidden') {
      console.warn('Forcing page visibility after timeout');
      document.documentElement.style.visibility = 'visible';
    }
  }, 3000);
  // Check if this is an OAuth callback (hash contains access_token)
  const isOAuthCallback = window.location.hash.includes('access_token=');

  if (isOAuthCallback) {
    // OAuth callback - wait for session to be established from hash parameters
    // Give Supabase time to process the hash and establish the session
    setTimeout(async () => {
      const { data: { session } } = await supabaseClient.auth.getSession();
      if (session && session.user) {
        await ensureProfileExists(session.user);
        await domReady;
        await initUserMenu();
        document.documentElement.style.visibility = 'visible';
        // Clear the hash from URL for cleaner appearance
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } else {
        // Session establishment failed
        console.error('OAuth callback failed to establish session');
        window.location.replace(`/login?return=${currentPage}`);
      }
    }, 1500); // Wait 1.5 seconds for session to be processed from hash
  } else {
    // Not an OAuth callback - do normal auth check
    // Simply check if a valid session exists via Supabase
    supabaseClient.auth.getSession().then(async ({ data: { session }, error }) => {
      if (error) {
        console.error('Error getting session:', error);
        window.location.replace(`/login?return=${currentPage}`);
        return;
      }
      
      if (!session) {
        // Not authenticated, redirect to login (use replace to prevent back button)
        window.location.replace(`/login?return=${currentPage}`);
      } else {
        // Wait for DOM to be fully parsed so every component (bottom-nav,
        // user-menu elements) exists before we populate them and reveal the page.
        await domReady;
        // Authenticated, initialize user menu first
        await initUserMenu();
        // Then show content
        document.documentElement.style.visibility = 'visible';
        
      }
    }).catch((error) => {
      console.error('Auth check failed:', error);
      // Error checking auth, redirect to login (use replace to prevent back button)
      window.location.replace(`/login?return=${currentPage}`);
    });
  }
} else {
  // Not a protected page, show it
  document.documentElement.style.visibility = 'visible';
}

// Fix footer layout on mobile - override inline styles
function fixFooterOnMobile() {
  if (window.innerWidth <= 768) {
    const footerGrid = document.querySelector('.footer-grid');
    if (footerGrid) {
      footerGrid.style.gridTemplateColumns = 'repeat(3, 1fr)';
      footerGrid.style.gap = '10px';
    }
  }
}
// Run on load and resize
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', fixFooterOnMobile);
} else {
  fixFooterOnMobile();
}
window.addEventListener('resize', fixFooterOnMobile);
