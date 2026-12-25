import test from 'node:test';
import assert from 'node:assert/strict';
import { SongCache } from '../cache.js';
const store = () => { const m = {}; return { getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = v; } }; };
const a = { title: 'Alpha', artist: 'One' }, b = { title: 'Beta', artist: 'Two' };
test('remembers hits and misses across reloads, ignoring case', () => {
  const st = store(), c = new SongCache(st);
  assert.equal(c.get(a), undefined);
  c.put(a, false, { uri: 'u1' }); c.put(b, false, null);
  const again = new SongCache(st);
  assert.equal(again.get({ title: 'ALPHA', artist: 'one' }).uri, 'u1');
  assert.equal(again.get(b), null);
  assert.equal(again.get(a, true), undefined);
});
test('played songs move from ready to avoid, then expire', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  const st = store(), c = new SongCache(st);
  c.put(a, false, { uri: 'u1' }); c.put(b, false, null);
  assert.deepEqual(c.lists(false), { avoid: ['Beta - Two'], ready: ['Alpha - One'] });
  c.played('u1');
  assert.deepEqual(new SongCache(st).lists(false).ready, []);
  t.mock.timers.setTime(1e12 + 13 * 3600000);
  assert.deepEqual(c.lists(false).ready, ['Alpha - One']);
  t.mock.timers.setTime(1e12 + 8 * 86400000);
  assert.equal(c.get(a), undefined);
});
test('survives broken storage', () => {
  const c = new SongCache({ getItem: () => '{oops', setItem() { throw new Error('full'); } });
  c.put(a, false, { uri: 'u1' });
  assert.equal(c.get(a).uri, 'u1');
});
test('spares: same theme first, unplayed before played, none blocked or repeated', () => {
  const c = new SongCache(store()), put = (n, theme) => c.put({ title: n, artist: 'X' }, false, { uri: n }, theme);
  put('old', ''); put('xmas1', 'Christmas'); put('xmas2', 'Christmas'); put('bad', 'Christmas'); put('now', 'Christmas');
  c.played('xmas1');
  assert.deepEqual(c.spares(false, 'Christmas', (t) => t.uri !== 'bad', ['now'], 9).map((t) => t.uri), ['xmas2', 'xmas1', 'old']);
});
