// Speech to text with the browser's own recogniser. Continuous mode is unreliable
// on iPhone, so this runs short sessions back to back, each on a fresh recogniser.
const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
export const supported = !!SR;

export class Listener {
  constructor({ onText, onInterim, onStatus }) { Object.assign(this, { onText, onInterim, onStatus }); this.on = false; }
  start() { this.on = true; this.fails = 0; this.#session(); }
  stop() {
    this.on = false;
    clearTimeout(this.watchdog); clearTimeout(this.retry);
    this.rec?.abort(); this.rec = null;
    this.onInterim('');
  }
  #session() {
    if (!this.on) return;
    const rec = (this.rec = new SR());
    rec.continuous = false; rec.interimResults = true; rec.lang = 'en-US';
    let interim = '', done = false;
    const finish = () => {
      if (done || this.rec !== rec) return;
      done = true;
      clearTimeout(this.watchdog);
      if (interim) this.onText(interim); // iPhone can end without a final result
      this.onInterim('');
      if (this.on) this.retry = setTimeout(() => this.#session(), Math.min(10000, 250 * 2 ** this.fails));
    };
    // The recogniser sometimes goes silent with no event at all. Replace it.
    const pet = () => {
      clearTimeout(this.watchdog);
      this.watchdog = setTimeout(() => { try { rec.abort(); } catch { /* already dead */ } finish(); }, 20000);
    };
    rec.onstart = () => { pet(); this.onStatus('Listening'); };
    rec.onresult = (e) => {
      if (done || !this.on) return;
      pet(); this.fails = 0; interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const text = e.results[i][0].transcript;
        if (e.results[i].isFinal) this.onText(text); else interim += text;
      }
      this.onInterim(interim);
    };
    rec.onerror = (e) => {
      if (done || !this.on || e.error === 'no-speech' || e.error === 'aborted') return;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.stop();
        this.onStatus('Microphone or speech recognition is blocked. Allow the mic for this site, check that Siri or Dictation is on, and use a normal Safari tab.', true);
        return;
      }
      this.fails = Math.min(this.fails + 1, 6);
      this.onStatus('Speech recognition hiccup (' + e.error + '), retrying');
    };
    rec.onend = finish;
    pet();
    try { rec.start(); } catch { this.fails = Math.min(this.fails + 1, 6); finish(); }
  }
}
