// The analysis: replays the history, sorts every entry into a kind (typed, chunk, bulk insertion, baseline, Gemini,
// suggestion, restore), finds the writer and the teacher, and computes sessions, steps, the summary statistics, the data
// warnings and the indicators. Pure: no DOM, no network, so it runs in a Web Worker and under node:test alike.

import { replay, textAt, NONE, CF, EF, isRewrite } from './replay.js';
import { normalizeSettings, changedSettings } from './settings.js';
import { countWords, median, sum } from './stats.js';
import { runIndicators } from './indicators.js';
import { findPlaceholders } from './placeholders.js';
import { slidesToDocs, readingOrder, isTitleBox } from './slides.js';

export const ENGINE_VERSION = 1;

// Entry kinds. Dictated came later, so it has the last number; the timelines list their own stacking order.
export const KIND = Object.freeze({ TYPED: 0, CHUNK: 1, BULK: 2, BASELINE: 3, GEMINI: 4, SUGGESTION: 5, RESTORED: 6, DELETE: 7, STYLE: 8, NONE: 9, DICTATED: 10 });
export const KIND_NAMES = ['typed', 'chunk', 'bulk insertion', 'baseline text', 'Gemini insertion', 'suggestion', 'restored version', 'deletion', 'formatting only', 'other', 'dictated'];
// Character origins (what the origin view colours).
export const ORIGIN = Object.freeze({ TYPED: 0, CHUNK: 1, BULK: 2, BASELINE: 3, GEMINI: 4, SUGGESTION: 5, RESTORED: 6, DICTATED: 7 });
export const ORIGIN_NAMES = ['typed', 'chunk', 'bulk insertion', 'baseline text', 'Gemini insertion', 'suggestion', 'restored version', 'dictated'];

// Streaming voice typing writes a phrase, then replaces it with a longer or corrected version as the recogniser refines
// its guess, over and over until the speaker pauses. These bound what counts as one such passage.
export const DICTATION = Object.freeze({
  linkGapMs: 30000,     // at most this long between one version of a phrase and the next
  minUpdates: 3,        // versions written, the first included
  maxCharsPerSec: 40,   // growth faster than any speech is not dictation
  minGrowth: 20,        // characters the passage grows by from its first version (and at least a quarter)
});

export const LEVELS = ['session', 'minute', 'burst', 'entry'];
export const MAX_BARS = 300;
export const BIG_HISTORY = 100000;

const firstLine = s => { const l = String(s).replace(/[\u0003\u0010-\u001c]/g, ' ').trim().split(/\n/)[0].trim(); return l.length > 140 ? l.slice(0, 137) + '…' : l; };

