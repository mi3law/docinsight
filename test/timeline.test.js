// The timeline's vertical lines: where a new session starts, which of those start a new day, and the day labels.
// Times are built in the local time zone, as the timeline reads them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionBoundaries as boundaries, dayLabel } from '../src/engine/analyse.js';

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();   // December 2026

// One bar per session (the coarsest zoom level), each session one entry.
function oneBarEach(starts) {
  const sessions = starts.map((t0, i) => ({ a: i, b: i, t0, t1: t0 }));
  const sessionOf = Int32Array.from(starts.map((_, i) => i));
  const bars = starts.map((_, i) => ({ a: i, b: i }));
  return { bars, sessionOf, sessions };
}

test('a new session on the same day is a session line, on a later day a day line', () => {
  const { bars, sessionOf, sessions } = oneBarEach([at(8, 9), at(8, 14), at(9, 10), at(11, 16)]);
  assert.deepEqual(boundaries(bars, sessionOf, sessions), [
    { i: 1, day: false, t: at(8, 14) },
    { i: 2, day: true, t: at(9, 10) },
    { i: 3, day: true, t: at(11, 16) },
  ]);
});

test('bars inside one session have no line between them', () => {
  const sessions = [{ a: 0, b: 2, t0: at(8, 9), t1: at(8, 9, 3) }, { a: 3, b: 4, t0: at(9, 9), t1: at(9, 9, 1) }];
  const sessionOf = Int32Array.from([0, 0, 0, 1, 1]);
  const bars = [{ a: 0, b: 0 }, { a: 1, b: 2 }, { a: 3, b: 3 }, { a: 4, b: 4 }];
  assert.deepEqual(boundaries(bars, sessionOf, sessions), [{ i: 2, day: true, t: at(9, 9) }]);
});

test('a session that runs past midnight belongs to the day it starts', () => {
  // Monday 23:50 to Tuesday 00:10, then Tuesday 00:30 and Tuesday afternoon.
  const sessions = [{ t0: at(7, 23, 50), t1: at(8, 0, 10) }, { t0: at(8, 0, 30), t1: at(8, 1) }, { t0: at(8, 15), t1: at(8, 16) }];
  const sessionOf = Int32Array.from([0, 0, 1, 2]);
  const bars = [{ a: 0, b: 0 }, { a: 1, b: 1 }, { a: 2, b: 2 }, { a: 3, b: 3 }];
  assert.deepEqual(boundaries(bars, sessionOf, sessions).map(b => [b.i, b.day]), [[2, true], [3, false]]);
});

test('a single bar or one session has no lines', () => {
  assert.deepEqual(boundaries([{ a: 0, b: 0 }], Int32Array.from([0]), [{ t0: at(8, 9) }]), []);
  assert.deepEqual(boundaries([], new Int32Array(0), []), []);
});

test('dayLabel shortens to fit, then gives up', () => {
  const t = at(8, 9);   // Tuesday 8 December 2026
  assert.equal(dayLabel(t, 200), 'Tue 8 Dec');
  assert.equal(dayLabel(t, 40), '8 Dec');
  assert.equal(dayLabel(t, 10), '8');
  assert.equal(dayLabel(at(28, 9), 10), '');
});
