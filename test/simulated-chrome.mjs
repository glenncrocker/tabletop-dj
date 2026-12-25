// Whole app against a fake page, Spotify, Claude and mic.
// Needs jsdom: npm i --no-save jsdom && node test/simulated.mjs
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
const root = new URL('../', import.meta.url);
const w = new JSDOM(fs.readFileSync(new URL('index.html', root), 'utf8'), { url: 'https://example.com/tabletop-dj/?code=abc&state=st', pretendToBeVisual: true }).window;
for (const k of ['document', 'location', 'history', 'localStorage', 'Option']) Object.defineProperty(globalThis, k, { value: w[k], configurable: true });
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'iPhone CriOS/140', mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } }, configurable: true });
const track = { stopped: false, stop() { this.stopped = true; } };
w.HTMLDialogElement.prototype.showModal = w.HTMLDialogElement.prototype.close = function () {};
localStorage.setItem('tabletop-dj-spotify', JSON.stringify({ clientId: 'cid', verifier: 'v', state: 'st' }));
localStorage.setItem('tabletop-dj', JSON.stringify({ clientId: 'cid', claudeKey: 'k' }));

const real_now = Date.now.bind(Date);
let now = 1e12; Date.now = () => now;
let item = null, progress = 1000, playing = false, n = 0, topic = 'pirates', change = true;
let lastAsk = '', limited = false, repeat = 0; const searches = [];
const plays = [], asks = { h: 0, s: 0 };
globalThis.fetch = async (u, o = {}) => {
  u = String(u);
  const j = (b, status = 200) => new Response(b === null ? null : JSON.stringify(b), { status });
  if (u.includes('api/token')) return j({ access_token: 'A', refresh_token: 'R', expires_in: 360000 });
  if (u.includes('anthropic')) {
    const h = JSON.parse(o.body).model.includes('haiku'); asks[h ? 'h' : 's']++; n++;
    if (!h) lastAsk = JSON.parse(o.body).messages[0].content;
    const m = repeat || n; const songs = [1, 2, 3].map((i) => ({ title: `Tune${m}x${i}`, artist: i === 3 ? 'Fake' : 'Band', why: `Because ${i}`, heard: i === 1 ? 'Three four, five' : 'words nobody said' }));
    return j({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(h ? { change, topic, trigger: `Talk of ${topic}` } : { songs }) }] });
  }
  if (u.includes('/search')) { searches.push(real_now()); if (limited) return new Response('{"error":{"status":429}}', { status: 429 }); const m = decodeURIComponent(u).match(/Tune\d+x\d/)[0]; return j({ tracks: { items: [null, { uri: 'spotify:track:' + m, name: m + ' - Live', artists: [{ name: 'Band' }] }] } }); }
  if (u.includes('/player/play')) { const b = JSON.parse(o.body); plays.push(b.uris); item = { uri: b.uris[0], name: 'x', duration_ms: 200000 }; progress = 1000; playing = true; return j(null, 204); }
  if (u.endsWith('/me/player')) return item ? j({ is_playing: playing, item, progress_ms: progress }) : j(null, 204);
  if (u.includes('/devices')) return j({ devices: [{ id: 'd1', name: 'Living Room' }] });
  return j(null, 204);
};
let mic, worker;
globalThis.AudioContext = class { sampleRate = 48000; destination = {}; audioWorklet = { addModule: async () => {} }; async resume() {} async close() {} createMediaStreamSource() { return { connect() {} }; } };
globalThis.AudioWorkletNode = class { port = {}; constructor() { mic = this.port; } connect() {} };
globalThis.Worker = class { constructor() { worker = this; this.got = []; } postMessage(pcm) { this.got.push(pcm.length / 16000); } terminate() {} };
const speak = (seconds, loud = 0.05) => { for (let i = 0; i < (seconds * 48000) / 2048; i++) mic.onmessage({ data: new Float32Array(2048).fill(loud) }); };
let tick; const real = setInterval; globalThis.setInterval = (f) => { tick = f; return 0; };
await import(new URL('app.js', root)); globalThis.setInterval = real;

const $ = (i) => document.getElementById(i), z = (ms = 40) => new Promise((r) => setTimeout(r, ms));
let bad = 0; const ok = (name, c) => { if (!c) bad++; console.log(c ? 'ok  ' : 'FAIL', name); };
const step = async (ms) => { now += ms; tick(); await z(1500); };
const heard = (text) => worker.onmessage({ data: { type: 'text', text } });
const talk = async () => { now += 10; speak(15); heard('one two three four five six seven eight nine'); await step(31000); };

