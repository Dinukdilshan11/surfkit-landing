/**
 * Surfkit Auth Session Manager  v1.1
 * ===================================
 * Shared session-detection and referral tracking utility for Landing Pages.
 * Checks: Supabase JWT localStorage → Extension sync flag → postMessage events.
 * Captures: ?ref= / ?r= URL parameter into localStorage for permanent attribution.
 * No external CDN dependency – runs synchronously where possible.
 *
 * Usage: included via  <script src="auth-session.js"></script>
 * Exposes: window.SurfkitAuth  (see bottom of file)
 */
(function (global) {
  'use strict';

  /* ── 0. Automatic Referral Tracking: Capture ?ref= from URL ───── */
  try {
    var searchParams = new URLSearchParams(window.location.search);
    var refParam = searchParams.get('ref') || searchParams.get('r');
    if (refParam && typeof refParam === 'string') {
      var cleanRef = refParam.trim();
      if (cleanRef.length > 0 && cleanRef.length <= 64) {
        localStorage.setItem('surfkit_ref_code', cleanRef);
        localStorage.setItem('surfkit_incoming_ref', cleanRef);
        console.log('[Surfkit Auth] Captured referral code from URL:', cleanRef);
      }
    }
  } catch (e) {}

  /* ── Constants ───────────────────────────────────────────────── */
  var SUPA_REF  = 'kpvrewhmnrifsnkgswdt';
  var SUPA_URL  = 'https://' + SUPA_REF + '.supabase.co';
  var SUPA_KEY  = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtwdnJld2htbnJpZnNua2dzd2R0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI4Mjc4OTQsImV4cCI6MjEwODQwMzg5NH0.HQLPHVNkZ83wQC8dqHINlZ4F7qKR7lML3XQv7tAxX9w';
  var LS_JWT    = 'sb-' + SUPA_REF + '-auth-token';  // Supabase v2 JWT key
  var LS_CANON  = 'surfkit_session';                  // Canonical extension/dashboard session
  var LS_EXT    = 'surfkit_ext_auth_user';            // Extension writes this on sign-in
  var LS_DASH   = 'surfkit_dashboard_state_v1';       // Dashboard state cache (secondary)

  /* ── Helpers ──────────────────────────────────────────────────── */
  function isValidEmail(e) {
    if (!e || typeof e !== 'string') return false;
    var c = e.trim().toLowerCase();
    if (c === 'guest@surfkit.cloud' || c === 'guest' || c === 'null') return false;
    return /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(c);
  }

  /* ── 1. Fast synchronous: Supabase JWT in localStorage ───────── */
  function checkSupabaseLS() {
    try {
      var raw = localStorage.getItem(LS_CANON) || localStorage.getItem(LS_JWT);
      if (!raw) return null;
      var p = JSON.parse(raw);
      /* Supabase v2 stores flat or nested under currentSession */
      var user    = p.user || (p.currentSession && p.currentSession.user);
      var token   = p.access_token || (p.currentSession && p.currentSession.access_token);
      var expAt   = p.expires_at   || (p.currentSession && p.currentSession.expires_at);
      if (!token || !user || !isValidEmail(user.email)) return null;
      if (expAt && Math.floor(Date.now() / 1000) >= Number(expAt)) return null;
      return {
        id:    user.id || '',
        email: user.email.trim().toLowerCase(),
        name:  (user.user_metadata && user.user_metadata.display_name)
                 || user.email.split('@')[0]
      };
    } catch (e) { return null; }
  }

  /* ── 2. Fast synchronous: Extension localStorage flag ────────── */
  function checkExtLS() {
    try {
      /* Primary: extension explicitly writes this key on user sign-in */
      var raw = localStorage.getItem(LS_EXT);
      if (raw) {
        var d = JSON.parse(raw);
        if (d && isValidEmail(d.email) && d.timestamp) {
          if ((Date.now() - d.timestamp) < 3600000) {        // 1-hour TTL
            return { email: d.email.trim().toLowerCase(), name: d.name || d.email.split('@')[0] };
          }
        }
      }
      /* Secondary: dashboard state cache */
      var stRaw = localStorage.getItem(LS_DASH);
      if (stRaw) {
        var st = JSON.parse(stRaw);
        if (st && st.user && isValidEmail(st.user.email) && st.user.name !== 'Guest User') {
          return { email: st.user.email.trim().toLowerCase(), name: st.user.name };
        }
      }
    } catch (e) {}
    return null;
  }

  /* ── 3. Async: Supabase network check (uses CDN client if loaded) */
  async function checkSupabaseNetwork() {
    try {
      if (global.supabase && typeof global.supabase.createClient === 'function') {
        var client = global.supabase.createClient(SUPA_URL, SUPA_KEY);
        // Restore from canonical localStorage session before calling getSession()
        try {
          var rawToken = localStorage.getItem(LS_CANON) || localStorage.getItem(LS_JWT);
          if (rawToken) {
            var p = JSON.parse(rawToken);
            var candidate = (p && p.currentSession) ? p.currentSession : p;
            if (candidate && candidate.access_token && candidate.refresh_token) {
              await client.auth.setSession({ access_token: candidate.access_token, refresh_token: candidate.refresh_token });
            }
          }
        } catch (e) {}
        var res = await client.auth.getSession();
        if (res.data && res.data.session && res.data.session.user) {
          var u = res.data.session.user;
          // Persist rotated tokens back to surfkit_session so they stay fresh
          try {
            var rotated = {
              access_token: res.data.session.access_token,
              refresh_token: res.data.session.refresh_token,
              expires_at: res.data.session.expires_at,
              user: u
            };
            localStorage.setItem(LS_CANON, JSON.stringify(rotated));
          } catch (e) {}
          return {
            id:    u.id || '',
            email: u.email.trim().toLowerCase(),
            name:  (u.user_metadata && u.user_metadata.display_name) || u.email.split('@')[0]
          };
        }
      }
    } catch (e) {}
    return null;
  }

  /* ── Public: full async check ─────────────────────────────────── */
  async function getActiveSession() {
    var local = checkSupabaseLS();
    if (local) return local;
    var ext = checkExtLS();
    if (ext) return ext;
    return await checkSupabaseNetwork();
  }

  /* ── Public: write extension session flag ────────────────────── */
  function setExtensionSession(email, name) {
    if (!isValidEmail(email)) return;
    try {
      localStorage.setItem(LS_EXT, JSON.stringify({
        email: email.trim().toLowerCase(),
        name:  name || email.split('@')[0],
        timestamp: Date.now()
      }));
    } catch (e) {}
  }

  /* ── Public: clear extension session flag ───────────────────── */
  function clearExtensionSession() {
    try { localStorage.removeItem(LS_EXT); } catch (e) {}
  }

  /* ── Public: Referral helpers ───────────────────────────────── */
  function getPendingReferralCode() {
    try {
      return localStorage.getItem('surfkit_ref_code') || localStorage.getItem('surfkit_incoming_ref') || null;
    } catch (e) {
      return null;
    }
  }

  function clearPendingReferralCode() {
    try {
      localStorage.removeItem('surfkit_ref_code');
      localStorage.removeItem('surfkit_incoming_ref');
    } catch (e) {}
  }

  /* ── Expose ───────────────────────────────────────────────────── */
  global.SurfkitAuth = {
    getActiveSession:        getActiveSession,
    checkSupabaseLS:         checkSupabaseLS,
    checkExtLS:              checkExtLS,
    setExtensionSession:     setExtensionSession,
    clearExtensionSession:   clearExtensionSession,
    getPendingReferralCode:  getPendingReferralCode,
    clearPendingReferralCode:clearPendingReferralCode,
    SUPA_URL: SUPA_URL,
    SUPA_KEY: SUPA_KEY
  };

})(window);
