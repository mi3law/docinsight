// Tests for Google Slides support: src/engine/slides.js (the adapter from a presentation's changelog to the Docs shape
// the replay reads), the deck the analysis builds from it, copies within a presentation, the record, the anonymiser and
// the fetch layer's presentation URLs. Synthetic histories from test/helpers/slides-gen.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { slidesToDocs, orderAt, slimSlidesRaw, readingOrder } from '../src/engine/slides.js';
import { analyse, CF, ORIGIN } from '../src/engine/analyse.js';
import { buildRecordHtml, parseRecord, slimRaw } from '../src/engine/record.js';
import { anonymiseHistory } from '../src/engine/anonymise.js';
import { loadHistory, fileFromLink, docIdFromLink, tilesUrl, loadUrl, isAllowedDocsUrl, slidesExportTxtUrl } from '../src/engine/fetch.js';
import { mockDocs } from './helpers/docs-mock.js';
import { SlidesGen, DECK } from './helpers/slides-gen.js';
import { prose } from './helpers/gen.js';

// The text of each slide in presentation order: { boxes: [text, …], notes: [text, …] }, as the analysis lays it out.
const deckText = A => A.deck.slides.filter(S => !S.deleted).map(S => ({
  boxes: S.boxes.map(t => A.tabs[t].text).filter(Boolean),
  notes: S.notes.map(t => A.tabs[t].text).filter(Boolean),
}));

function twoSlides() {
  const g = new SlidesGen();
  const a = g.addSlide();
  g.type(a.title, 'Photosynthesis');
  g.type(a.body, 'Plants make sugar from light.', { per: 2 });
  g.type(a.notes, 'Say hello first');
  const b = g.addSlide();
  g.type(b.title, 'The light reactions');
  g.type(b.body, 'Water is split.');
  return { g, a, b };
}

test('typed text in title, body and notes boxes rebuilds slide by slide', () => {
  const { g } = twoSlides();
  const A = analyse(g.build());
  assert.equal(A.meta.app, 'slides');
  assert.equal(A.meta.noun, 'presentation');
  assert.equal(A.anomalies.drift, 0);
  assert.deepEqual(deckText(A), [
    { boxes: ['Photosynthesis', 'Plants make sugar from light.'], notes: ['Say hello first'] },
    { boxes: ['The light reactions', 'Water is split.'], notes: [] },
  ]);
  assert.deepEqual(A.deck.slides.map(S => [S.number, S.title]), [[1, 'Photosynthesis'], [2, 'The light reactions']]);
  assert.equal(A.bulk.length, 0);
  assert.equal(A.copies.length, 0);
  // Words on a slide are its boxes' words, notes included.
  assert.equal(A.deck.slides[0].words, 1 + 5 + 3);
  assert.deepEqual(A.deck.unknownOps, []);
});

test('titles come first, then boxes in the order the slide made them, as Google\'s text export lists them', () => {
  const g = new SlidesGen();
  const s = g.addSlide();
  // Two columns, made column by column: they read column by column, not row by row.
  const left1 = g.addBox(s.slide, { x: 10000, y: 50000 });
  const left2 = g.addBox(s.slide, { x: 10000, y: 90000 });
  const right1 = g.addBox(s.slide, { x: 200000, y: 50000 });
  g.type(right1, 'Right column').type(left2, 'Left, second').type(left1, 'Left, first').type(s.title, 'Title last typed');
  const A = analyse(g.build());
  assert.deepEqual(deckText(A)[0].boxes, ['Title last typed', 'Left, first', 'Left, second', 'Right column']);
  const sorted = [{ ph: null, z: 0, ord: 0, object: 'a' }, { ph: 15, z: 5, ord: 1, object: 'b' }].sort(readingOrder);
  assert.equal(sorted[0].object, 'b');
});

