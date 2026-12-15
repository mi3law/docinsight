// The document view: DocInsight's own copy of the text at the chosen step (Docs draws the real document on a canvas, so
// nothing can be highlighted there). Plain text with paragraph breaks; tables, images and breaks as placeholders. A
// presentation shows its text slide by slide: each slide's text boxes in reading order, then its speaker notes.
// Modes: before and after (what the step added, and what it removed, struck through in place), age, origin, author.
// Paragraphs are separate blocks with content-visibility: auto, so the browser only lays out what is on screen.

import { el, ORIGIN_STYLE, fmtDateTime } from './dom.js';
import { orderAt } from '../engine/slides.js';

export const MODES = [
  { id: 'change', key: '1', label: 'Before and after' },
  { id: 'age', key: '2', label: 'Age' },
  { id: 'origin', key: '3', label: 'Origin' },
  { id: 'author', key: '4', label: 'Author' },
];
const AGE_BUCKETS = 10;
const OBJECT = 4, MOVED = 16, SUGGDEL = 2, PLACEHOLDER = 32, COPIED = 64;
export const AUTHOR_PALETTE = ['#3b6fd6', '#d35400', '#16a085', '#8e44ad', '#c0392b', '#2c3e50', '#7f8c00', '#b03a7a'];

export function authorColor(A, u) {
  const c = A.users[u] && A.users[u].color;
  return /^#[0-9a-f]{6}$/i.test(c || '') ? c : AUTHOR_PALETTE[u % AUTHOR_PALETTE.length];
}

// Age is measured in writing time, not clock time: a pause longer than the session gap counts as one session gap, so
// the days between sessions do not squeeze everything into one or two shades. activeTime[i] is the writing time from
// the first entry to entry i.
const activeCache = new WeakMap();
function activeTime(A) {
  let act = activeCache.get(A);
  if (act) return act;
  const E = A.entries, cap = ((A.settings && A.settings.sessionGapMin) || 5) * 60000;
  act = new Float64Array(E.n);
  for (let i = 1; i < E.n; i++) act[i] = act[i - 1] + Math.min(cap, Math.max(0, E.t[i] - E.t[i - 1]));
  activeCache.set(A, act);
  return act;
}

// opts: { tab (index; for a presentation, the slide choice: 0 all slides, 1… one slide), k (entry index: show the text
// after it), kPrev (for before and after), mode, found (optional: per character, 1 for text Find matched, 2 for the
// passage Find is on) }. Returns the first change shown, the first character of the passage Find is on, if shown, and
// the visible characters.
export function renderDocument(host, A, opts) {
  const R = renderer(A, opts);
  if (A.deck) renderDeck(R, A, opts);
  else R.seq((A.tabs[opts.tab] || A.tabs[0]).seq);
  const { blocks, first, hit, visibleIds, marks } = R.done(!A.deck);
  const frag = document.createDocumentFragment();
  for (const b of blocks) frag.append(b);
  host.replaceChildren(frag);
  if (!visibleIds.length && !first && !marks) host.replaceChildren(el('p', { class: 'empty-doc' }, opts.k < 0 ? `The ${A.meta.noun || 'document'} is empty at its start.` : `The ${A.meta.noun || 'document'} is empty at this step.`));
  return { first, hit, visibleIds };
}