// raw: from loadHistory (kind 'docs-changelog' or 'slides-changelog') or a coarse Drive-revisions history (kind 'coarse').
// context: { teacherUid, title, timeZone, references }
export function analyse(raw, settingsIn = {}, context = {}) {
  const settings = normalizeSettings(settingsIn);
  // A presentation: each text box becomes a tab of a Docs-shaped history, and the deck keeps which slide it is on.
  const conv = raw.kind === 'slides-changelog' ? slidesToDocs(raw) : null;
  const app = conv ? 'slides' : 'docs';
  const r = replay(conv ? conv.docs : raw, settings);
  const E = r.entries;
  const n = E.n;
  const coarse = raw.kind === 'coarse';

  // Authors.
  const userMap = raw.userMap || {};
  const teacherKey = context.teacherUid != null ? String(context.teacherUid) : null;
  const users = r.users.map((key, i) => ({
    key, name: (userMap[key] && userMap[key].name) || (key ? 'Account ' + (i + 1) : 'Unknown account'),
    color: (userMap[key] && userMap[key].color) || '', ins: 0, del: 0, entries: 0, role: 'other',
  }));
  for (let i = 0; i < n; i++) { const u = users[E.uid[i]]; u.ins += E.insNew[i]; u.del += E.del[i]; u.entries++; }
  const teacher = teacherKey != null ? users.findIndex(u => u.key === teacherKey) : -1;
  let writer = -1;
  users.forEach((u, i) => { if (i !== teacher && (writer < 0 || u.ins > users[writer].ins)) writer = i; });
  if (writer < 0 && users.length) writer = 0;
  users.forEach((u, i) => { u.role = i === writer ? 'writer' : i === teacher ? 'teacher' : 'other'; });

  // The text each entry left behind (what it wrote minus what it took back itself), for the entries big enough to list
  // and those that rewrote a phrase.
  const C = r.chars;
  const keptText = keptTexts(E, C, r.tabs, i => E.keep[i] >= settings.chunkChars || E.rewrites[i] > 0);

  // Entry kinds. Sizes are what the entry left behind: a voice-typing entry may write a phrase five times over.
  const kind = new Uint8Array(n);
  let writerFirst = -1;
  for (let i = 0; i < n; i++) if (E.uid[i] === writer && E.insNew[i] > 0) { writerFirst = i; break; }
  for (let i = 0; i < n; i++) {
    const f = E.flags[i], ins = E.insNew[i], kept = E.keep[i];
    let k;
    if (f & EF.RESTORE) k = KIND.RESTORED;
    else if (ins > 0) {
      const words = kept >= settings.chunkChars ? countWords(keptText.get(i) || '') : 0;
      if ((E.rev[i] === 1 && kept >= settings.chunkChars) || (E.uid[i] !== writer && (writerFirst < 0 || i < writerFirst) && kept >= settings.chunkChars)) k = KIND.BASELINE;
      else if (f & EF.GEMINI) k = KIND.GEMINI;
      else if (f & EF.SUGGEST) k = KIND.SUGGESTION;
      else if (kept >= settings.bulkChars && words >= settings.bulkWords) k = KIND.BULK;
      else if (kept >= settings.chunkChars) k = KIND.CHUNK;
      else k = KIND.TYPED;
    } else if (E.del[i] > 0) k = KIND.DELETE;
    else if (E.insAll[i] > 0) k = KIND.TYPED;       // moved or accepted text only
    else if (f & EF.STYLE) k = KIND.STYLE;
    else k = KIND.NONE;
    kind[i] = k;
  }

  // Dictated passages: chains of entries, each replacing the last one's version of a phrase with a longer one.
  const dict = findDictation(E, C, r.tabs, kind, keptText, settings);
  for (const ch of dict.chains) for (const e of ch.members) kind[e] = KIND.DICTATED;
  // What each entry adds to the totals and the timeline. A voice-typing entry counts only what it added to the phrase,
  // and a bulk or dictated entry not the drafts it wrote and took back within itself.
  const added = Int32Array.from(E.insNew), removed = Int32Array.from(E.del);
  for (let i = 0; i < n; i++) {
    const k = kind[i];
    if (k === KIND.BULK || k === KIND.GEMINI) { added[i] = E.keep[i]; removed[i] = Math.max(0, E.del[i] - E.selfDel[i]); }
  }
  for (const ch of dict.chains) for (const e of ch.members) {
    added[e] = Math.max(0, E.keep[e] - dict.linkDel[e]);
    removed[e] = Math.max(0, E.del[e] - E.selfDel[e] - dict.linkDel[e]);
  }

  // Character origins and the final text per tab.
  const origin = new Uint8Array(C.n);
  const kindToOrigin = k => (k === KIND.CHUNK ? ORIGIN.CHUNK : k === KIND.BULK ? ORIGIN.BULK : k === KIND.BASELINE ? ORIGIN.BASELINE
    : k === KIND.GEMINI ? ORIGIN.GEMINI : k === KIND.SUGGESTION ? ORIGIN.SUGGESTION : k === KIND.RESTORED ? ORIGIN.RESTORED
      : k === KIND.DICTATED ? ORIGIN.DICTATED : ORIGIN.TYPED);
  for (let id = 0; id < C.n; id++) {
    const s = C.src[id];
    let o = s < 0 ? ORIGIN.BASELINE : kindToOrigin(kind[s]);
    if (C.flag[id] & CF.RESTORED && o === ORIGIN.TYPED) o = ORIGIN.RESTORED;
    if (C.flag[id] & CF.SUGG) o = ORIGIN.SUGGESTION;
    origin[id] = o;
  }
  const last = n - 1;
  const tabs = r.tabs.map(t => {
    const text = textAt(C, t.seq, last);
    return { id: t.id, title: t.title, deleted: t.deleted, seq: t.seq, length: t.length, words: countWords(text), text };
  }).filter((t, i) => i === 0 || t.length > 0 || t.seq.length > 0);
  const deck = conv ? buildDeck(conv.deck, tabs, C) : null;
  const finalLen = sum(tabs.map(t => t.length));
  const finalWords = sum(tabs.map(t => t.words));
  const aliveAtEnd = id => C.del[id] > last;

  // Share of the final text by origin and by source entry.
  const finalByOrigin = new Array(ORIGIN_NAMES.length).fill(0);
  const remainingBySrc = new Map();
  for (const t of tabs) for (const id of t.seq) if (aliveAtEnd(id)) {
    finalByOrigin[origin[id]]++;
    const s = C.src[id];
    remainingBySrc.set(s, (remainingBySrc.get(s) || 0) + 1);
  }

  // Sessions over all entries (a gap longer than the setting starts a new one).
  const gapMs = settings.sessionGapMin * 60000;
  const sessionOf = new Int32Array(n);
  const sessions = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 || E.t[i] - E.t[i - 1] > gapMs) sessions.push({ a: i, b: i, t0: E.t[i], t1: E.t[i], active: 0, writerEntries: 0, typed: 0, pasted: 0, dictated: 0, sids: new Set() });
    const s = sessions[sessions.length - 1];
    s.b = i; s.t1 = E.t[i];
    sessionOf[i] = sessions.length - 1;
    if (E.uid[i] === writer) {
      s.writerEntries++;
      s.sids.add(E.sid[i]);
      if (kind[i] === KIND.BULK || kind[i] === KIND.GEMINI) s.pasted += added[i];
      else if (kind[i] === KIND.DICTATED) s.dictated += added[i];
      else if (kind[i] <= KIND.CHUNK) s.typed += E.insNew[i];
    }
    if (i > 0 && E.t[i] - E.t[i - 1] <= gapMs) s.active += E.t[i] - E.t[i - 1];
  }
  for (const s of sessions) { s.sessionIds = s.sids.size; delete s.sids; }

  // The writer's totals.
  let typed = 0, chunked = 0, pasted = 0, gemini = 0, dictated = 0, deleted = 0, insertedAll = 0, active = 0, writerEntries = 0, prevW = -1;
  const hours = new Array(24).fill(0);
  for (let i = 0; i < n; i++) {
    if (E.uid[i] !== writer) continue;
    writerEntries++;
    const k = kind[i];
    if (k === KIND.TYPED) typed += E.insNew[i];
    else if (k === KIND.CHUNK) chunked += E.insNew[i];
    else if (k === KIND.BULK) pasted += added[i];
    else if (k === KIND.GEMINI) gemini += added[i];
    else if (k === KIND.DICTATED) dictated += added[i];
    deleted += removed[i];
    insertedAll += added[i];
    if (prevW >= 0 && E.t[i] - E.t[prevW] <= gapMs) active += E.t[i] - E.t[prevW];
    hours[new Date(E.t[i]).getHours()]++;
    prevW = i;
  }

  // Bulk insertions, chunks, moves, Gemini insertions: the list the summary shows.
  const listEntry = i => {
    const text = keptText.get(i) || r.newText.get(i) || '';
    const remaining = remainingBySrc.get(i) || 0;
    return {
      entry: i, t: E.t[i], kind: kind[i], chars: E.keep[i], words: countWords(text), firstLine: firstLine(text), text,
      remaining, shareOfFinal: finalLen ? remaining / finalLen : 0, author: E.uid[i], tab: E.tab[i], session: sessionOf[i],
    };
  };
  // A dictated passage: listed by its last version, the one the recogniser settled on.
  const dictation = dict.chains.map(ch => {
    const L = ch.last, text = keptText.get(L) || '';
    const remaining = sum(ch.members.map(e => remainingBySrc.get(e) || 0));
    return {
      entry: L, first: ch.first, t: E.t[L], t0: ch.t0, t1: ch.t1, kind: KIND.DICTATED, chars: E.keep[L], words: countWords(text),
      firstLine: firstLine(text), text, versions: ch.updates, entries: ch.members.length,
      remaining, shareOfFinal: finalLen ? remaining / finalLen : 0, author: E.uid[L], tab: E.tab[L], session: sessionOf[L],
    };
  });
  const writerDictation = dictation.filter(d => d.author === writer);
  const bulk = [], chunks = [], moves = [], copies = [], accepts = [], restores = [], suggestions = [];
  for (let i = 0; i < n; i++) {
    const k = kind[i];
    if (k === KIND.BULK || k === KIND.GEMINI) bulk.push(listEntry(i));
    else if (k === KIND.CHUNK) chunks.push(listEntry(i));
    else if (k === KIND.RESTORED) restores.push({ entry: i, t: E.t[i] });
    else if (k === KIND.SUGGESTION) suggestions.push({ entry: i, t: E.t[i], author: E.uid[i] });
    if (E.flags[i] & EF.MOVE) moves.push({ entry: i, t: E.t[i], chars: E.insAll[i] - E.insNew[i] });
    if (E.flags[i] & EF.COPY) copies.push({ entry: i, t: E.t[i], chars: E.insAll[i] - E.insNew[i] });
    if (E.flags[i] & EF.ACCEPT) accepts.push({ entry: i, t: E.t[i] });
  }
  const baselineChars = finalByOrigin[ORIGIN.BASELINE];
  let baselineWordsAtStart = 0;
  for (const t of r.tabs) baselineWordsAtStart += countWords(textAt(C, t.seq, -1));
  const baselineEntryChars = sum([...Array(n).keys()].filter(i => kind[i] === KIND.BASELINE).map(i => E.insNew[i]));

  // Fastest sustained typing: the most typed characters by the writer in any one-minute window.
  let best = 0, bestAt = -1;
  {
    let lo = 0, acc = 0;
    const idx = [];
    for (let i = 0; i < n; i++) if (E.uid[i] === writer && kind[i] === KIND.TYPED) idx.push(i);
    for (let h = 0; h < idx.length; h++) {
      acc += E.insNew[idx[h]];
      while (E.t[idx[h]] - E.t[idx[lo]] > 60000) acc -= E.insNew[idx[lo++]];
      if (acc > best) { best = acc; bestAt = idx[lo]; }
    }
  }

  // Speaking pace: the writer's dictated words over the time from each session's first dictated passage to its last.
  let dictWords = 0, dictMs = 0;
  {
    const bySession = new Map();
    for (const d of writerDictation) {
      dictWords += d.words;
      const s = bySession.get(d.session);
      if (!s) bySession.set(d.session, { t0: d.t0, t1: d.t1 });
      else { s.t0 = Math.min(s.t0, d.t0); s.t1 = Math.max(s.t1, d.t1); }
    }
    for (const s of bySession.values()) dictMs += s.t1 - s.t0;
  }

  const granularity = measureGranularity(E, kind, writer, settings, coarse);
  const levels = {};
  for (const L of LEVELS) levels[L] = groupSteps(E, L, 0, n - 1, settings);
  const defaultLevel = pickLevel(levels);

  const stats = {
    firstEdit: n ? E.t[0] : null, lastEdit: n ? E.t[last] : null,
    writerFirstEdit: null, writerLastEdit: null,
    sessions: sessions.filter(s => s.writerEntries > 0).length, sessionIds: new Set([...Array(n).keys()].filter(i => E.uid[i] === writer).map(i => E.sid[i])).size,
    activeMs: active, calendarDays: n ? Math.floor((startOfDay(E.t[last]) - startOfDay(E.t[0])) / 86400000) + 1 : 0,
    typed, chunked, pasted, gemini, dictated, deleted, insertedAll, writerEntries,
    finalLength: finalLen, finalWords, editRatio: finalLen ? insertedAll / finalLen : NaN,
    pasteShare: finalLen ? (finalByOrigin[ORIGIN.BULK] + finalByOrigin[ORIGIN.GEMINI]) / finalLen : 0,
    bulkShare: finalLen ? finalByOrigin[ORIGIN.BULK] / finalLen : 0,
    geminiShare: finalLen ? finalByOrigin[ORIGIN.GEMINI] / finalLen : 0,
    dictatedShare: finalLen ? finalByOrigin[ORIGIN.DICTATED] / finalLen : 0,
    dictationPassages: writerDictation.length, dictationWords: dictWords,
    dictationWpm: dictMs >= 60000 ? dictWords / (dictMs / 60000) : NaN,
    baselineShare: finalLen ? baselineChars / finalLen : 0, baselineWordsAtStart, baselineEntryChars,
    finalByOrigin, hours,
    fastestMinuteChars: best, fastestMinuteWpm: best / 5, fastestMinuteAt: bestAt >= 0 ? E.t[bestAt] : null,
  };
  for (let i = 0; i < n; i++) if (E.uid[i] === writer) { if (stats.writerFirstEdit == null) stats.writerFirstEdit = E.t[i]; stats.writerLastEdit = E.t[i]; }

  const warnings = dataWarnings({ raw, r, users, writer, teacher, tabs, stats, coarse, n, restores, granularity, deck });
  const A = {
    version: ENGINE_VERSION,
    meta: {
      app, noun: app === 'slides' ? 'presentation' : 'document', appName: app === 'slides' ? 'Google Slides' : 'Google Docs',
      docId: raw.docId, title: context.title || raw.title || '', revCount: raw.revCount || n, startRev: raw.startRev || 1,
      consolidated: !!raw.consolidated, fetchedAt: raw.fetchedAt || null, coarse, entryCount: n,
      timeZone: context.timeZone || safeTimeZone(), big: n > BIG_HISTORY,
    },
    settings, changedSettings: changedSettings(settings),
    users, writer, teacher, tabs, deck, chars: C, origin, entries: E, kind, added, removed, sessionOf, sessions,
    newText: r.newText, bulk, chunks, dictation, moves, copies, accepts, restores, suggestions,
    stats, granularity, levels, defaultLevel, warnings, anomalies: r.anomalies,
    opTypes: deck ? deck.ops : r.opTypes, styleTypes: r.styleTypes,
  };
  A.placeholders = findPlaceholders(A, CF.PLACEHOLDER);
  for (const b of bulk.concat(chunks)) b.placeholders = A.placeholders.filter(f => f.entry === b.entry);
  A.indicators = runIndicators(A, context.references || null);
  A.summaryPoints = summaryPoints(A);
  A.summary = A.summaryPoints.join(' ');
  return A;
}