test('slide-number placeholders are left out', () => {
  const g = new SlidesGen();
  const s = g.addSlide();
  g.entry([[3, 'num1', 108, [1, 0, 0, 1, 0, 0], [55, 0, 54, 12], s.slide], [15, 'num1', null, 0, String.fromCharCode(0xe904)]]);
  g.entry([[3, 'num2', 108, [1, 0, 0, 1, 0, 0], [55, 0, 54, 12], s.slide + ':notes'], [15, 'num2', null, 0, String.fromCharCode(0xe904)]]);
  g.type(s.title, 'Hello');
  const A = analyse(g.build());
  assert.deepEqual(deckText(A), [{ boxes: ['Hello'], notes: [] }]);
  assert.equal(A.tabs.filter(t => t.text.includes(String.fromCharCode(0xe904))).length, 0);
});

test('moving a slide changes the order from that entry on', () => {
  const { g, a, b } = twoSlides();
  const before = g.log.length - 1;
  g.move(1, 0);
  const raw = g.build();
  const { deck } = slidesToDocs(raw);
  assert.deepEqual(orderAt(deck.orders, before), [a.slide, b.slide]);
  assert.deepEqual(orderAt(deck.orders, before + 1), [b.slide, a.slide]);
  assert.deepEqual(orderAt(deck.orders, -1), []);
  const A = analyse(raw);
  assert.deepEqual(A.deck.slides.map(S => S.title), ['The light reactions', 'Photosynthesis']);
});

test('deleting a slide removes its text, notes included, and keeps it as a deleted slide', () => {
  const { g, a } = twoSlides();
  g.deleteSlide(a.slide);
  const A = analyse(g.build());
  assert.equal(A.anomalies.drift, 0);
  assert.deepEqual(deckText(A), [{ boxes: ['The light reactions', 'Water is split.'], notes: [] }]);
  const gone = A.deck.slides.find(S => S.id === a.slide);
  assert.ok(gone.deleted);
  assert.equal(gone.number, null);
  assert.equal(gone.title, 'Photosynthesis', 'a deleted slide is named by its text before it went');
  assert.equal(A.deck.slides[A.deck.slides.length - 1], gone, 'deleted slides come after the others');
  // Every box of the deleted slide is empty at the end, and its text was written before it went.
  for (const t of [...gone.boxes, ...gone.notes]) assert.equal(A.tabs[t].text, '');
});

test('deleting a text box removes its text', () => {
  const g = new SlidesGen();
  const s = g.addSlide();
  const extra = g.addBox(s.slide);
  g.type(s.title, 'Keep me').type(extra, 'Delete me');
  g.deleteObjects([extra]);
  const A = analyse(g.build());
  assert.deepEqual(deckText(A), [{ boxes: ['Keep me'], notes: [] }]);
});

test('deleting and retyping inside a box rebuilds exactly', () => {
  const g = new SlidesGen();
  const s = g.addSlide();
  g.type(s.body, 'The quick brown fox');
  g.del(s.body, 4, 10);              // "The brown fox"
  g.type(s.body, 'slow ', { at: 4 });
  g.del(s.body, 0, 1);
  g.type(s.body, 't', { at: 0 });
  g.style(s.body, 0, 3);
  const A = analyse(g.build());
  assert.equal(A.anomalies.drift, 0);
  assert.equal(deckText(A)[0].boxes[0], g.text.get(s.body));
  assert.equal(g.text.get(s.body), 'the slow brown fox');
});

test('a large paste into a box is a bulk insertion', () => {
  const g = new SlidesGen();
  const s = g.addSlide();
  g.type(s.title, 'My topic');
  const big = prose(90, 11);
  g.paste(s.body, big);
  const A = analyse(g.build());
  assert.equal(A.bulk.length, 1);
  assert.equal(deckText(A)[0].boxes[1], big);
  assert.equal(A.copies.length, 0);
});

