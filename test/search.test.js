// Tests for src/engine/search.js: find in every version. The sweep is checked against brute force: the text rebuilt after
// every entry (textAt) and searched directly, on synthetic histories full of typing, backspaces, edits in the middle,
// pastes, moves, restores, dictation-like rewrites and tabs. All text is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { searchHistory, idsAt, foldQuery, foldTable, MIN_QUERY } from '../src/engine/search.js';
import { analyse, ORIGIN } from '../src/engine/analyse.js';
import { textAt } from '../src/engine/replay.js';
import { DEFAULTS } from '../src/engine/settings.js';
import { DocGen, prose, mulberry32 } from './helpers/gen.js';
import { sampleHistory } from './helpers/samples.js';

const run = g => analyse(g.build(), DEFAULTS, {});

// Brute force: after each entry k (from -1, the start), the visible index of every match in each tab.
function brute(A, q) {
  const F = foldTable(), P = foldQuery(q), out = [];
  for (let k = -1; k < A.entries.n; k++) {
    const at = [];
    A.tabs.forEach((t, ti) => {
      const s = textAt(A.chars, t.seq, k);
      for (let o = 0; o + P.length <= s.length; o++) {
        let j = 0;
        while (j < P.length && F[s.charCodeAt(o + j)] === P[j]) j++;
        if (j === P.length) at.push(ti + ':' + o);
      }
    });
    out.push(at.sort().join(' '));
  }
  return out;
}

// The same from the search's passages: each passage standing after entry k, at its visible index then.
function fromSearch(A, res) {
  const out = [];
  const { ins, del } = A.chars;
  for (let k = -1; k < A.entries.n; k++) {
    const at = [];
    for (const p of res.passages) {
      const ids = idsAt(p, k);
      if (!ids) continue;
      const seq = A.tabs[p.tab].seq;
      let v = 0;
      for (let i = 0; seq[i] !== ids[0]; i++) if (ins[seq[i]] <= k && del[seq[i]] > k) v++;
      at.push(p.tab + ':' + v);
    }
    out.push(at.sort().join(' '));
  }
  return out;
}

function same(A, q) {
  const res = searchHistory(A, q);
  const want = brute(A, q), got = fromSearch(A, res);
  for (let i = 0; i < want.length; i++) assert.equal(got[i], want[i], `query "${q}" after entry ${i - 1}`);
  return res;
}

// A random history over a small alphabet, so matches overlap, break and come back often.
function randomHistory(seed) {
  const r = mulberry32(seed);
  const g = new DocGen({ seed });
  const pick = s => s[Math.floor(r() * s.length)];
  const word = () => Array.from({ length: 1 + Math.floor(r() * 4) }, () => pick('abab cat ')).join('');
  if (seed % 3 === 0) g.withSnapshot('a cat sat on a mat. abba ' + word());
  for (let step = 0; step < 140; step++) {
    const len = g.body.length, x = r();
    g.wait(200 + Math.floor(r() * 3000));
    if (x < 0.4 || len < 4) { g.cur = Math.floor(r() * (len + 1)); g.type(word(), { per: 1 + Math.floor(r() * 3) }); }
    else if (x < 0.55) { if (g.cur > 0) g.backspace(1 + Math.floor(r() * Math.min(3, g.cur))); }
    else if (x < 0.7) { const s = Math.floor(r() * len); g.deleteRange(s, Math.min(len - 1, s + Math.floor(r() * 6))); }
    else if (x < 0.78) g.paste(word() + ' cat ' + word(), Math.floor(r() * (len + 1)));
    else if (x < 0.84 && len > 8) { const s = Math.floor(r() * (len - 4)), e = s + 1 + Math.floor(r() * 3); g.move(s, e, Math.floor(r() * (len - (e - s + 1)))); }
    else if (x < 0.9) {
      // Dictation-like: the phrase so far deleted and a longer one written in its place, in one entry.
      const at = Math.floor(r() * (len + 1));
      const a = word(), b = a + word();
      g.insertRaw(a, at);
      g.wait(400);
      g.body = g.body.slice(0, at) + b + g.body.slice(at + a.length);
      g.cur = at + b.length;
      g.push(g.wrap({ ty: 'mlti', mts: [{ ty: 'ds', si: at + 1, ei: at + a.length }, { ty: 'is', ibi: at + 1, s: b }] }));
    } else if (x < 0.93 && seed % 2 === 0 && g.tab === 't.0') g.restore(g.body.slice(0, Math.floor(len / 2)) + ' cat');
    else if (x < 0.97) { if (g.tab === 't.0' && !g.text.has('t.two')) g.addTab('t.two', 'Two'); else g.inTab(g.tab === 't.0' ? 't.two' : 't.0'); }
    else { const s = Math.floor(r() * (len - 1)); g.acceptInPlace(s, Math.min(len - 1, s + 2)); }
  }
  return g;
}

test('every match after every entry, as brute force finds it, on random histories', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const A = run(randomHistory(seed));
    assert.equal(A.anomalies.drift, 0, `seed ${seed} rebuilt cleanly`);
    for (const q of ['ab', 'ba', 'cat', 'a c', 'abab', 'b c', 'at a']) same(A, q);
  }
});

test('the sample essay: every query agrees with brute force', () => {
  const A = analyse(sampleHistory(), DEFAULTS, { teacherUid: '202' });
  for (const q of ['the', 'student', '[your name]', 'main argument', 'check this', 'evidence that', 'ideas:']) same(A, q);
});

