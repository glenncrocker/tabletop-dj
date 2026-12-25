// Remembers song lookups, so the same song is never searched twice in a week,
// and which songs were played tonight, so they are not repeated.
const WEEK = 7 * 86400000, NIGHT = 12 * 3600000, MAX = 500;
export const label = (s) => `${s.title} - ${s.artist}`;
const plain = (x) => x.toLowerCase().trim();

export class SongCache {
  constructor(store = localStorage, name = 'tabletop-dj-songs') {
    this.store = store; this.name = name; this.found = {}; this.done = {};
    try { Object.assign(this, JSON.parse(store.getItem(name) || '{}')); } catch { /* start empty */ }
  }
  #key(song, clean) { return (clean ? 'clean|' : '') + plain(label(song)); }
  #save() {
    const now = Date.now();
    this.found = Object.fromEntries(Object.entries(this.found).filter(([, v]) => now - v.t < WEEK).slice(-MAX));
    this.done = Object.fromEntries(Object.entries(this.done).filter(([, t]) => now - t < NIGHT));
    try { this.store.setItem(this.name, JSON.stringify({ found: this.found, done: this.done })); } catch { /* storage full: keep in memory */ }
  }
  // The track, null if Spotify is known not to have it, undefined if never asked.
  get(song, clean) {
    const v = this.found[this.#key(song, clean)];
    return v && Date.now() - v.t < WEEK ? v.track : undefined;
  }
  put(song, clean, track, theme = '') {
    this.found[this.#key(song, clean)] = { t: Date.now(), label: label(song), track, theme };
    this.#save();
  }
  played(uri) {
    const hits = Object.values(this.found).filter((v) => v.track?.uri === uri && !this.done[v.label]);
    if (!hits.length) return;
    for (const v of hits) this.done[v.label] = Date.now();
    this.#save();
  }
  // Songs to keep music going without a search: same theme first, then ones not
  // played tonight (newest first), then the longest since played.
  spares(clean, theme, allowed, skip, n) {
    const now = Date.now(), seen = new Set(skip);
    return Object.entries(this.found)
      .filter(([k, v]) => k.startsWith('clean|') === !!clean && v.track && now - v.t < WEEK && allowed(v.track))
      .map(([, v]) => ({ ...v, last: now - (this.done[v.label] || 0) < NIGHT ? this.done[v.label] : 0 }))
      .sort((a, b) => ((b.theme || '') === theme) - ((a.theme || '') === theme) || a.last - b.last || b.t - a.t)
      .map((v) => v.track)
      .filter((t) => !seen.has(t.uri) && seen.add(t.uri))
      .slice(0, n);
  }
  // For Claude: what to avoid tonight, and what is ready to use without a search.
  lists(clean, allowed = () => true) {
    const now = Date.now(), all = Object.entries(this.found).filter(([k, v]) => k.startsWith('clean|') === !!clean && now - v.t < WEEK).map(([, v]) => v);
    const done = (v) => now - (this.done[v.label] || 0) < NIGHT;
    return {
      avoid: [...new Set([...Object.keys(this.done).filter((l) => now - this.done[l] < NIGHT), ...all.filter((v) => !v.track).map((v) => v.label)])].slice(-120),
      ready: all.filter((v) => v.track && !done(v) && allowed(v.track)).map((v) => v.label).slice(-80),
    };
  }
}