test('a duplicated slide is a copy, not new text and not a bulk insertion', () => {
  const g = new SlidesGen();
  const s = g.addSlide();
  g.type(s.title, 'Cell structure');
  g.type(s.body, prose(70, 5), { per: 4 });
  g.type(s.notes, 'Remember the diagram');
  const dup = g.duplicate(s.slide);
  g.type(dup.title, ' (2)');
  const A = analyse(g.build());
  assert.equal(A.anomalies.drift, 0);
  assert.equal(A.bulk.length, 0, 'the duplicate is not a bulk insertion');
  assert.equal(A.copies.length, 1);
  assert.equal(A.deck.slides.length, 2);
  assert.deepEqual(deckText(A)[1].boxes, ['Cell structure (2)', g.text.get(s.body)]);
  assert.deepEqual(deckText(A)[1].notes, ['Remember the diagram']);
  // The copied characters are flagged, and their origin is the entries that typed the original.
  const t = A.deck.slides[1].boxes[1];
  const ids = A.tabs[t].seq.filter(id => A.chars.del[id] > A.entries.n - 1);
  assert.ok(ids.length > 0);
  assert.ok(ids.every(id => A.chars.flag[id] & CF.COPIED));
  assert.ok(ids.every(id => A.origin[id] === ORIGIN.TYPED));
});

test('a new box holding part of another box is a copy from 20 characters, new text below that', () => {
  const long = new SlidesGen();
  let s = long.addSlide();
  long.type(s.body, 'Mitochondria are the powerhouse of the cell.', { per: 3 });
  let box = long.id();
  long.entry([[3, box, 108, [1, 0, 0, 1, 1, 1], [55, 0], s.slide], [15, box, null, 0, 'the powerhouse of the cell']]);
  let A = analyse(long.build());
  assert.equal(A.copies.length, 1);

  const short = new SlidesGen();
  s = short.addSlide();
  short.type(s.body, 'Mitochondria are the powerhouse of the cell.', { per: 3 });
  box = short.id();
  short.entry([[3, box, 108, [1, 0, 0, 1, 1, 1], [55, 0], s.slide], [15, box, null, 0, 'powerhouse']]);
  A = analyse(short.build());
  assert.equal(A.copies.length, 0);
});

test('text on layouts and masters is left out; unknown pages are taken for slides', () => {
  const g = new SlidesGen();
  g.entry([[3, 'lt1', 108, [1, 0, 0, 1, 0, 0], [55, 0, 54, 15], 'l'], [15, 'lt1', null, 0, 'Click to add title']]);
  g.entry([[3, 'nm1', 108, [1, 0, 0, 1, 0, 0], [55, 0], 'n'], [15, 'nm1', null, 0, 'Notes master text']]);
  g.entry([[3, 'x1', 108, [1, 0, 0, 1, 0, 0], [55, 0, 54, 15], 'pOld'], [15, 'x1', null, 0, 'On a slide made before the history']]);
  const A = analyse(g.build());
  assert.deepEqual(deckText(A), [{ boxes: ['On a slide made before the history'], notes: [] }]);
  assert.ok(slidesToDocs(g.build()).deck.slides[0].inferred);
});

test('unknown operation codes are counted and reported; known ones are not', () => {
  const g = new SlidesGen();
  const s = g.addSlide();
  g.type(s.title, 'Hi');
  g.entry([[45, [], [0, 'en'], []]]);
  g.entry([[99, 'something']]);
  g.entry([[99, 'again']]);
  const A = analyse(g.build());
  assert.deepEqual(A.deck.unknownOps.map(u => u.code), [99]);
  assert.ok(A.warnings.some(w => w.id === 'slides-ops'));
  assert.equal(A.opTypes['99'], 2);
});

test('a consolidated history starts from the snapshot\'s text as baseline text', () => {
  const g = new SlidesGen({ startRev: 40, snapshot: [[
    [12, 'm', 0, 2, []], [12, 'l', 0, 1, []], [12, 'p', 0, 0, []],
    [3, 'p_t', 108, [1, 0, 0, 1, 0, 0], [55, 0, 54, 15], 'p'], [15, 'p_t', null, 0, 'Old title'],
  ]] });
  g.text.set('p_t', 'Old title');
  g.type('p_t', ' and more');
  const A = analyse(g.build());
  assert.deepEqual(deckText(A), [{ boxes: ['Old title and more'], notes: [] }]);
  assert.ok(A.stats.baselineShare > 0.4 && A.stats.baselineShare < 0.6);
  // At revision 1 the snapshot's text is not the writer's and is not shown.
  const fresh = new SlidesGen({ snapshot: [[[12, 'p', 0, 0, []], [3, 'p_t', 108, [1, 0, 0, 1, 0, 0], [55, 0, 54, 15], 'p'], [15, 'p_t', null, 0, 'Theme text']]] });
  fresh.text.set('p_t', '');
  fresh.type('p_t', 'Mine', { at: 0 });
  const B = analyse(fresh.build());
  assert.deepEqual(deckText(B), [{ boxes: ['Mine'], notes: [] }]);
});

