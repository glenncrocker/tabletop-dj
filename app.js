import { Transcript, ask, topicRequest, songsRequest, matches, realQuote, blocked } from './brain.js';
import { SongCache } from './cache.js';
import * as sp from './spotify.js';
import { Listener as BrowserListener, supported } from './listen.js';
import { Listener as PhoneListener } from './listen-on-phone.js';

const $ = (id) => document.getElementById(id);
const STORE = 'tabletop-dj';
const READ_EVERY = 30000; // how often the conversation is judged
const TAIL = 12; // spare songs sent along, in case this page is asleep when the picks run out
const SETTLE = 90000; // leave a newly chosen topic alone this long
const MIN_WORDS = 8; // ...but only if this many new words were heard

let cfg = { clientId: '', claudeKey: '', device: '', when: 'end', ears: 'auto', theme: '', never: [], taste: '', clean: false };
try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(STORE) || '{}') }; } catch { /* use defaults */ }
cfg.clientId ||= 'c4eab5e8bfe747d1beab9b05affb6e1d'; // public by design: PKCE has no secret
const save = () => localStorage.setItem(STORE, JSON.stringify(cfg));

const transcript = new Transcript();
let set = null; // { topic, songs, tail } playing now; tail is spare songs behind the picks
let pending = null; // { topic, songs, track } waiting for the song to end
let nowUri = '';
const cache = new SongCache();
let locked = false, listening = false, busy = false, switching = false;
let lastSeen = null; // { ends } when our music was last seen playing, null if paused or not ours
let rescues = 0, refillAfter = 0;
let rethink = false; // the theme changed, so find new songs for the topic
let drawn = '', lastRead = 0, nextPoll = 0, pendingAt = 0, wakeLock = null;

function say(text) { $('msg').textContent = text || ''; $('msg').hidden = !text; $('settingsMsg').textContent = text || ''; }
const guard = (fn) => async (...a) => { try { say(''); await fn(...a); } catch (e) { say(e.message || String(e)); } };
const background = (p) => p.catch((e) => { if (!e.limited) say(e.message); }); // limits have their own note

// ---- Finding and playing songs ----

const allowed = (track) => !blocked(track, cfg.never);

async function findSongs(topic, text) {
  const { songs } = await ask(cfg.claudeKey, songsRequest(topic, text, { theme: cfg.theme, taste: cfg.taste, never: cfg.never, ...cache.lists(cfg.clean, allowed) }));
  const found = [];
  for (const s of songs.slice(0, 5)) { // one search each, paced in spotify.js
    try {
      let track = cache.get(s, cfg.clean);
      if (track === undefined) {
        const t = (await sp.searchTracks(`${s.title} ${s.artist}`)).find((x) => matches(s, x) && !(cfg.clean && x.explicit));
        track = t ? { uri: t.uri, name: t.name, artist: t.artists[0].name, artists: t.artists.map((a) => a.name) } : null;
        cache.put(s, cfg.clean, track, cfg.theme);
      }
      found.push(track && allowed(track) ? track : null);
    } catch (e) {
      if (!e.limited || !found.some(Boolean)) throw e;
      break; // told to stop: use what we have
    }
  }
  const unique = [...new Map(found.flatMap((t, i) => (t ? [[t.uri, { uri: t.uri, name: t.name, artist: t.artist, artists: t.artists, why: songs[i].why, heard: realQuote(songs[i].heard, text) }]] : []))).values()];
  if (!unique.length) throw new Error(`Found no songs on Spotify for "${topic}".`);
  return unique;
}

async function play(next, position = 0) {
  switching = true;
  try {
    const uris = next.songs.slice(position).map((s) => s.uri);
    const tail = cache.spares(cfg.clean, cfg.theme, allowed, next.songs.map((s) => s.uri), TAIL);
    await sp.playSongs([...uris, ...tail.map((s) => s.uri)], cfg.device);
    set = { topic: next.topic, trigger: next.trigger, songs: next.songs, tail };
    refillAfter = 0;
    nowUri = next.songs[position].uri;
    cache.played(nowUri);
    $('track').textContent = next.songs[position].name;
    pending = null;
  } finally { switching = false; }
  nextPoll = Date.now() + 3000;
  draw();
}

async function line(next) {
  if (cfg.when === 'now' && next.topic !== set?.topic) return play(next);
  const p = await sp.player();
  if (!set && !p?.is_playing) return play(next);
  if (pending?.topic !== next.topic) pendingAt = Date.now();
  pending = { ...next, track: p?.item?.uri };
  schedule(p);
  draw();
}

