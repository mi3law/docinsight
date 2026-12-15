// Tests for streaming voice typing (analyse.js, findDictation; replay.js, isRewrite) and for sizes counted from what an
// entry left behind rather than everything it wrote. Synthetic histories only (test/helpers/gen.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyse, KIND, ORIGIN } from '../src/engine/analyse.js';
import { buildRecordHtml } from '../src/engine/record.js';
import { isRewrite, wordOverlap } from '../src/engine/replay.js';
import { DocGen, prose } from './helpers/gen.js';

const ind = (A, id) => A.indicators.find(x => x.id === id);
const RUBRIC = '\n\nRubric: completion, detail and reference, sincerity, creativity and voice. Each criterion is worth ten points.';

// A teacher's handout, then the student dictating `phrases` above it, one pause between phrases.
function dictated(phrases, opts = {}) {
  const g = new DocGen({ seed: 11 });
  g.as('202').insertRaw('Reflection essay' + RUBRIC, 0).as('101');
  g.wait(60000);
  g.cur = 'Reflection essay'.length;
  g.type('\n\n', { gapMs: 300 });
  for (const p of phrases) { g.dictate(p + ' ', opts); g.wait(2500); }
  return g;
}
const phrasesOf = (n, words, seed) => Array.from({ length: n }, (_, i) => prose(words, seed + i).replace(/\.$/, '') + '.');

test('isRewrite: a longer or corrected guess is a rewrite; a fixed typo or another word is not', () => {
  assert.ok(isRewrite('At the beginning of', 'At the beginning of this semester'));
  assert.ok(isRewrite('choosing a courier is not', 'choosing a career is not just about'));
  assert.ok(!isRewrite('teh', 'the'));
  assert.ok(!isRewrite('o', 'l'));
  assert.ok(!isRewrite('the quick brown fox', 'a completely different sentence'));
  assert.ok(!isRewrite('a long sentence that was here before', 'a long'));   // shrank
  assert.equal(wordOverlap('a b c d', 'a x b c d'), 1);
});

test('streaming dictation is one dictated passage per phrase, not a pile of bulk insertions', () => {
  const phrases = phrasesOf(6, 45, 20);
  const A = analyse(dictated(phrases).build(), {}, { teacherUid: '202' });
  assert.equal(A.bulk.length, 0, 'no bulk insertions');
  assert.equal(A.dictation.length, 6);
  assert.equal(A.stats.dictationPassages, 6);
  for (let i = 0; i < 6; i++) {
    assert.equal(A.dictation[i].text, phrases[i] + ' ');
    assert.ok(A.dictation[i].versions >= 10);
    assert.equal(A.kind[A.dictation[i].entry], KIND.DICTATED);
  }
  // Every version but the last is left out of the totals: written ≈ final, nothing "deleted".
  assert.equal(A.stats.deleted, 0);
  assert.ok(A.stats.editRatio < 1.05, 'edit ratio ' + A.stats.editRatio);
  assert.ok(A.stats.dictatedShare > 0.8);
  assert.equal(A.stats.dictated, phrases.join(' ').length + 1);
  assert.equal(ind(A, 'dictation').status, 'look');
  assert.equal(ind(A, 'bulk').status, 'ok');
  assert.equal(ind(A, 'labels').values.find(v => v.label === 'Dictation-like').value, 'yes');
  assert.ok(A.summaryPoints.some(p => /6 passages were dictated/.test(p)));
  assert.ok(Number.isFinite(A.stats.dictationWpm));
  // The final text is coloured as dictated, and the timeline adds up to what was kept.
  const text = A.tabs[0].text;
  const start = text.indexOf(phrases[0]);
  assert.ok(start > 0);
  const ids = [...A.tabs[0].seq].filter(id => A.chars.del[id] > A.entries.n - 1);
  assert.equal(A.origin[ids[start]], ORIGIN.DICTATED);
  const addedByDictation = A.dictation.reduce((s, d) => s + d.chars, 0);
  let barSum = 0;
  for (let i = 0; i < A.entries.n; i++) if (A.kind[i] === KIND.DICTATED) barSum += A.added[i];
  assert.equal(barSum, addedByDictation);
});

test('several guesses saved in one entry, and new-before-old order, are recognised too', () => {
  const phrases = phrasesOf(3, 60, 40);
  for (const opts of [{ perEntry: 4 }, { order: 'ins-first' }, { perEntry: 3, order: 'ins-first', mishear: { the: 'thee', student: 'stew dent' } }]) {
    const A = analyse(dictated(phrases, opts).build(), {}, { teacherUid: '202' });
    assert.equal(A.dictation.length, 3, JSON.stringify(opts));
    assert.equal(A.bulk.length, 0, JSON.stringify(opts));
    assert.equal(A.dictation[2].text, phrases[2] + ' ');
  }
});