test('the record lays out the final text slide by slide and reopens', () => {
  const { g } = twoSlides();
  const raw = g.build();
  raw.changelog.push([[17, 'x', null, 0, 1, [7, 'secret-style']], raw.changelog.at(-1)[1] + 100, '101', raw.revCount + 1, 'sess1', 99]);
  raw.changelog.push([[44, 'img', null, 'my holiday photo.png'], raw.changelog.at(-1)[1] + 100, '101', raw.revCount + 2, 'sess1', 100]);
  raw.revCount += 2;
  const A = analyse(raw);
  const html = buildRecordHtml(A, { raw, context: { title: 'Biology deck', href: `https://docs.google.com/presentation/d/${DECK}/edit` }, notes: '' });
  assert.ok(html.includes('Slide 1'));
  assert.ok(html.includes('Speaker notes'));
  assert.ok(html.includes('Photosynthesis'));
  assert.ok(html.includes('Google Slides'));
  assert.ok(!html.includes('my holiday photo.png'), 'image file names are not kept');
  assert.ok(!html.includes('secret-style'), 'style values are not kept');
  const rec = parseRecord(html);
  assert.equal(rec.raw.kind, 'slides-changelog');
  assert.equal(rec.context.app, 'slides');
  const B = analyse(rec.raw);
  assert.deepEqual(deckText(B), deckText(A));
  assert.equal(slimRaw(raw).changelog.length, raw.changelog.length);
});

test('the anonymiser keeps ids and notes pages and substitutes only the text', () => {
  const { g, a } = twoSlides();
  const raw = g.build();
  const { raw: anon } = anonymiseHistory(raw);
  assert.equal(anon.kind, 'slides-changelog');
  assert.equal(anon.app, 'slides');
  const json = JSON.stringify(anon);
  assert.ok(json.includes(a.slide + ':notes'));
  assert.ok(!json.includes('Photosynthesis'));
  assert.ok(!json.includes('Sample Student'));
  const A = analyse(raw), B = analyse(anon);
  assert.equal(B.anomalies.drift, 0);
  assert.deepEqual(B.deck.slides.map(S => [S.boxes.length, S.notes.length, S.words]), A.deck.slides.map(S => [S.boxes.length, S.notes.length, S.words]));
  assert.deepEqual(deckText(B).map(s => s.boxes.map(t => t.length)), deckText(A).map(s => s.boxes.map(t => t.length)));
  // slimSlidesRaw with no text map changes no text.
  assert.deepEqual(analyse(slimSlidesRaw(raw)).deck.slides.map(S => S.title), A.deck.slides.map(S => S.title));
});

