# Tabletop DJ

Listens to board game night through an iPhone's browser, works out the topic, and plays matching songs on Spotify. Static page, no server.

- `listen.js`: the browser's own speech recognition (Safari)
- `listen-on-phone.js`, `recorder-worklet.js`, `whisper-worker.js`, `vendor/`: record the mic and transcribe on the phone with Whisper (Chrome on iPhone)
- `brain.js`: Claude Haiku spots topic changes, Claude Sonnet suggests songs, and `matches` checks each against Spotify search. Spotify results are never sent to Claude
- `spotify.js`: PKCE login and player control. Needs Premium. The built-in Client ID only works for accounts its owner allows; use your own in Settings
- `cache.js`: song lookups (kept a week) and songs played tonight (kept 12 hours), in the browser's storage
- `app.js`: UI, song sets and switching at the end of a song

Keys and logins live only in the phone's browser storage. Never commit them.
Safari's speech recognition may use Apple's servers. In Chrome, audio stays on the phone. Transcript text goes to the Claude API. The app saves no audio or transcript.

Test: `node --test test/*.test.mjs`, plus `test/simulated.mjs` and `test/simulated-chrome.mjs` (see their headers)
