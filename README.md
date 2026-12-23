# Tabletop DJ

Listens to board game night through an iPhone's Safari tab, works out the topic, and plays matching songs on Spotify. Static page, no server.

- `listen.js`: browser speech recognition, short sessions back to back
- `brain.js`: Claude Haiku spots topic changes, Claude Sonnet suggests songs, and `matches` checks each against Spotify search. Spotify results are never sent to Claude
- `spotify.js`: PKCE login and player control. Needs Premium. The built-in Client ID only works for accounts its owner allows; use your own in Settings
- `app.js`: UI, song sets and switching at the end of a song

Keys and logins live only in the phone's browser storage. Never commit them.
Speech recognition may use Apple's servers. Transcript text goes to the Claude API. The app saves no audio or transcript.

Test: `node --test test/*.test.mjs`, plus `test/simulated.mjs` (see its header)