// Ask Spotify only when something is due: near the end of a song, or every 30 s.
function schedule(p) {
  const left = p?.is_playing && p.item ? p.item.duration_ms - p.progress_ms : Infinity;
  nextPoll = Date.now() + Math.max(3000, Math.min(30000, pending ? left - 4000 : left + 1500));
}

// Follows the player, and makes a waiting change as the song runs out.
async function poll() {
  if (!sp.connected() || document.hidden || switching) return;
  if (Date.now() < nextPoll || sp.waitMs('player')) return;
  nextPoll = Date.now() + 30000;
  const p = await sp.player();
  if (switching) return;
  schedule(p);
  const at = findNow(p?.item);
  nowUri = at >= 0 ? queue()[at].uri : p?.item?.uri || '';
  $('track').textContent = p?.item ? `${p.is_playing ? '' : 'Paused: '}${p.item.name}` : '';
  draw();
  if (!p?.is_playing || !p.item) {
    if (ranOut(p)) await keepGoing(); else lastSeen = null; // someone paused: leave it alone
    return;
  }
  cache.played(nowUri);
  rescues = 0;
  const left = p.item.duration_ms - p.progress_ms;
  lastSeen = at >= 0 ? { ends: Date.now() + left } : null;
  if (pending) {
    if (p.item.uri !== pending.track || left < 5000) await play(pending);
  } else if (at >= 0 && at >= set.songs.length - 2 && !busy && !sp.waitMs('search') && Date.now() > refillAfter) {
    await refill();
  }
}

const queue = () => (set ? [...set.songs, ...set.tail] : []);
// Spotify may play another copy of a track, so fall back to its name and artist.
function findNow(item) {
  if (!item) return -1;
  const q = queue(), uris = [item.uri, item.linked_from?.uri];
  const i = q.findIndex((s) => uris.includes(s.uri));
  return i >= 0 ? i : q.findIndex((s) => s.name === item.name && item.artists?.some((a) => a.name === s.artist));
}

// Near the end of the picks: add more on the same topic behind what is left.
async function refill() {
  const { topic, trigger } = set;
  refillAfter = Date.now() + 120000; // if this fails, don't hammer
  await work(async () => {
    const fresh = await findSongs(topic, listening ? transcript.recent() : '');
    if (pending || set?.topic !== topic) return;
    const at = queue().findIndex((s) => s.uri === nowUri);
    const rest = at < 0 ? [] : set.songs.slice(at + 1);
    await line({ topic, trigger, songs: [...rest, ...fresh.filter((f) => f.uri !== nowUri && !rest.some((s) => s.uri === f.uri))] });
  });
}

// Did our music run out, rather than someone pressing pause? A pause leaves the
// song part-way through; running out leaves it at the start or the very end.
function ranOut(p) {
  if (!lastSeen || !set) return false;
  if (!p?.item) return Date.now() > lastSeen.ends - 5000;
  return p.progress_ms < 1500 || p.item.duration_ms - p.progress_ms < 3000;
}
async function keepGoing() {
  if (busy) { nextPoll = Date.now() + 3000; return; }
  if (++rescues > 3) { lastSeen = null; throw new Error('Spotify keeps stopping. Check the speaker, then tap a song to start again.'); }
  nextPoll = Date.now() + 5000;
  if (pending?.songs.length) return play(pending);
  const { topic, trigger, songs } = set;
  const spare = cache.spares(cfg.clean, cfg.theme, allowed, [nowUri], TAIL);
  await play({ topic, trigger, songs: spare.length ? spare : songs });
}

// ---- Listening and judging ----

async function work(fn) { busy = true; try { await fn(); } finally { busy = false; } }

function needSetup() {
  if (!sp.connected()) throw new Error('Connect Spotify in Settings first.');
  if (!cfg.claudeKey) throw new Error('Add a Claude API key in Settings first.');
}

async function applyTheme() {
  if (!rethink || busy || sp.waitMs('search')) return;
  rethink = false;
  const now = pending || set;
  if (!now) return;
  $('themeNote').textContent = 'Finding songs that fit...';
  try {
    await work(async () => {
      const songs = await findSongs(now.topic, listening ? transcript.recent() : '');
      if ((pending || set)?.topic === now.topic) await line({ topic: now.topic, trigger: now.trigger, songs });
    });
  } catch (e) { rethink = !!e.limited; throw e; } finally { themeNote(); }
}
function themeNote() { $('themeNote').textContent = cfg.theme ? `Favouring: ${cfg.theme}` : ''; $('clearTheme').hidden = !cfg.theme; }
function setTheme(theme) {
  $('theme').value = theme;
  if (theme === cfg.theme) return;
  cfg.theme = theme; save(); themeNote();
  rethink = sp.connected() && !!cfg.claudeKey;
}