// The slides as the views show them: in their final order (deleted slides after), each with its text boxes in reading
// order and its speaker notes, as indexes into tabs. Each box's tab is titled with its slide, for the record and lists.
// d: the deck from slidesToDocs. tabs: the analysis' tabs, with their final text.
function buildDeck(d, tabs, C) {
  const ix = new Map(tabs.map((t, i) => [t.id, i]));
  const finalOrder = d.orders.length ? d.orders[d.orders.length - 1].order : [];
  const pos = new Map(finalOrder.map((id, i) => [id, i]));
  const ids = d.slides.map(x => x.id);
  const listed = finalOrder.concat(ids.filter(id => !pos.has(id)));
  const slides = listed.map(id => {
    const info = d.slides.find(x => x.id === id) || { id, created: -1, deleted: null };
    return { id, number: pos.has(id) ? pos.get(id) + 1 : null, deleted: !pos.has(id), deletedAt: pos.has(id) ? null : info.deleted, created: info.created, boxes: [], notes: [], title: '', words: 0 };
  });
  const at = new Map(slides.map((x, i) => [x.id, i]));
  const tabSlide = new Array(tabs.length).fill(-1);
  const other = [];
  for (const b of d.boxes.slice().sort(readingOrder)) {
    const t = ix.get(b.tab);
    if (t == null) continue;
    const si = b.slide != null && at.has(b.slide) ? at.get(b.slide) : -1;
    const S = slides[si];
    const label = S ? (S.deleted ? 'Deleted slide' : 'Slide ' + S.number) + (b.notes ? ', speaker notes' : '') : 'Other text';
    tabs[t].title = label;
    tabs[t].slideTitle = isTitleBox(b);
    if (!S) { other.push(t); continue; }
    (b.notes ? S.notes : S.boxes).push(t);
    tabSlide[t] = si;
    S.words += tabs[t].words;
    if (!S.title && isTitleBox(b) && !b.notes) S.title = firstLine(tabs[t].text || '');
  }
  for (const S of slides) {
    if (S.title) continue;
    const t = S.boxes.find(j => (tabs[j].text || '').trim());
    if (t != null) { S.title = firstLine(tabs[t].text); continue; }
    // A deleted slide is named by the text it had just before it went.
    if (S.deleted && S.deletedAt > 0) {
      for (const j of S.boxes) {
        const before = textAt(C, tabs[j].seq, S.deletedAt - 1);
        if (before.trim()) { S.title = firstLine(before); break; }
      }
    }
  }
  return { slides, orders: d.orders, other, tabSlide, ops: d.ops, unknownOps: d.unknownOps };
}

