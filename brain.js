// Works out what the table is talking about, and which songs suit it.

const WINDOW_MS = 120000;

export class Transcript {
  constructor() { this.items = []; }
  add(text, t = Date.now()) {
    text = text.trim();
    if (text) this.items.push({ t, text });
    this.items = this.items.filter((i) => t - i.t <= WINDOW_MS);
  }
  recent(now = Date.now()) {
    return this.items.filter((i) => now - i.t <= WINDOW_MS).map((i) => i.text).join('\n').slice(-3000);
  }
  wordsSince(since) {
    return this.items.filter((i) => i.t > since).reduce((n, i) => n + i.text.split(/\s+/).length, 0);
  }
  clear() { this.items = []; }
}

const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

// Runs every 30 seconds, so it uses the small, cheap model.
export function topicRequest(text, current) {
  return {
    model: 'claude-haiku-5-5',
    max_tokens: 2000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: object({
      change: { type: 'boolean', description: 'True only if the music should move to a new topic' },
      topic: { type: 'string', description: 'The topic or mood in 2 to 6 words' },
      trigger: { type: 'string', description: 'What was said that points to this topic, in one or two sentences of at most 35 words' },
    }) } },
    system: 'You help pick music for a board game night. You get a rough speech-to-text transcript of the last two minutes, oldest first. It has errors, people talking over each other, and sometimes lyrics from the music that is playing.\n\nDecide whether the table has moved to a topic or mood worth new music: something in the game, a story, a place, a film, a hobby, a big moment. Set change to false for a stray word, for routine talk about turns and rules, or when it is still close to the current topic. If there is no current topic, set change to true and use the best topic you can find. Weigh the latest lines most. In trigger, be specific about what people were discussing and how it led to the topic, for example which game event, story or joke. Do not guess who said it.',
    messages: [{ role: 'user', content: `Current topic: ${current || 'none'}\n\n<transcript>\n${text}\n</transcript>` }],
  };
}

// Runs only when new songs are needed, so it uses a model with better music knowledge.
export function songsRequest(topic, text, { theme, taste, never = [], avoid = [], ready = [] }) {
  return {
    model: 'claude-sonnet-5-5',
    max_tokens: 4000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: object({
      songs: { type: 'array', items: object({ title: { type: 'string' }, artist: { type: 'string' },
        heard: { type: 'string', description: 'The words in the transcript that led to this song: 3 to 15 words in a row, copied exactly. Empty if there is no transcript or no particular line' },
        why: { type: 'string', description: 'Why this song, in one sentence of at most 20 words' } }) },
    }) } },
    system: 'You are the DJ for a board game night. Suggest 5 real songs that fit the topic, best first. Make the link to the topic one people at the table would notice and enjoy: subject, title, film or game soundtrack, era, place or mood. Mix obvious picks with a few clever ones, and use a different artist each time. Only suggest songs you are sure exist and are likely to be on Spotify, with the exact title and main artist.\n\nFor each song, say why you picked it, as a DJ with a dry sense of humour would tell the table. Name the actual link: what someone said, or what in the song fits. When there is a transcript, draw on different moments in it across the 5 songs, put the words that prompted each one in heard, and make why explain the leap from those words to the song. Do not invent things people said.\n\nThe host may set a theme for the night. If so, songs that fit both the theme and the topic are the best picks: look hard for them, including clever or loose links to the topic, and put them first. Aim for at least 4 of the 5 to fit the theme. Use a song outside the theme only when its link to the topic is too good to miss. In why, explain the link to the conversation, not just the theme. Keep it kind, and do not quote lyrics.',
    messages: [{ role: 'user', content: [
      `Topic: ${topic}`,
      theme && `Theme for the night: ${theme}`,
      taste && `The host's music preferences: ${taste}`,
      never.length && `Never play these, whatever the topic or theme. This covers artists, their other bands and covers of their songs, titles, styles and moods, whichever applies:\n${never.join('\n')}`,
      avoid.length && `Already played tonight or not on Spotify, so pick others:\n${avoid.join('\n')}`,
      ready.length && `Already looked up and not played yet. If any of these fits as well as a new idea would, prefer it and copy its title and artist exactly. Do not use one that is a weaker fit:\n${ready.join('\n')}`,
      text && `What was said, as rough speech-to-text:\n<transcript>\n${text}\n</transcript>`,
    ].filter(Boolean).join('\n\n') }],
  };
}

export function parseReply(body) {
  if (body.stop_reason !== 'end_turn') throw new Error(`Claude gave no usable answer (${body.stop_reason}). Trying again soon.`);
  return JSON.parse(body.content.find((b) => b.type === 'text').text);
}

export async function ask(key, request) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Claude: ${body.error?.message || res.status}`);
  return parseReply(body);
}

// Claude's quote, only if those words really are in the transcript.
const plain = (s) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim()} `;
export function realQuote(quote, text) {
  const q = plain(quote || '');
  return q.trim() && plain(text || '').includes(q) ? quote.trim().replace(/^["'“”]+|["'“”]+$/g, '') : '';
}

// Is this search result really the song we asked for, not a random near miss?
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/&/g, 'and')
  .replace(/\(.*?\)|\[.*?\]| - .*$/g, '').replace(/^the /, '').replace(/[^\p{L}\p{N}]/gu, '');
export function matches(song, track) {
  const near = (a, b) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))));
  return near(norm(song.title), norm(track.name)) && track.artists.some((a) => near(norm(song.artist), norm(a.name)));
}

// Hard block behind the "never play" list: an artist's name, or an exact title.
// Anything broader, like a style, is up to Claude.
const words = (s) => ` ${s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
export function blocked(track, never) {
  const title = words(track.name.replace(/ - .*$|\(.*?\)|\[.*?\]/g, ''));
  return never.some((n) => {
    const x = words(n.replace(/^(no|never|not|nothing by|anything by|songs by)\s+/i, ''));
    return x.trim() && (title === x || (track.artists || [track.artist]).some((a) => words(a).includes(x)));
  });
}