// Never-play list. Takes blocked songs out of what is lined up or playing too.
async function setNever(list) {
  cfg.never = list; save(); drawNever();
  if (pending) {
    pending.songs = pending.songs.filter(allowed);
    if (!pending.songs.length) { pending = null; rethink = true; }
  }
  if (set && !queue().every(allowed)) {
    const q = queue(), at = q.findIndex((s) => s.uri === nowUri);
    const rest = q.slice(at + 1).filter(allowed);
    if (at >= 0 && !allowed(q[at])) {
      if (pending) await play(pending);
      else if (rest.length) await play({ ...set, songs: rest });
      else { await sp.skip(cfg.device); rethink = true; }
    } else if (at >= 0 && !pending) {
      if (rest.length) await line({ ...set, songs: rest }); else rethink = true;
    }
  }
  draw();
}
function drawNever() {
  $('neverList').replaceChildren(...cfg.never.map((n) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = `${n} ✕`;
    b.setAttribute('aria-label', `Allow ${n} again`);
    b.onclick = guard(() => setNever(cfg.never.filter((x) => x !== n)));
    return b;
  }));
}

async function judge() {
  if (busy || locked || sp.waitMs('search') || (pending && Date.now() - pendingAt < SETTLE) || Date.now() - lastRead < READ_EVERY || transcript.wordsSince(lastRead) < MIN_WORDS) return;
  lastRead = Date.now();
  await work(async () => {
    const text = transcript.recent();
    const r = await ask(cfg.claudeKey, topicRequest(text, pending?.topic || set?.topic));
    if (!r.change || locked || !listening) return;
    const songs = await findSongs(r.topic, text);
    if (!locked && listening) await line({ topic: r.topic, trigger: r.trigger, songs }); // may have changed while we waited
  });
}

// Safari's own speech recognition is light and works. Chrome on iPhone blocks it,
// so there the mic is recorded and transcribed on the phone instead.
const onPhone = () => cfg.ears === 'phone' || (cfg.ears === 'auto' && (!supported || /CriOS|FxiOS|EdgiOS/.test(navigator.userAgent)));
let listener = null;
const listeners = {};
const callbacks = {
  onText: (t) => { transcript.add(t); showHeard(); },
  onInterim: (t) => showHeard(t),
  onStatus: (t, fatal) => { $('status').textContent = t; if (fatal) { setListening(false); say(t); } },
};
function pickListener() {
  const k = onPhone() ? 'phone' : 'browser';
  return (listeners[k] ||= new (k === 'phone' ? PhoneListener : BrowserListener)(callbacks));
}
function showHeard(interim = '') { $('heard').textContent = (transcript.recent().slice(-300) + ' ' + interim).trim(); }

function setListening(on) {
  listening = on;
  $('listen').textContent = on ? 'Stop listening' : 'Start listening';
  $('listen').classList.toggle('on', on);
  if (on) wake(); else { wakeLock?.release().catch(() => {}); wakeLock = null; }
}
async function wake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* screen may sleep */ } }

$('listen').onclick = () => {
  say('');
  if (listening) {
    listener.stop(); transcript.clear(); pending = null; showHeard(); setListening(false);
    $('status').textContent = 'Mic off'; draw();
    return;
  }
  if (!onPhone() && !supported) return say('This browser has no speech recognition. Choose "On this phone" in Settings.');
  try { needSetup(); } catch (e) { return say(e.message); }
  lastRead = Date.now();
  setListening(true);
  listener = pickListener();
  listener.start(); // must run directly in the tap for iPhone to allow the mic
};
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) nextPoll = 0; // catch up straight away
  if (!listening) return;
  if (listener.resume) { if (!document.hidden) { listener.resume(); wake(); } return; }
  if (document.hidden) listener.stop(); else { listener.start(); wake(); }
});
function limitNote() {
  const ms = Math.max(sp.waitMs('search'), sp.waitMs('player'));
  $('limit').textContent = ms ? `Spotify asked for a break. The current songs keep playing. New picks in about ${sp.pretty(ms)}.` : '';
  $('limit').hidden = !ms;
}
setInterval(() => { limitNote(); background(poll()); background(applyTheme()); if (listening) background(judge()); }, 1000);