// Turns text sequences into paragraph blocks, in the chosen mode. seq() may be called several times (a presentation's
// text boxes); soft() ends the paragraph in progress, mark() adds a heading line of DocInsight's own.
function renderer(A, opts) {
  const { k, kPrev, mode } = opts;
  const found = opts.found || null;
  const C = A.chars, E = A.entries;
  // The gradient runs from the start of the history to the step shown, so the newest text at this step is the strongest.
  const act = mode === 'age' && E.n ? activeTime(A) : null;
  const ageSpan = act && k >= 0 ? act[Math.min(k, E.n - 1)] : 0;
  const copyNote = A.deck ? ' (copied within the presentation)' : ' (copied within the document)';
  let bc = '';
  const newBlock = cls => el('div', { class: 'p' + (bc ? ' ' + bc : '') + (cls ? ' ' + cls : '') });
  let block = newBlock(), runKey = null, runText = '', runTitle = null, first = null, hit = null, marks = 0;
  const blocks = [];
  const visibleIds = [];
  const flush = () => {
    if (!runText) return;
    const s = el('span', runKey ? { class: runKey, title: runTitle } : null, runText);
    const base = runKey ? runKey.replace(/ found( found-cur)?$/, '') : '';
    if (!first && (base === 'add' || base === 'del' || base === 'add teacher')) first = s;
    if (!hit && runKey && runKey.endsWith(' found-cur')) hit = s;
    block.append(s);
    runText = '';
  };
  const endBlock = cls => {
    flush();
    if (!block.childNodes.length) block.append(el('br'));
    blocks.push(block);
    block = newBlock(cls);
  };
  const soft = () => {
    flush();
    if (block.childNodes.length) { blocks.push(block); block = newBlock(); }
  };
  const mark = (text, cls) => {
    soft();
    blocks.push(el('div', { class: 'p ' + cls }, text));
    marks++;
  };
  const shown = id => { const ins = C.ins[id], del = C.del[id]; return (ins <= k && del > k) || (mode === 'change' && ins <= kPrev && del > kPrev); };
  const has = seq => { for (let i = 0; i < seq.length; i++) if (shown(seq[i])) return true; return false; };
  const seq = (ids, cls = '') => {
    bc = cls;
    block.className = 'p' + (bc ? ' ' + bc : '');
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const ins = C.ins[id], del = C.del[id];
      const vis = ins <= k && del > k;
      const removed = mode === 'change' && !vis && ins <= kPrev && del > kPrev;
      if (!vis && !removed) continue;
      if (vis) visibleIds.push(id);
      const author = ins >= 0 ? E.uid[ins] : -1;
      const teacherChar = A.teacher >= 0 && author === A.teacher;
      let key = '', title = null;
      if (mode === 'change') key = removed ? 'del' : ins > kPrev ? (teacherChar ? 'add teacher' : 'add') : teacherChar ? 'teacher' : '';
      else if (mode === 'age') {
        const src = C.src[id];
        const bucket = src < 0 ? 0 : ageSpan > 0 ? Math.min(AGE_BUCKETS - 1, Math.floor((act[src] / ageSpan) * AGE_BUCKETS)) : AGE_BUCKETS - 1;
        key = 'age' + bucket;
        title = src < 0 ? 'baseline text' : fmtDateTime(Math.floor(E.t[src] / 60000) * 60000);
      } else if (mode === 'origin') {
        const moved = C.flag[id] & MOVED, copied = C.flag[id] & COPIED;
        key = 'o' + A.origin[id] + (moved || copied ? ' moved' : '');
        title = ORIGIN_STYLE[A.origin[id]].name + (moved ? ` (moved within the ${A.meta.noun || 'document'})` : copied ? copyNote : '');
      } else if (mode === 'author') {
        key = author < 0 ? 'abase' : 'a' + Math.min(7, author);
        title = author < 0 ? 'baseline text' : A.users[author].name;
      }
      if (C.flag[id] & SUGGDEL) key += ' sdel';
      if (C.flag[id] & PLACEHOLDER) { key += ' ph'; title = (title ? title + ' · ' : '') + 'placeholder or Markdown mark'; }
      // Find's matches come last in the key, so the span for the passage Find is on can be recognised.
      if (found && found[id]) key += found[id] === 2 ? ' found found-cur' : ' found';
      if (key !== runKey || title !== runTitle) { flush(); runKey = key; runTitle = title; }
      const c = C.code[id];
      if (c === 10) { endBlock(); continue; }
      if (c === 0x03) continue;
      if (c === 0x0b) { runText += '\n'; continue; }
      if (c === 0x10) { endBlock(); block.className = 'p mark'; block.append('▦ table'); endBlock(); continue; }
      if (c === 0x11) { endBlock(); block.className = 'p mark'; block.append('▦ end of table'); endBlock(); continue; }
      if (c === 0x12) { endBlock('row'); continue; }
      if (c === 0x1c) { runText += ' │ '; continue; }
      if (c === 0x0c) { endBlock(); block.className = 'p mark'; block.append('— page or section break —'); endBlock(); continue; }
      if (c === 0x2a && (C.flag[id] & OBJECT)) { flush(); block.append(el('span', { class: 'obj' + (runKey ? ' ' + runKey : '') }, '[image]')); continue; }
      if (c < 0x20 && c !== 9) { runText += '·'; continue; }
      runText += String.fromCharCode(c);
    }
    flush();
    bc = '';
  };
  const done = trailing => { if (trailing) endBlock(); else soft(); return { blocks, first, hit, visibleIds, marks }; };
  return { seq, soft, mark, has, done };
}

