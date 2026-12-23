// Spotify login (PKCE, no secret, no server) and the few player calls we need.
const KEY = 'tabletop-dj-spotify';
const SCOPES = 'user-read-playback-state user-modify-playback-state';
export const REDIRECT = typeof location === 'undefined' ? '' : location.origin + location.pathname.replace(/index\.html$/, '');

let auth = read();
let refreshing = null;
function read() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }
function write(a) { auth = a; localStorage.setItem(KEY, JSON.stringify(a)); }

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

export const connected = () => !!auth.refresh;
export function disconnect() { auth = {}; localStorage.removeItem(KEY); }

export async function login(clientId) {
  const verifier = random(64), state = random(16);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  write({ clientId, verifier, state });
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    client_id: clientId, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPES, state,
    code_challenge_method: 'S256', code_challenge: b64url(new Uint8Array(hash)),
  });
}

// Call on page load: finishes the login if Spotify just sent us back.
export async function finishLogin() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return;
  history.replaceState(null, '', REDIRECT);
  if (q.has('error')) throw new Error('Spotify login was cancelled (' + q.get('error') + ').');
  if (!auth.state || q.get('state') !== auth.state) throw new Error('Spotify login did not match. Please try again.');
  await token({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT, code_verifier: auth.verifier });
}

async function token(params) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', body: new URLSearchParams({ client_id: auth.clientId, ...params }),
  });
  const b = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (b.error === 'invalid_grant') disconnect();
    throw new Error('Spotify login failed: ' + (b.error_description || res.status) + '. Connect again in Settings.');
  }
  write({ clientId: auth.clientId, access: b.access_token, refresh: b.refresh_token || auth.refresh, expires: Date.now() + b.expires_in * 1000 });
}

async function api(method, path, body, retried = false) {
  if (!auth.refresh) throw new Error('Connect Spotify in Settings first.');
  if (Date.now() > auth.expires - 60000) {
    refreshing ||= token({ grant_type: 'refresh_token', refresh_token: auth.refresh }).finally(() => { refreshing = null; });
    await refreshing;
  }
  const res = await fetch('https://api.spotify.com/v1' + path, {
    method,
    headers: { authorization: 'Bearer ' + auth.access, ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  if (res.status === 401 && !retried) { auth.expires = 0; return api(method, path, body, true); }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* some player calls return non-JSON */ }
  if (!res.ok) {
    if (res.status === 404 && path.startsWith('/me/player')) throw new Error('No Spotify player found. Open Spotify on the speaker or device you want, play anything for a second, then pick it here.');
    if (res.status === 429) throw new Error('Spotify asked us to slow down. Try again shortly.');
    throw new Error('Spotify: ' + (data?.error?.message || res.status));
  }
  return data;
}

const dev = (id, sep = '?') => (id ? `${sep}device_id=${encodeURIComponent(id)}` : '');
export const devices = async () => (await api('GET', '/me/player/devices')).devices.filter((d) => d.id && !d.is_restricted);
export const player = () => api('GET', '/me/player');
export const skip = (id) => api('POST', '/me/player/next' + dev(id));

export async function playSongs(uris, id, position = 0) {
  // Shuffle and repeat off first, so the best pick plays first. Some devices refuse these.
  await api('PUT', '/me/player/shuffle?state=false' + dev(id, '&')).catch(() => {});
  await api('PUT', '/me/player/repeat?state=off' + dev(id, '&')).catch(() => {});
  await api('PUT', '/me/player/play' + dev(id), { uris, offset: { position } });
}

export async function searchTracks(q) {
  const r = await api('GET', '/search?' + new URLSearchParams({ q, type: 'track', limit: 5 }));
  return r.tracks.items.filter(Boolean);
}