const codesToString = codes => { let s = ''; for (let i = 0; i < codes.length; i += 8192) s += String.fromCharCode.apply(null, codes.slice(i, i + 8192)); return s; };

// For each entry `want` picks, the new characters it wrote that were still there when it ended, in document order.
export function keptTexts(E, C, tabs, want) {
  const pick = new Uint8Array(E.n);
  for (let i = 0; i < E.n; i++) if (E.keep[i] > 0 && want(i)) pick[i] = 1;
  const codes = new Map();
  for (const t of tabs) for (const id of t.seq) {
    const e = C.ins[id];
    if (e < 0 || !pick[e] || C.src[id] !== e || C.del[id] === e) continue;
    let a = codes.get(e);
    if (!a) codes.set(e, a = []);
    a.push(C.code[id]);
  }
  const out = new Map();
  for (const [e, a] of codes) out.set(e, codesToString(a));
  return out;
}

const TEXT_KIND = k => k === KIND.TYPED || k === KIND.CHUNK || k === KIND.BULK;

// Streaming voice typing (Docs' Voice typing and the dictation built into computers and phones): the recogniser writes
// its guess at the phrase being spoken and keeps replacing it with a longer or corrected one until the speaker pauses, so
// every update deletes the last version and writes the phrase again. A chain links each entry to the earlier one whose
// text it deleted and rewrote at the same spot (same author, within DICTATION.linkGapMs); one entry may hold several
// updates itself. A chain is a dictated passage when it wrote at least DICTATION.minUpdates versions, ended with at least
// a chunk's worth of text, grew from its first version, and grew no faster than speech. A paste replaced by a corrected
// paste does not grow; a backspaced typo or an autocorrected word is not a rewrite (replay.js, isRewrite).
// Returns { chains: [{ members, first, last, t0, t1, updates, chars }], linkDel }: linkDel[i] = characters entry i
// deleted from the previous version in its chain.
export function findDictation(E, C, tabs, kind, keptText, settings) {
  const n = E.n;
  const linkDel = new Int32Array(n);
  const cand = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (E.rewrites[i] > 0 && E.keep[i] > 0 && TEXT_KIND(kind[i])) cand[i] = 1;
  // What each candidate deleted, by the entry that had written it.
  const delFrom = new Map();
  for (const t of tabs) for (const id of t.seq) {
    const d = C.del[id];
    if (d === NONE || d < 0 || d >= n || !cand[d]) continue;
    const j = C.ins[id];
    if (j < 0 || j === d) continue;
    let m = delFrom.get(d);
    if (!m) delFrom.set(d, m = new Map());
    let a = m.get(j);
    if (!a) m.set(j, a = []);
    a.push(C.code[id]);
  }
  const prev = new Int32Array(n).fill(-1), next = new Int32Array(n).fill(-1);
  for (const d of [...delFrom.keys()].sort((x, y) => x - y)) {
    let j = -1, best = null;
    for (const [k, a] of delFrom.get(d)) if (!best || a.length > best.length) { j = k; best = a; }
    if (j < 0 || next[j] >= 0 || E.uid[j] !== E.uid[d] || !TEXT_KIND(kind[j]) || !(E.keep[j] > 0)) continue;
    const gap = E.t[d] - E.t[j];
    if (gap < 0 || gap > DICTATION.linkGapMs || best.length < 0.8 * E.keep[j]) continue;
    if (!isRewrite(codesToString(best), keptText.get(d) || '')) continue;
    prev[d] = j; next[j] = d; linkDel[d] = best.length;
  }
  const chains = [];
  for (let i = 0; i < n; i++) {
    if (prev[i] >= 0 || !TEXT_KIND(kind[i])) continue;
    if (next[i] < 0 && !(E.rewrites[i] >= 2 && E.selfDel[i] > 0)) continue;
    const members = [i];
    let last = i;
    while (next[last] >= 0) { last = next[last]; members.push(last); }
    let updates = 1;
    for (const e of members) updates += E.rewrites[e];
    const start = E.firstIns[i], chars = E.keep[last];
    const grew = chars >= start + Math.max(DICTATION.minGrowth, 0.25 * start);
    const secs = (E.t[last] - E.t[i]) / 1000;
    const tooFast = members.length > 1 && (secs <= 0 ? chars - E.keep[i] > DICTATION.maxCharsPerSec : (chars - E.keep[i]) / secs > DICTATION.maxCharsPerSec);
    if (updates < DICTATION.minUpdates || chars < settings.chunkChars || !grew || tooFast) {
      for (const e of members) linkDel[e] = 0;
      continue;
    }
    chains.push({ members, first: i, last, t0: E.t[i], t1: E.t[last], updates, chars });
  }
  return { chains, linkDel };
}

