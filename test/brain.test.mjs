import test from 'node:test';
import assert from 'node:assert/strict';
import { Transcript, matches, parseReply, songsRequest, realQuote, blocked } from '../brain.js';

test('transcript forgets after two minutes', () => {
  const t = new Transcript();
  t.add('old words', 0); t.add('new words here', 121000);
  assert.equal(t.recent(121000), 'new words here');
  assert.equal(t.wordsSince(1), 3);
});
const track = (name, ...artists) => ({ name, artists: artists.map((name) => ({ name })) });
test('accepts the right song despite remasters, accents and "The"', () => {
  assert.ok(matches({ title: 'Come Sail Away', artist: 'Styx' }, track('Come Sail Away - Remastered', 'Styx')));
  assert.ok(matches({ title: 'Déjà Vu', artist: 'Beyoncé' }, track('Deja Vu (feat. JAY-Z)', 'Beyonce', 'JAY-Z')));
  assert.ok(matches({ title: 'Help!', artist: 'Beatles' }, track('Help!', 'The Beatles')));
});
test('rejects covers and different songs', () => {
  assert.ok(!matches({ title: 'Thriller', artist: 'Michael Jackson' }, track('Thriller', 'Kidz Band')));
  assert.ok(!matches({ title: 'Thriller', artist: 'Michael Jackson' }, track('Bad', 'Michael Jackson')));
});
test('reply skips thinking blocks and refuses unfinished answers', () => {
  const content = [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"change":true}' }];
  assert.equal(parseReply({ stop_reason: 'end_turn', content }).change, true);
  assert.throws(() => parseReply({ stop_reason: 'refusal', content: [] }));
});
test('song request carries taste and what was already suggested', () => {
  const m = songsRequest('pirates', '', { taste: 'no country', avoid: ['A - B'], ready: ['C - D'] }).messages[0].content;
  assert.match(m, /no country/); assert.match(m, /A - B/); assert.match(m, /C - D/); assert.doesNotMatch(m, /<transcript>/);
});
test('keeps quotes that were heard, drops invented or partial-word ones', () => {
  const t = "we should rob the train\nI've got two sheep";
  assert.equal(realQuote('"We should rob the train,"', t), 'We should rob the train,');
  assert.equal(realQuote('rob the train I’ve got', t), 'rob the train I’ve got');
  assert.equal(realQuote('rob the bank', t), '');
  assert.equal(realQuote('rob the tr', t), '');
  assert.equal(realQuote('', t), '');
});
test('never-play list blocks artists and exact titles, not lookalikes', () => {
  const t = (name, ...artists) => ({ name, artists });
  assert.ok(blocked(t('Santa Claus Is Comin To Town - Live', 'Bruce Springsteen'), ['bruce springsteen']));
  assert.ok(blocked(t('Duet', 'Someone', 'Bruce Springsteen'), ['no Springsteen']));
  assert.ok(blocked(t('Last Christmas - Remastered', 'Wham!'), ['Last Christmas']));
  assert.ok(blocked({ name: 'Halo', artist: 'Beyoncé' }, ['beyonce']));
  assert.ok(!blocked(t('Take Me Home, Country Roads', 'John Denver'), ['country']));
  assert.ok(!blocked(t('Crazy Train', 'Ozzy Osbourne'), ['Train']));
  assert.ok(!blocked(t('Crazy', 'Strainer'), ['Train', '', 'sad songs']));
});