await z(); ok('ready, no errors', $('msg').hidden);
$('listen').click(); await z(); ok('asks for mic, loads model', $('status').textContent.includes('speech model'));
speak(15); ok('holds speech until the model is ready', worker.got.length === 0);
worker.onmessage({ data: { type: 'ready' } }); ok('then sends about 14 s', worker.got.length === 1 && Math.abs(worker.got[0] - 14) < 0.2);
speak(30); ok('one piece at a time', worker.got.length === 1);
heard('[Music]'); ok('music tag ignored, newest piece sent', $('heard').textContent === '' && worker.got.length === 2);
heard(''); speak(15, 0.0005); heard(''); const sent = worker.got.length; speak(60, 0.0005); ok('silence is not sent', worker.got.length === sent);
await talk();
ok('first topic plays at once, wrong artist dropped', plays.length === 1 && plays[0].length === 2 && $('topic').textContent === 'pirates');
now += 60000; topic = 'space'; await talk(); ok('shows trigger and the real quote only', $('trigger').textContent === 'Talk of pirates' && $('songs').textContent.includes('Because 1') && $('nextTrigger').textContent === 'Talk of space' && $('nowHeard').textContent.includes('Three four, five') && !document.body.textContent.includes('nobody said'));
ok('new topic waits', plays.length === 1 && $('pending').textContent.includes('space'));
playing = false; progress = 90000; await step(31000); ok('paused: does not start', plays.length === 1);
playing = true; progress = 198000; await step(31000); ok('switches at song end', plays.length === 2 && $('topic').textContent === 'space');
change = false; const s = asks.s; progress = 1000; await step(31000);
ok('near the end of the picks: adds more, same topic', asks.s === s + 1 && $('pending').textContent.includes('space') && plays.length === 2);
progress = 199000; await step(31000);
ok('continues with what was left, then fresh songs', plays.length === 3 && plays[2][0] === plays[1][1] && !plays[1].includes(plays[2][1]));
ok('spare songs go along behind the picks', plays[2].length > $('songs').children.length);
progress = 100000; limited = true; await step(31000); playing = false; progress = 0; await step(31000);
ok('ran out: starts again, even while searches are blocked', plays.length === 4 && playing);
limited = false; progress = 100000; await step(1000000); playing = false; progress = 60000; const held = plays.length; await step(31000); item = null; await step(31000); await step(31000);
ok('paused, then speaker went idle: stays quiet', plays.length === held && !playing);
$('lock').click(); const h = asks.h; await talk(); ok('keep topic stops judging', asks.h === h);
$('say').value = 'robots'; $('sayForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await z(1500);
ok('typed topic plays at once', $('topic').textContent === 'robots' && $('songs').children.length === 2 && playing);
ok('reason shown for the current song and in the list', $('why').textContent === 'Because 1' && $('songs').children[1].textContent.includes('Because 2'));
const p0 = plays.length; $('songs').children[1].querySelector('button').click(); await z();
ok('tapping a title plays it', plays.length === p0 + 1 && item.uri === plays[p0 - 1][1] && $('why').textContent === 'Because 2' && $('songs').children[1].className === 'playing');
ok('no theme sent when none is set', !lastAsk.includes('Theme for the night'));
$('theme').value = ' Christmas '; $('themeForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await step(1000); await z(1500);
ok('theme finds new songs for the same topic', lastAsk.includes('Theme for the night: Christmas') && lastAsk.includes('Topic: robots') && $('pending').textContent.includes('robots') && plays.length === p0 + 1);
ok('theme shown and saved', $('themeNote').textContent === 'Favouring: Christmas' && JSON.parse(localStorage.getItem('tabletop-dj')).theme === 'Christmas');
$('clearTheme').click(); await step(1000); await z(1500); ok('theme clears', !lastAsk.includes('Theme for the night') && $('clearTheme').hidden && $('theme').value === '');
ok('one search per song, spaced out', searches.every((t, i) => !i || t - searches[i - 1] >= 300));
limited = true; $('say').value = 'dragons'; $('sayForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await z(1500);
const seen = searches.length, spent = asks.s; await step(1000);
ok('told to slow down: says so', !$('limit').hidden && $('limit').textContent.includes('seconds') && $('msg').textContent.includes('slow down'));
$('sayForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await z(1500);
ok('and really stops asking', searches.length === seen && asks.s === spent);
limited = false; await step(40000); $('sayForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await z(1500); await step(1000);
ok('then recovers', $('topic').textContent === 'dragons' && $('limit').hidden && $('msg').hidden);
const before = searches.length; repeat = n; $('say').value = 'dragons again'; $('sayForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await z(1500);
ok('known songs play without searching', $('topic').textContent === 'dragons again' && searches.length === before);
ok('Claude told what is played, missing and ready', /pick others:[^]*Tune\d+x1 - Band[^]*Tune\d+x3 - Fake[^]*looked up[^]*Tune\d+x2 - Band/.test(lastAsk));
const now1 = plays.length, first = item.uri;
$('never').value = 'Bruce Springsteen, Band'; $('neverForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await z();
ok('never list saved, shown and removable', JSON.parse(localStorage.getItem('tabletop-dj')).never.length === 2 && $('neverList').children.length === 2);
repeat = 0; $('say').value = 'blocked'; $('sayForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await z(1500);
ok('blocked artist never plays, Claude is told', plays.length === now1 && lastAsk.includes('Never play these') && lastAsk.includes('Bruce Springsteen') && !lastAsk.includes('Already looked up'));
$('neverList').children[1].click(); await z(); $('sayForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await z(1500);
ok('plays again once removed', plays.length === now1 + 1 && $('neverList').children.length === 1);
$('openSettings').click(); await z(); ok('devices load', $('device').options.length === 2);
$('listen').click(); ok('mic released', track.stopped); ok('stops and clears', $('heard').textContent === '' && $('status').textContent === 'Mic off');
ok('no error at end', $('msg').hidden);
process.exit(bad ? 1 : 0);