function startOfDay(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
function safeTimeZone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } }

// How Docs batched this writer's typing: characters per typing entry and the gaps between entries.
export function measureGranularity(E, kind, writer, settings, coarse) {
  const perEntry = [0, 0, 0, 0, 0, 0, 0];          // 1, 2, 3, 4, 5-9, 10-19, 20-39 characters
  const gapBins = [0, 0, 0, 0, 0, 0, 0];           // <100 ms, 100-300, 300 ms-1 s, 1-2 s, 2-5 s, 5-30 s, 30 s-session break
  const cpe = [], gaps = [];
  let prev = -1;
  const gapMs = settings.sessionGapMin * 60000;
  for (let i = 0; i < E.n; i++) {
    if (E.uid[i] !== writer) continue;
    if (kind[i] === KIND.TYPED && E.insNew[i] > 0 && E.del[i] === 0) {
      const c = E.insNew[i];
      cpe.push(c);
      perEntry[c === 1 ? 0 : c === 2 ? 1 : c === 3 ? 2 : c === 4 ? 3 : c < 10 ? 4 : c < 20 ? 5 : 6]++;
    }
    if (prev >= 0) {
      const g = E.t[i] - E.t[prev];
      if (g <= gapMs) {
        gaps.push(g);
        gapBins[g < 100 ? 0 : g < 300 ? 1 : g < 1000 ? 2 : g < 2000 ? 3 : g < 5000 ? 4 : g < 30000 ? 5 : 6]++;
      }
    }
    prev = i;
  }
  const total = cpe.length;
  const single = total ? perEntry[0] / total : 0;
  let level;
  if (coarse) level = 'coarse';
  else if (total < 200) level = 'too-little';
  else if (single >= 0.6) level = 'keystroke';
  else if (single >= 0.3) level = 'mixed';
  else level = 'batched';
  return {
    level, typingEntries: total, singleShare: single, medianCharsPerEntry: median(cpe), meanCharsPerEntry: total ? sum(cpe) / total : NaN,
    perEntry, perEntryLabels: ['1', '2', '3', '4', '5–9', '10–19', '20–39'],
    gapBins, gapLabels: ['<0.1 s', '0.1–0.3 s', '0.3–1 s', '1–2 s', '2–5 s', '5–30 s', '30 s+'],
    medianGapMs: median(gaps), gapsCount: gaps.length,
    supportsRhythm: level === 'keystroke',
  };
}