test('presentation links, URLs and the allow-list', () => {
  assert.deepEqual(fileFromLink(`https://docs.google.com/presentation/d/${DECK}/edit?usp=sharing`), { id: DECK, app: 'slides' });
  assert.deepEqual(fileFromLink(`https://docs.google.com/presentation/u/2/d/${DECK}/edit#slide=id.p`), { id: DECK, app: 'slides' });
  assert.equal(fileFromLink(`https://docs.google.com/document/d/${DECK}/edit`).app, 'docs');
  assert.equal(docIdFromLink(`https://docs.google.com/presentation/d/${DECK}/edit`), DECK);
  assert.equal(fileFromLink(`https://docs.google.com/spreadsheets/d/${DECK}/edit`), null);
  assert.equal(fileFromLink(`https://docs.google.com.evil.example/presentation/d/${DECK}/edit`), null);

  assert.ok(tilesUrl(DECK, {}, 'slides').startsWith(`https://docs.google.com/presentation/d/${DECK}/revisions/tiles`));
  assert.ok(loadUrl(DECK, 1, 9, {}, 'slides').startsWith(`https://docs.google.com/presentation/d/${DECK}/revisions/load`));
  assert.ok(isAllowedDocsUrl(tilesUrl(DECK, {}, 'slides'), DECK, 'slides'));
  assert.ok(isAllowedDocsUrl(loadUrl(DECK, 1, 9, {}, 'slides'), DECK, 'slides'));
  assert.ok(isAllowedDocsUrl(slidesExportTxtUrl(DECK), DECK, 'slides'));
  assert.ok(!isAllowedDocsUrl(tilesUrl(DECK, {}, 'slides'), DECK, 'docs'), 'a Docs check does not admit the presentation path');
  assert.ok(!isAllowedDocsUrl(tilesUrl(DECK), DECK, 'slides'), 'a Slides check does not admit the document path');
  assert.ok(!isAllowedDocsUrl(`https://docs.google.com/presentation/d/${DECK}/edit`, DECK, 'slides'));
});

test('loadHistory reads a presentation from the presentation endpoints and keeps its first snapshot', async () => {
  const m = mockDocs({ revisions: 5 });
  const raw = await loadHistory({ fetchText: m.fetchText, docId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg', app: 'slides' });
  assert.equal(raw.kind, 'slides-changelog');
  assert.equal(raw.app, 'slides');
  assert.ok(m.calls.every(c => c.path.startsWith('/presentation/d/')));
  assert.equal(raw.changelog.length, 5);
});

test('undoing a slide deletion brings the text back as an internal move, not a bulk insertion', () => {
  const g = new SlidesGen();
  const s = g.addSlide();
  const body = prose(80, 4);
  g.type(s.title, 'Title here');
  g.type(s.body, body, { per: 5 });
  g.deleteSlide(s.slide);
  // Undo: the same page and objects come back with their text, in one save.
  g.entry([
    [12, s.slide, 0, 0, [1, 'simple-light-2']],
    [3, s.title, 108, [2.84, 0, 0, 0.19, 12468, 17801], [55, 0, 54, 15], s.slide],
    [3, s.body, 108, [2.84, 0, 0, 1.13, 12468, 46099], [55, 0, 54, 1], s.slide],
    [15, s.title, null, 0, 'Title here'], [15, s.body, null, 0, body],
  ], { gap: 3000 });
  const A = analyse(g.build());
  assert.equal(A.anomalies.drift, 0);
  assert.equal(A.bulk.length, 0);
  assert.equal(A.moves.length, 1);
  assert.deepEqual(deckText(A), [{ boxes: ['Title here', body], notes: [] }]);
});

test('a live presentation\'s model rebuilds to the text of Google\'s own export', async () => {
  const { readFileSync } = await import('node:fs');
  const { compareTexts } = await import('../src/engine/plaintext.js');
  const rec = JSON.parse(readFileSync(new URL('./fixtures/slides/live-model-1.json', import.meta.url), 'utf8'));
  const A = analyse(rec.raw);
  assert.equal(A.anomalies.drift, 0);
  assert.deepEqual(A.deck.unknownOps, []);
  assert.equal(A.deck.slides.length, 5);
  assert.ok(A.deck.slides.every(S => S.title));
  // The export prints slide numbers on lines of their own; DocInsight leaves them out.
  const drop = s => s.split('\n').filter(l => !/^\s*\d{1,3}\s*$/.test(l)).join('\n');
  const text = A.deck.slides.map(S => S.boxes.map(t => A.tabs[t].text.replace(/\n+$/, '')).filter(Boolean).join('\n')).join('\n\n');
  const res = compareTexts(drop(text), drop(rec.exports.slides), null);
  assert.ok(res.exact || res.loose, `differs at ${res.firstDiff && res.firstDiff.at}`);
});
