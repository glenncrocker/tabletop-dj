// Records the mic like Pitchlight does, so it works in Chrome and Safari on iPhone,
// and turns it into text on the phone with Whisper (whisper-worker.js).
const MIN_S = 8, MAX_S = 14; // piece length; cut at a quiet moment in between
const SILENT = 0.0015;

const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / (x.length || 1));

// To 16 kHz by averaging, then turned up so far-away voices are heard.
export function prepare(x, rate) {
  const step = rate / 16000, out = new Float32Array(Math.floor(x.length / step));
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * step), b = Math.max(a + 1, Math.floor((i + 1) * step));
    let s = 0;
    for (let k = a; k < b; k++) s += x[k];
    out[i] = s / (b - a);
    peak = Math.max(peak, Math.abs(out[i]));
  }
  const gain = Math.min(20, 0.9 / (peak || 1));
  return out.map((v) => v * gain);
}

// Whisper invents stock phrases and loops when it hears only noise or music.
export function clean(text) {
  text = text.replace(/\[.*?\]|\(.*?\)|\*.*?\*|[♪♫]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, '').split(' ').filter(Boolean);
  if (/^(you|thank you|thanks|thanks for watching|thank you for watching|bye|okay|oh|so|the)$/.test(words.join(' '))) return '';
  if (words.length > 8 && new Set(words).size / words.length < 0.3) return '';
  return words.length ? text : '';
}

export class Listener {
  constructor({ onText, onStatus }) { Object.assign(this, { onText, onStatus }); this.on = false; }

  // Call straight from a tap.
  async start() {
    this.on = true; this.blocks = []; this.waiting = null; this.sum = 0; this.dropped = false;
    try {
      this.onStatus('Asking for the microphone');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
      if (!this.on) { stream.getTracks().forEach((t) => t.stop()); return; }
      this.stream = stream;
      stream.getTracks()[0].onended = () => { if (this.on) this.#fail('The microphone was taken by another app. Tap Start listening again.'); };
      const ctx = (this.ctx = new (globalThis.AudioContext || globalThis.webkitAudioContext)());
      await ctx.resume();
      await ctx.audioWorklet.addModule('recorder-worklet.js');
      if (!this.on) return;
      const node = (this.node = new AudioWorkletNode(ctx, 'recorder'));
      node.port.onmessage = (e) => this.#block(e.data);
      ctx.createMediaStreamSource(stream).connect(node);
      node.connect(ctx.destination); // outputs silence, but keeps it running
      this.#worker();
    } catch (e) {
      this.#fail(e?.name === 'NotAllowedError'
        ? 'Microphone permission was refused. In iPhone Settings, open Apps, then Chrome (or Safari), turn on Microphone, and reload.'
        : 'Could not start the microphone: ' + (e?.message || e));
    }
  }

  stop() {
    this.on = false; this.blocks = []; this.waiting = null;
    if (this.node) this.node.port.onmessage = null;
    this.stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.ctx?.close().catch(() => {});
    this.stream = this.ctx = this.node = null;
  }

  // Back on screen after a call or another app.
  resume() { this.ctx?.resume().catch(() => {}); }

  #fail(message) { this.stop(); this.onStatus(message, true); }

  #worker() {
    if (this.worker) { if (this.ready) this.onStatus('Listening'); return; }
    this.ready = this.busy = false;
    this.onStatus('Getting the speech model. The first time is about 55 MB.');
    const w = (this.worker = new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' }));
    const broken = (why) => { w.terminate(); this.worker = null; if (this.on) this.#fail('Speech-to-text could not start: ' + why); };
    w.onerror = (e) => broken(e.message || 'the browser stopped it');
    w.onmessage = ({ data }) => {
      if (data.type === 'failed') return broken(data.error);
      if (data.type === 'progress') { if (this.on && !this.ready) this.onStatus(`Getting the speech model: ${data.mb} MB so far`); return; }
      if (data.type === 'ready') { this.ready = true; if (this.on) this.onStatus('Listening'); }
      if (data.type === 'text') {
        this.busy = false;
        if (!this.on) return;
        const text = clean(data.text);
        if (text) this.onText(text);
        this.onStatus(data.error ? 'Speech-to-text hiccup: ' + data.error : this.dropped ? 'Listening, but this phone is only keeping up with some of it' : 'Listening');
        this.dropped = false;
      }
      this.#next();
    };
  }

  #block(x) {
    if (!this.on) return;
    const level = rms(x);
    this.blocks.push(x); this.sum += level;
    const seconds = (this.blocks.length * x.length) / this.ctx.sampleRate, mean = this.sum / this.blocks.length;
    if (seconds < MIN_S || (seconds < MAX_S && level > mean * 0.5)) return;
    const all = new Float32Array(this.blocks.length * x.length);
    this.blocks.forEach((b, i) => all.set(b, i * x.length));
    this.blocks = []; this.sum = 0;
    if (mean < SILENT) return;
    if (this.waiting && this.ready) this.dropped = true;
    this.waiting = prepare(all, this.ctx.sampleRate); // keep only the newest piece
    this.#next();
  }

  #next() {
    if (!this.ready || this.busy || !this.waiting) return;
    this.busy = true;
    const pcm = this.waiting; this.waiting = null;
    this.worker.postMessage(pcm, [pcm.buffer]);
  }
}