// Steps at one zoom level over entries a..b: the last entry index of each step.
export function groupSteps(E, level, a, b, settings) {
  const ends = [];
  if (b < a) return Int32Array.from(ends);
  const gapMs = settings.sessionGapMin * 60000, burstMs = settings.burstPauseSec * 1000;
  for (let i = a; i <= b; i++) {
    if (i === b) { ends.push(i); break; }
    const g = E.t[i + 1] - E.t[i];
    let brk;
    if (level === 'entry') brk = true;
    else if (level === 'session') brk = g > gapMs;
    else if (level === 'minute') brk = g > gapMs || Math.floor(E.t[i + 1] / 60000) !== Math.floor(E.t[i] / 60000) || E.uid[i + 1] !== E.uid[i];
    else brk = g >= burstMs || E.uid[i + 1] !== E.uid[i];
    if (brk) ends.push(i);
  }
  return Int32Array.from(ends);
}

// The finest level that still gives at most MAX_BARS steps (the session level otherwise).
export function pickLevel(levels) {
  for (const L of ['entry', 'burst', 'minute']) if (levels[L].length <= MAX_BARS) return L;
  return 'session';
}

// One bar per step: inserted characters by kind, deleted characters, flags, authors, times.
export function stepBars(A, ends, from) {
  const E = A.entries;
  const bars = [];
  let a = from;
  for (const b of ends) {
    const ins = new Array(KIND_NAMES.length).fill(0);
    let del = 0, style = 0, flags = 0, bulk = false, authors = 0, copied = 0;
    for (let i = a; i <= b; i++) {
      ins[A.kind[i]] += A.added ? A.added[i] : E.insNew[i];
      del += A.removed ? A.removed[i] : E.del[i]; style += E.styleOps[i]; flags |= E.flags[i];
      if (E.flags[i] & EF.COPY) copied += E.insAll[i] - E.insNew[i];
      if (A.kind[i] === KIND.BULK || A.kind[i] === KIND.GEMINI) bulk = true;
      authors |= 1 << Math.min(30, E.uid[i]);
    }
    bars.push({ a, b, t0: E.t[a], t1: E.t[b], ins, insTotal: sum(ins), del, style, flags, bulk, authors, copied });
    a = b + 1;
  }
  return bars;
}

