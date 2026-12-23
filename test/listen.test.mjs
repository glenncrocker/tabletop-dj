import test from 'node:test';
import assert from 'node:assert/strict';
import { clean, prepare } from '../listen-on-phone.js';
test('drops noise phrases and loops, keeps talk', () => {
  for (const t of [' you', '[Music]', '(laughing) Thank you.', '♪ ♪', 'go go go go go go go go go go']) assert.equal(clean(t), '', t);
  assert.equal(clean(' [BLANK_AUDIO] I trade you two sheep.'), 'I trade you two sheep.');
});
test('resamples to 16 kHz and turns quiet speech up', () => {
  const y = prepare(Float32Array.from({ length: 48000 }, (_, i) => 0.05 * Math.sin((i * 2 * Math.PI * 440) / 48000)), 48000);
  assert.equal(y.length, 16000);
  assert.ok(Math.max(...y) > 0.85 && Math.max(...y) <= 0.91);
  let up = 0; for (let i = 1; i < y.length; i++) if (y[i - 1] < 0 && y[i] >= 0) up++;
  assert.ok(Math.abs(up - 440) <= 1);
});