// A presentation: each slide's heading, its text boxes in reading order, then its speaker notes. All slides in their
// order at this step (a slide this step removed stays where it was, so its text can be shown struck through), or one.
function renderDeck(R, A, opts) {
  const D = A.deck, { k, kPrev, mode } = opts;
  const sel = opts.tab | 0;
  const orderK = orderAt(D.orders, k);
  const orderP = mode === 'change' ? orderAt(D.orders, kPrev) : orderK;
  const ids = orderK.slice();
  orderP.forEach((id, i) => { if (!ids.includes(id)) ids.splice(i > 0 ? ids.indexOf(orderP[i - 1]) + 1 : 0, 0, id); });
  const byId = new Map(D.slides.map(S => [S.id, S]));
  const show = sel === 0 ? ids : sel <= D.slides.length ? [D.slides[sel - 1].id] : [];
  for (const id of show) {
    const S = byId.get(id);
    if (!S) continue;
    const at = orderK.indexOf(id);
    R.mark(at >= 0 ? `Slide ${at + 1}` : orderP.includes(id) ? 'Slide removed at this step' : 'This slide is not in the presentation at this step', 'slide-head' + (at < 0 ? ' gone' : ''));
    const boxes = S.boxes.filter(t => R.has(A.tabs[t].seq));
    for (const t of boxes) { R.seq(A.tabs[t].seq, A.tabs[t].slideTitle ? 'slide-title' : ''); R.soft(); }
    if (!boxes.length) R.mark('No text on this slide at this step.', 'slide-empty');
    const notes = S.notes.filter(t => R.has(A.tabs[t].seq));
    if (notes.length) {
      R.mark('Speaker notes', 'notes-head');
      for (const t of notes) { R.seq(A.tabs[t].seq, 'notes'); R.soft(); }
    }
  }
  if (sel === 0 || sel === D.slides.length + 1) {
    const other = D.other.filter(t => R.has(A.tabs[t].seq));
    if (other.length) {
      R.mark('Text not placed on a slide', 'slide-head');
      for (const t of other) { R.seq(A.tabs[t].seq); R.soft(); }
    }
  }
}

// The choices of the presentation's slide menu: all slides, each slide (deleted ones after), and text not on a slide.
export function deckChoices(A) {
  const D = A.deck;
  const words = n => `${n.toLocaleString('en')} word${n === 1 ? '' : 's'}`;
  const all = D.slides.reduce((a, S) => a + S.words, 0);
  const out = [{ value: 0, label: `All slides (${words(all)})` }];
  D.slides.forEach((S, i) => {
    const name = S.deleted ? 'Deleted slide' : `Slide ${S.number}`;
    const title = S.title ? ': ' + (S.title.length > 48 ? S.title.slice(0, 47) + '…' : S.title) : '';
    out.push({ value: i + 1, label: S.deleted ? name + title : `${name}${title} (${words(S.words)})` });
  });
  if (D.other.length) out.push({ value: D.slides.length + 1, label: 'Text not placed on a slide' });
  return out;
}

// The slide choice that shows entry i's change: the current one if it does, else the slide the change is on.
export function deckChoiceFor(A, choice, entry) {
  const t = A.entries.tab[entry];
  if (!A.deck || choice === 0 || t < 0) return choice;
  const si = A.deck.tabSlide[t];
  if (si < 0) return A.deck.other.includes(t) ? A.deck.slides.length + 1 : choice;
  return si + 1 === choice ? choice : si + 1;
}

// The minimap: origin colours of the text at this step, always, whatever the document mode.
export function renderMinimap(canvas, A, visibleIds, changed) {
  const h = canvas.clientHeight || 400, w = canvas.clientWidth || 16;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  if (!g) return;
  g.scale(dpr, dpr);
  g.fillStyle = '#eef0f6';
  g.fillRect(0, 0, w, h);
  const n = visibleIds.length;
  if (!n) return;
  const rows = Math.max(1, Math.floor(h / 2));
  const counts = Array.from({ length: rows }, () => new Array(ORIGIN_STYLE.length).fill(0));
  for (let i = 0; i < n; i++) counts[Math.min(rows - 1, Math.floor((i / n) * rows))][A.origin[visibleIds[i]]]++;
  for (let r = 0; r < rows; r++) {
    const c = counts[r];
    const total = c.reduce((a, b) => a + b, 0);
    if (!total) continue;
    let best = 0;
    for (let o = 1; o < c.length; o++) if (c[o] / total >= 0.3 && c[o] > c[best] * 0.5) best = o;
    g.fillStyle = best === 0 ? '#c8cee0' : ORIGIN_STYLE[best].color;
    g.fillRect(0, r * 2, w, 2);
  }
  if (changed && changed.size) {
    g.fillStyle = '#1d2433';
    for (let i = 0; i < n; i++) if (changed.has(visibleIds[i])) { g.fillRect(w - 4, Math.floor((i / n) * rows) * 2, 4, 2); }
  }
}