$('lock').onclick = () => {
  locked = !locked;
  if (locked && pending?.topic !== set?.topic) pending = null;
  $('lock').setAttribute('aria-pressed', locked);
  $('lock').textContent = locked ? 'Keeping topic' : 'Keep this topic';
  draw();
};
$('skip').onclick = guard(async () => { if (pending) await play(pending); else await sp.skip(cfg.device); nextPoll = Date.now() + 2000; });
$('sayForm').onsubmit = guard(async (e) => {
  e.preventDefault();
  const topic = $('say').value.trim();
  if (!topic) return;
  needSetup();
  if (sp.waitMs('search')) throw new Error(`Spotify asked for a break. Try again in ${sp.pretty(sp.waitMs('search'))}.`);
  if (busy) throw new Error('Still finding songs. Try again in a few seconds.');
  $('pending').textContent = 'Finding songs...';
  try { await work(async () => play({ topic, trigger: 'You typed this one in.', songs: await findSongs(topic, '') })); $('say').value = ''; } finally { draw(); }
});

$('themeForm').onsubmit = (e) => { e.preventDefault(); setTheme($('theme').value.trim()); $('theme').blur(); };
$('theme').onchange = () => setTheme($('theme').value.trim());
$('clearTheme').onclick = () => setTheme('');
$('theme').value = cfg.theme;
$('neverForm').onsubmit = guard(async (e) => {
  e.preventDefault();
  const add = $('never').value.split(',').map((x) => x.trim()).filter(Boolean);
  $('never').value = '';
  if (add.length) await setNever([...new Set([...cfg.never, ...add])]);
});
drawNever();
themeNote();

function draw() {
  $('topic').textContent = set?.topic || 'Nothing yet';
  $('pending').textContent = pending ? `Next: ${pending.topic}, when this song ends` : '';
  const current = set?.songs.find((s) => s.uri === nowUri);
  $('trigger').textContent = set?.trigger || '';
  $('nowHeard').textContent = current?.heard ? `Heard: “${current.heard}”` : '';
  $('why').textContent = current?.why || '';
  $('nextTrigger').textContent = pending && pending.topic !== set?.topic ? pending.trigger || '' : '';
  const list = pending || set;
  const state = JSON.stringify([list?.songs, !!pending, nowUri]);
  if (state === drawn) return; // rebuilding the list mid-tap would lose the tap
  drawn = state;
  $('songs').replaceChildren(...(list?.songs || []).map((s, i) => {
    const li = document.createElement('li'), b = document.createElement('button'), heard = document.createElement('div'), why = document.createElement('div');
    b.className = 'link';
    b.textContent = `${s.name} - ${s.artist}`;
    b.setAttribute('aria-label', `Play ${b.textContent}`);
    b.onclick = guard(() => play(list, i));
    heard.className = 'heard';
    heard.textContent = s.heard ? `Heard: “${s.heard}”` : '';
    why.className = 'small';
    why.textContent = s.why || '';
    li.append(b, heard, why);
    li.classList.toggle('playing', !pending && s.uri === nowUri);
    return li;
  }));
}

// ---- Settings ----

async function loadDevices() {
  const list = await sp.devices();
  const sel = $('device');
  sel.replaceChildren(new Option('Whatever is active', ''), ...list.map((d) => new Option(d.name, d.id)));
  if (cfg.device && !list.some((d) => d.id === cfg.device)) sel.append(new Option('Saved device (offline)', cfg.device));
  sel.value = cfg.device;
}
$('openSettings').onclick = guard(async () => { $('settings').showModal(); if (sp.connected()) await loadDevices(); });
$('closeSettings').onclick = () => $('settings').close();
$('redirect').textContent = sp.REDIRECT;
for (const k of ['clientId', 'claudeKey', 'device', 'when', 'ears', 'taste']) {
  $(k).value = cfg[k];
  $(k).onchange = () => { cfg[k] = $(k).value.trim(); save(); };
}
function saveKey() {
  cfg.claudeKey = $('claudeKey').value.trim();
  save();
  $('keySaved').textContent = cfg.claudeKey ? 'Saved in this browser' : 'No key saved';
}
$('claudeKey').oninput = saveKey;
$('keyForm').onsubmit = (e) => { e.preventDefault(); saveKey(); $('claudeKey').blur(); };
$('keySaved').textContent = cfg.claudeKey ? 'Saved in this browser' : 'No key saved';
$('clean').checked = cfg.clean;
$('clean').onchange = () => { cfg.clean = $('clean').checked; save(); };
$('connect').onclick = guard(async () => {
  cfg.clientId = $('clientId').value.trim(); save();
  if (!cfg.clientId) throw new Error('Paste your Spotify Client ID first.');
  await sp.login(cfg.clientId);
});
$('refreshDevices').onclick = guard(loadDevices);

draw();
guard(async () => { await sp.finishLogin(); if (!sp.connected() || !cfg.claudeKey) say('Open Settings to finish setting up.'); })()
  .then(() => { $('connect').textContent = sp.connected() ? 'Reconnect Spotify' : 'Connect Spotify'; });