// Where a new session starts between consecutive bars, for the dashed and solid lines on the timeline and in the record:
// [{ i, day, t }], one for each bar i whose first entry is in a different session from the bar before; t is that
// session's start, and day is true when it starts on a different calendar day (in this computer's time zone) from the
// session before. A session belongs to the day it starts, so one that runs past midnight is never split.
export function sessionBoundaries(bars, sessionOf, sessions) {
  const out = [];
  for (let i = 1; i < bars.length; i++) {
    const s = sessionOf[bars[i].a], p = sessionOf[bars[i - 1].b];
    if (s !== p) out.push({ i, day: dayOf(sessions[s].t0) !== dayOf(sessions[p].t0), t: sessions[s].t0 });
  }
  return out;
}
const dayOf = t => new Date(t).toDateString();

// A day label that fits in the given width: "Tue 9 Dec", else "9 Dec", else "9", else none (estimated at 10px type).
export function dayLabel(t, room) {
  const d = new Date(t);
  const long = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const short = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return [long, short, String(d.getDate())].find(s => s.length * 6 <= room) || '';
}

function dataWarnings({ raw, r, users, writer, teacher, tabs, stats, coarse, n, restores, granularity, deck }) {
  const w = [];
  const noun = deck ? 'presentation' : 'document';
  if (coarse) w.push({ id: 'coarse', level: 'strong', text: "This view is built from Google Drive's saved versions, not from the full edit log: it shows what changed between versions, with no typing rhythm, and sizes are per version, not per edit." });
  if (stats.baselineWordsAtStart > 0 || stats.baselineEntryChars > 0) {
    const words = stats.baselineWordsAtStart || 0;
    w.push({ id: 'baseline', level: 'strong', text: raw.consolidated
      ? `The available history begins with ${words.toLocaleString('en')} words already present: Google consolidated the oldest revisions, so earlier text counts as baseline text.`
      : `This ${noun} began with text already present (${Math.round(stats.baselineShare * 100)}% of the final text is baseline text), for example from a copy, a template or an imported file. A copy of a ${noun} starts a new history.` });
  }
  if (raw.consolidated) w.push({ id: 'consolidated', level: 'strong', text: `Google has consolidated the oldest part of this history: the analysis runs from revision ${raw.startRev} of ${raw.revCount}${n ? ', ' + new Date(r.entries.t[0]).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : ''}.` });
  const others = users.filter((u, i) => i !== writer && i !== teacher && u.entries > 0);
  if (others.length) w.push({ id: 'authors', level: 'note', text: `${others.length + 1} accounts edited this ${noun}. Statistics are for the writer, ${users[writer].name}; the others are listed under Authors.` });
  if (teacher >= 0 && users[teacher].entries > 0) w.push({ id: 'teacher', level: 'note', text: 'Your own edits are left out of the writer\'s statistics and shown greyed.' });
  if (tabs.length > 1 && !deck) w.push({ id: 'tabs', level: 'note', text: `This document has ${tabs.length} tabs. Statistics cover all of them.` });
  if (deck && deck.slides.some(x => x.notes.length)) w.push({ id: 'notes', level: 'note', text: 'Speaker notes are part of the text: statistics cover the slides and their notes.' });
  if (deck && deck.unknownOps.length) w.push({ id: 'slides-ops', level: 'note', text: `Google Slides recorded ${deck.unknownOps.length} kind${deck.unknownOps.length === 1 ? '' : 's'} of edit DocInsight does not know (code${deck.unknownOps.length === 1 ? '' : 's'} ${deck.unknownOps.map(u => u.code).join(', ')}). Pictures, shapes and layout are not shown in any case; if text you can see in the presentation is missing here, please report it from the Diagnostics page.` });
  if (restores.length) w.push({ id: 'restore', level: 'note', text: `An earlier version was restored ${restores.length === 1 ? 'once' : restores.length + ' times'}.` });
  let missing = 0;
  const E = r.entries;
  for (let i = 1; i < n; i++) { const d = E.rev[i] - E.rev[i - 1]; if (d > 1) missing += d - 1; }
  if (missing > 0 && !coarse) w.push({ id: 'missing', level: 'note', text: `${missing.toLocaleString('en')} revision numbers are missing from the log Google returned.` });
  if (r.anomalies.drift > 0) w.push({ id: 'drift', level: 'strong', text: `${r.anomalies.drift} edits pointed past the end of the rebuilt text. The rebuilt text may differ from the ${noun}; please report this.` });
  if (n > BIG_HISTORY) w.push({ id: 'big', level: 'note', text: `A very long history (${n.toLocaleString('en')} entries).` });
  if (!coarse && granularity.level === 'batched') w.push({ id: 'granularity', level: 'note', text: 'Google stored this typing in batches of several characters, so the typing-rhythm indicators cannot be computed for this document.' });
  if (n <= 1 || stats.insertedAll === 0) w.push({ id: 'empty', level: 'strong', text: `This ${noun} has no history beyond its starting text.` });
  return w;
}