test('one entry holding a whole short phrase, refined in place, is a dictated passage', () => {
  const p = prose(14, 70).replace(/\.$/, '') + '.';
  const A = analyse(dictated([p], { perEntry: 50, wordsPerUpdate: 2 }).build(), {}, { teacherUid: '202' });
  assert.equal(A.dictation.length, 1);
  assert.equal(A.dictation[0].entries, 1);
  assert.equal(A.dictation[0].text, p + ' ');
});

test('the record quotes each dictated passage without running into the text after it', () => {
  const phrases = phrasesOf(2, 40, 50);
  const raw = dictated(phrases).build();
  const A = analyse(raw, {}, { teacherUid: '202' });
  const html = buildRecordHtml(A, { raw, context: { title: 'T' }, includeData: false });
  assert.match(html, /<h2>Dictated passages<\/h2>/);
  const spans = [...html.matchAll(/<span class="ins">([\s\S]*?)<\/span>/g)].map(m => m[1]);
  assert.equal(spans.length, 2);
  for (const s of spans) assert.ok(!/Rubric/.test(s), 'highlight overran into the handout: ' + s.slice(-80));
  assert.ok(spans[1].startsWith(phrases[1].slice(0, 30)));
  assert.match(html, /Characters dictated/);
});

test('a bulk entry is sized by what it left, and quoted only for that', () => {
  // One entry writes a long draft, deletes it, and leaves a short line: not a bulk insertion.
  const g = new DocGen({ seed: 3 });
  g.as('202').insertRaw('Handout' + RUBRIC, 0).as('101').wait(60000);
  g.cur = 'Handout'.length;
  const draft = '\n' + prose(80, 4), keep = '\nA short line I kept, about forty-five characters.';
  g.wait(1000);
  g.body = g.body.slice(0, g.cur) + keep + g.body.slice(g.cur);
  g.push({ ty: 'mlti', mts: [{ ty: 'is', ibi: g.cur + 1, s: draft }, { ty: 'ds', si: g.cur + 1, ei: g.cur + draft.length }, { ty: 'is', ibi: g.cur + 1, s: keep }] });
  g.cur += keep.length;
  g.paste('\n' + prose(60, 9));
  const raw = g.build();
  const A = analyse(raw, {}, { teacherUid: '202' });
  assert.equal(A.bulk.length, 1, 'only the real paste is a bulk insertion');
  assert.equal(A.entries.keep[1], keep.length);
  assert.equal(A.entries.selfDel[1], draft.length);
  assert.equal(A.chunks.length, 1);
  assert.equal(A.chunks[0].chars, keep.length);
  const html = buildRecordHtml(A, { raw, context: { title: 'T' }, includeData: false });
  const span = html.match(/<span class="ins">([\s\S]*?)<\/span>/)[1];
  assert.ok(!/Rubric/.test(span) && !/A short line/.test(span), 'the paste is quoted alone');
});

test('not dictation: a paste replaced by a corrected paste, typing with fixed typos, a person typing', () => {
  // The student's paste-then-repaste: the second deletes the first and writes nearly the same text.
  const g = new DocGen({ seed: 5 });
  g.type('Title\n', { gapMs: 200 });
  const para = prose(90, 6);
  const at = g.cur;
  g.paste(para);
  g.wait(4000).deleteRange(at, at + para.length - 1);
  g.paste(para.replace(/the/, 'teh'), at);
  let A = analyse(g.build(), {}, {});
  assert.equal(A.dictation.length, 0);
  assert.equal(A.bulk.length, 2);

  // Typing saved five characters to an entry, with typos fixed inside entries.
  const t = new DocGen({ seed: 6 });
  const words = prose(300, 7);
  for (let i = 0; i < words.length; i += 5) {
    t.wait(900);
    const s = words.slice(i, i + 5);
    if (i % 25 === 0 && s.length === 5) {
      const v = t.cur;
      t.body = t.body.slice(0, v) + s + t.body.slice(v);
      t.push({ ty: 'mlti', mts: [{ ty: 'is', ibi: v + 1, s: s.slice(0, 3) + 'x' }, { ty: 'ds', si: v + 4, ei: v + 4 }, { ty: 'is', ibi: v + 4, s: s.slice(3) }] });
      t.cur = v + 5;
    } else t.insertRaw(s);
  }
  A = analyse(t.build(), {}, {});
  assert.equal(A.dictation.length, 0);
  assert.equal(ind(A, 'dictation').status, 'ok');
});