test('text pasted and then deleted is found, with when it came, how, and when it went', () => {
  const g = new DocGen().type('My essay about rivers. ');
  const at = g.body.length;
  g.paste('As an AI language model, I cannot write your essay for you, but here is an outline of the main causes and effects of floods, with the evidence you could use for each part. ');
  const pasted = g.log.length - 1;
  g.wait(60000).deleteRange(at, g.body.length - 1);
  const gone = g.log.length - 1;
  g.type('Rivers flood in spring.');
  const A = run(g);
  const res = searchHistory(A, 'as an ai');
  assert.equal(res.passages.length, 1);
  const p = res.passages[0];
  assert.equal(p.start, pasted);
  assert.deepEqual(p.spans.map(s => s.slice(0, 2)), [[pasted, gone]]);
  assert.equal(p.inFinal, false);
  assert.equal(p.origin, ORIGIN.BULK);
  assert.equal(p.text, 'As an AI');
  assert.equal(p.before, 'My essay about rivers. ');
  assert.ok(p.after.startsWith(' language model'));
  assert.equal(res.removed, 1);
  assert.equal(res.inFinal, 0);
  // And it is not in the text today.
  assert.equal(A.tabs[0].text.includes('AI'), false);
});

test('a word typed, broken by an insertion and mended again is one passage with two spans', () => {
  const g = new DocGen().type('the cat sat');
  const typed = g.log.length - 1;
  g.cur = 4;
  g.type('big ');
  const broken = g.log.length - 4;            // the first of the four entries typing "big "
  g.backspace(4);
  const mended = g.log.length - 1;
  const A = run(g);
  const res = same(A, 'the cat');
  assert.equal(res.passages.length, 1);
  const p = res.passages[0];
  assert.deepEqual(p.spans.map(s => s.slice(0, 2)), [[typed - 4, broken], [mended, 0x7fffffff]]);
  assert.deepEqual(p.appeared, [typed - 4, mended]);
  assert.equal(p.inFinal, true);
  assert.equal(p.origin, ORIGIN.TYPED);
});

test('text rewritten in place by streaming dictation or a restore stays one passage', () => {
  // Dictation: each entry deletes the phrase so far and writes the longer one in its place.
  const g = new DocGen().type('Notes: ');
  const at = g.body.length;
  const phrases = ['the', 'the shortlist', 'the shortlist of', 'the shortlist of careers'];
  g.insertRaw(phrases[0], at);
  const said = g.log.length - 1;
  for (let i = 1; i < phrases.length; i++) {
    g.wait(400);
    g.body = g.body.slice(0, at) + phrases[i];
    g.cur = g.body.length;
    g.push({ ty: 'mlti', mts: [{ ty: 'ds', si: at + 1, ei: at + phrases[i - 1].length }, { ty: 'is', ibi: at + 1, s: phrases[i] }] });
  }
  g.type(' and more.');
  g.restore(g.body);
  const A = run(g);
  for (const q of ['the', 'shortlist', 'careers', 'notes']) {
    const res = same(A, q);
    assert.equal(res.passages.length, 1, q);
    assert.equal(res.passages[0].appeared.length, 1, q);
    assert.equal(res.passages[0].inFinal, true, q);
  }
  assert.equal(searchHistory(A, 'the').passages[0].start, said);
  assert.ok(searchHistory(A, 'the').passages[0].spans.length >= 5);
});

test('case, curly quotes, special spaces and line breaks are matched loosely; short queries search nothing', () => {
  const g = new DocGen().type('Don’t stop.\nThe “end” now');
  const A = run(g);
  assert.equal(searchHistory(A, "don't").passages.length, 1);
  assert.equal(searchHistory(A, 'STOP. the').passages.length, 1);
  assert.equal(searchHistory(A, '"end" now').passages.length, 1);
  assert.equal(searchHistory(A, '  stop  ').passages.length, 1, 'the query is trimmed');
  assert.equal(searchHistory(A, 't').passages.length, 0);
  assert.equal(foldQuery('x'.repeat(MIN_QUERY - 1)), null);
  assert.equal(searchHistory(A, '').passages.length, 0);
});

test('baseline text counts from the start of the history', () => {
  const g = new DocGen().withSnapshot('Copied text from a template. ');
  g.type('My own words.');
  const A = run(g);
  const res = searchHistory(A, 'template');
  assert.equal(res.passages.length, 1);
  assert.equal(res.passages[0].start, -1);
  assert.equal(res.passages[0].author, -1);
  assert.equal(res.passages[0].origin, ORIGIN.BASELINE);
});

test('passages come in the order they appeared, in every tab, and stop at the limit', () => {
  const g = new DocGen().type('cat one. ');
  g.addTab('t.two', 'Two').type('cat two. ');
  g.inTab('t.0').type('cat three. ');
  const A = run(g);
  const res = searchHistory(A, 'cat');
  assert.deepEqual(res.passages.map(p => p.after.slice(0, 4)), [' one', ' two', ' thr']);
  assert.deepEqual(res.passages.map(p => p.tab), [0, 1, 0]);
  const some = searchHistory(A, 'cat', { max: 2 });
  assert.equal(some.passages.length, 2);
  assert.equal(some.truncated, true);
});

test('a long history searches quickly', () => {
  const g = new DocGen({ seed: 11 });
  for (let i = 0; i < 40; i++) {
    g.type(prose(150, i) + '\n', { per: 1 });
    if (i % 5 === 0) { g.cur = Math.floor(g.body.length / 2); g.paste(prose(60, 100 + i) + ' '); g.cur = g.body.length; }
    if (i % 7 === 0) g.deleteRange(10, 400);
  }
  const A = run(g);
  assert.ok(A.entries.n > 30000, `${A.entries.n} entries`);
  const t0 = Date.now();
  const res = searchHistory(A, 'student');
  const ms = Date.now() - t0;
  assert.ok(res.passages.length > 10);
  assert.ok(ms < 3000, `took ${ms} ms`);
});