function pct(x) { return Math.round(x * 100) + '%'; }

// What the log shows in plain language, one sentence per point (the summary panel and the record list them as bullets).
export function summarySentence(A) { return summaryPoints(A).join(' '); }

export function summaryPoints(A) {
  const s = A.stats, u = A.users[A.writer];
  if (!A.entries.n) return ['The history is empty.'];
  const fmt = t => new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const mins = Math.round(s.activeMs / 60000);
  const parts = [];
  const noun = A.meta.noun || 'document';
  parts.push(`Google's log holds ${A.entries.n.toLocaleString('en')} edits to this ${noun} between ${fmt(s.firstEdit)} and ${fmt(s.lastEdit)}.`);
  parts.push(`${u ? u.name : 'The writer'} worked in ${s.sessions} session${s.sessions === 1 ? '' : 's'} with about ${mins} minute${mins === 1 ? '' : 's'} of active writing, and the final text has ${s.finalWords.toLocaleString('en')} words.`);
  const nb = A.bulk.filter(b => b.kind === KIND.BULK).length, ng = A.bulk.length - nb;
  if (A.deck) parts.push(`The presentation has ${A.deck.slides.filter(x => !x.deleted).length} slide${A.deck.slides.filter(x => !x.deleted).length === 1 ? '' : 's'}${A.copies.length ? `; ${A.copies.length} edit${A.copies.length === 1 ? '' : 's'} copied existing text (a duplicated slide or text box), which is not counted as new writing` : ''}.`);
  if (nb) parts.push(`${nb} bulk insertion${nb === 1 ? '' : 's'} (${A.settings.bulkChars} or more characters arriving in one edit) brought in text that makes up ${pct(s.bulkShare)} of the final ${noun}.`);
  else parts.push('No single edit inserted a large amount of text at once.');
  const nd = s.dictationPassages || 0;
  if (nd) parts.push(`${nd} passage${nd === 1 ? ' was' : 's were'} dictated with streaming voice typing (each phrase written again and again as the recogniser refined it), making up ${pct(s.dictatedShare)} of the final ${noun}.`);
  if (ng) parts.push(`${ng} insertion${ng === 1 ? '' : 's'} carry the signature of Gemini in Docs.`);
  if (s.baselineShare > 0) parts.push(`${pct(s.baselineShare)} of the final text was already present at the start of the history.`);
  const ph = A.indicators.find(x => x.id === 'placeholders');
  if (ph && ph.status === 'look') parts.push(`Fill-in placeholders or Markdown marks (such as [Your Name] or **bold** typed out) arrived in the writer's bulk insertions or chunks: ${ph.findings.filter(f => f.author === A.writer && (f.source === KIND.BULK || f.source === KIND.CHUNK || f.source === KIND.GEMINI)).length}.`);
  const flagged = A.indicators.filter(x => x.tier === 'indicator' && (x.status === 'flag' || x.status === 'look'));
  if (flagged.length) parts.push(`Indicators worth a look: ${flagged.map(x => x.title.toLowerCase()).join(', ')}.`);
  parts.push(`This describes the writing process as ${A.meta.appName || 'Google Docs'} recorded it; it does not say who wrote the text or how.`);
  return parts;
}

export { textAt, NONE, CF, EF };
