// Google Slides. A presentation's changelog has the same entries as a Doc's ([mutation, timestamp_ms, userId,
// revisionNumber, sessionId, sessionSeq]), but each text box keeps its own text and the mutations are arrays led by a
// numeric code. This module turns a Slides history into the Docs shape the replay reads, with one text sequence (a "tab"
// to the replay) per text box, table cell and speaker-notes box, and keeps what the views need to show that text slide by
// slide: which slide each box is on, its place on the slide, and the order of the slides after every entry.
//
// The vocabulary, as a 2017 recording showed it (the kumodocs forensics project, github.com/kumofx/kumodocs, Apache 2.0);
// codes not listed here are counted for the diagnostics page and otherwise ignored:
//   [4, [op, …]]                                    several operations in one save (may nest)
//   [15, objectId, cell, index, text]               insert text at a 0-based index of the box's text (cell: null outside tables)
//   [16, objectId, cell, start, end]                delete the text from start to end - 1
//   [17, objectId, cell, start, end, …]             style a range of text
//   [3, objectId, type, transform, props, pageId]   create an object on a page; props is key, value, …; key 54 is the
//                                                   placeholder type (15 title, 4 centred title, 13 subtitle, 1 body)
//   [0, [objectId, …]]                              delete objects
//   [12, pageId, index, pageType, props]            create a page at an index: pageType 0 slide, 1 layout, 2 master
//   [13, index, pageType, parentId, pageId]         delete a page
//   [14, from, to, pageType]                        move a page
// Also in that recording, and not about text: 1 page size, 9 theme, 18 a page's layout, 20 (an empty marker), 41 list
// styles of a box, 44 an image's file name, 45 language.
// A slide's speaker notes are on the page '<slideId>:notes'; the notes master is the page 'n'. Text on layouts and
// masters is the theme's, not the writer's, and is left out, as are slide-number placeholders (their one character,
// U+E904, stands for the automatic number). A live presentation's page (6 December 2026) still uses these codes: the
// editor ships the presentation as the same operations, in the order of the objects on each slide.

export const OP = Object.freeze({
  DELETE_OBJECTS: 0, CREATE_OBJECT: 3, MULTI: 4, CREATE_PAGE: 12, DELETE_PAGE: 13, MOVE_PAGE: 14,
  INSERT_TEXT: 15, DELETE_TEXT: 16, STYLE_TEXT: 17,
});
export const PAGE = Object.freeze({ SLIDE: 0, LAYOUT: 1, MASTER: 2 });
export const PH = Object.freeze({ BODY: 1, CENTERED_TITLE: 4, SLIDE_NUMBER: 12, SUBTITLE: 13, TITLE: 15, SLIDE_IMAGE: 16 });
const TITLE_PH = new Set([PH.TITLE, PH.CENTERED_TITLE]);
const KNOWN = new Set([...Object.values(OP), 1, 9, 18, 20, 41, 44, 45]);
const NOTES = ':notes';
const NOTES_MASTER = 'n';
// A text copied from a box that existed before: whole-box copies of any length; a part of a box from this many characters.
const COPY_MIN = 20;

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : NaN));
const isOp = x => Array.isArray(x) && typeof x[0] === 'number';

// The value for `key` in a flat key, value, … list.
function prop(props, key) {
  if (!Array.isArray(props)) return null;
  for (let i = 0; i + 1 < props.length; i += 2) if (props[i] === key) return props[i + 1];
  return null;
}

// Whether a raw history is a Slides one.
export const isSlidesHistory = raw => !!raw && raw.kind === 'slides-changelog';

// raw: from loadHistory with app 'slides'. Returns { docs, deck }: docs is a history in the Docs shape for replay(),
// entry for entry (the same count and order, so entry indexes mean the same in both); deck is the structure.
export function slidesToDocs(raw) {
  const log = Array.isArray(raw.changelog) ? raw.changelog : [];
  const census = new Map();
  const unknown = [];
  const pages = new Map();           // pageId -> { type, created, deleted }
  const objects = new Map();         // objectId -> { page, type, ph, x, y, created, deleted }
  const boxes = new Map();           // objectId|cell -> box, or null for text the deck leaves out (layouts, masters)
  const boxList = [];
  let order = [];                    // the slides' ids, in presentation order
  const orders = [];                 // [{ entry, order }] after every entry that changed the order (entry -1: the start)
  let nTab = 0, nObj = 0;

  // Per entry (or the snapshot).
  let entry = -1, out = null, emitText = true, created = new Set(), changed = false;

  const wrap = (tab, op) => ({ ty: 'nm', nmr: ['slides', tab], nmc: op });

  function addSlide(id, index) {
    const at = order.indexOf(id);
    if (at >= 0) order.splice(at, 1);
    const i = Number.isFinite(index) ? Math.max(0, Math.min(index, order.length)) : order.length;
    order.splice(i, 0, id);
    changed = true;
  }
  function removeSlide(id, index) {
    let at = id != null ? order.indexOf(id) : -1;
    if (at < 0 && id == null && Number.isFinite(index) && index >= 0 && index < order.length) at = index;
    if (at >= 0) { order.splice(at, 1); changed = true; }
  }

  // Which slide a page's text belongs to: { slide, notes } or null when the deck leaves it out. A page nothing created
  // (a history that starts after its slide was made) is taken for a slide, added at the end.
  function classify(page) {
    if (page == null) return { slide: null, notes: false };
    const p = String(page);
    if (p.endsWith(NOTES)) {
      const base = classify(p.slice(0, -NOTES.length));
      return base && base.slide != null ? { slide: base.slide, notes: true } : null;
    }
    if (p === NOTES_MASTER) return null;
    const pg = pages.get(p);
    if (pg) return pg.type === PAGE.SLIDE ? { slide: p, notes: false } : null;
    pages.set(p, { type: PAGE.SLIDE, created: entry, deleted: null, inferred: true });
    addSlide(p);
    return { slide: p, notes: false };
  }

  function box(obj, cell) {
    const key = String(obj) + (cell == null ? '' : '|' + JSON.stringify(cell));
    if (boxes.has(key)) return boxes.get(key);
    const o = objects.get(obj);
    const cls = o && o.ph === PH.SLIDE_NUMBER ? null : classify(o ? o.page : null);
    if (!cls) { boxes.set(key, null); return null; }
    const b = {
      key, tab: 's.' + (++nTab), object: String(obj), cell: cell == null ? null : cell, slide: cls.slide, notes: cls.notes,
      ph: o ? o.ph : null, x: o ? o.x : 0, y: o ? o.y : 0, z: o ? o.z : 1e9 + boxList.length, created: entry, text: '', ord: boxList.length,
    };
    boxes.set(key, b);
    boxList.push(b);
    return b;
  }
  const boxesOf = obj => boxList.filter(b => b.object === obj);

  // Text removed with its box (a deleted text box, a deleted slide): a deletion of all of it, so the views show it go.
  function clear(b) {
    if (!b || !b.text.length || !emitText) return;
    out.push(wrap(b.tab, { ty: 'ds', si: 1, ei: b.text.length }));
    b.text = '';
  }

  // The box this new text was copied from, when it goes into an object made in this same entry (a duplicated slide or
  // text box, a box copied and pasted): [tab, 1-based index] or null.
  function copySource(target, s) {
    let part = null;
    for (const b of boxList) {
      if (b === target || !b.text || created.has(b.object)) continue;
      if (b.text === s) return [b.tab, 1];
      if (!part && s.length >= COPY_MIN) { const at = b.text.indexOf(s); if (at >= 0) part = [b.tab, at + 1]; }
    }
    return part;
  }

  function apply(op) {
    if (!isOp(op)) { count('(none)'); return; }
    const code = op[0];
    count(code);
    switch (code) {
      case OP.MULTI:
        for (const x of Array.isArray(op[1]) ? op[1] : []) apply(x);
        return;
      case OP.CREATE_PAGE: {
        const id = op[1], type = num(op[3]);
        if (typeof id !== 'string') return;
        const prev = pages.get(id);
        pages.set(id, { type: Number.isFinite(type) ? type : PAGE.SLIDE, created: prev ? prev.created : entry, deleted: null });
        if (!Number.isFinite(type) || type === PAGE.SLIDE) addSlide(id, num(op[2]));
        return;
      }
      case OP.DELETE_PAGE: {
        const id = typeof op[4] === 'string' ? op[4] : null, type = num(op[2]);
        const pg = id != null ? pages.get(id) : null;
        if (pg) pg.deleted = entry;
        if (type === PAGE.SLIDE || (pg && pg.type === PAGE.SLIDE) || (!pg && !Number.isFinite(type))) {
          const sid = id != null ? id : order[num(op[1])];
          for (const b of boxList) if (b.slide === sid) clear(b);
          removeSlide(id, num(op[1]));
        }
        return;
      }
      case OP.MOVE_PAGE: {
        const from = num(op[1]), to = num(op[2]), type = num(op[3]);
        if (Number.isFinite(type) && type !== PAGE.SLIDE) return;
        if (!(from >= 0 && from < order.length && to >= 0)) return;
        const [id] = order.splice(from, 1);
        order.splice(Math.min(to, order.length), 0, id);
        changed = true;
        return;
      }
      case OP.CREATE_OBJECT: {
        const id = op[1];
        if (typeof id !== 'string') return;
        const tr = Array.isArray(op[3]) ? op[3] : [];
        const page = typeof op[5] === 'string' ? op[5] : null;
        const prev = objects.get(id);
        objects.set(id, { page: page || (prev && prev.page) || null, type: op[2], ph: num(prop(op[4], 54)), x: num(tr[4]) || 0, y: num(tr[5]) || 0, z: prev ? prev.z : nObj++, created: entry, deleted: null });
        created.add(id);
        if (page) classify(page);
        return;
      }
      case OP.DELETE_OBJECTS: {
        for (const id of Array.isArray(op[1]) ? op[1] : [op[1]]) {
          if (typeof id !== 'string') continue;
          const o = objects.get(id);
          if (o) o.deleted = entry;
          for (const b of boxesOf(id)) clear(b);
        }
        return;
      }
      case OP.INSERT_TEXT: {
        const s = typeof op[4] === 'string' ? op[4] : '';
        const at = num(op[3]);
        if (!s || !(at >= 0) || !emitText) return;
        const b = box(op[1], op[2]);
        if (!b) return;
        const ins = { ty: 'is', ibi: at + 1, s };
        if (created.has(b.object) && !b.text) { const cp = copySource(b, s); if (cp) ins.cp = cp; }
        out.push(wrap(b.tab, ins));
        const i = Math.min(at, b.text.length);
        b.text = b.text.slice(0, i) + s + b.text.slice(i);
        return;
      }
      case OP.DELETE_TEXT: {
        const st = num(op[3]), en = num(op[4]);
        if (!(st >= 0) || !(en > st) || !emitText) return;
        const b = box(op[1], op[2]);
        if (!b || !b.text.length) return;
        out.push(wrap(b.tab, { ty: 'ds', si: st + 1, ei: en }));
        b.text = b.text.slice(0, st) + b.text.slice(en);
        return;
      }
      case OP.STYLE_TEXT: {
        // Formatting by the writer, for the formatting-order indicator; the styles a new box is made with are not.
        const st = num(op[3]), en = num(op[4]);
        if (!(st >= 0) || !(en > st) || !emitText || created.has(op[1])) return;
        const b = box(op[1], op[2]);
        if (b && b.text.length) out.push(wrap(b.tab, { ty: 'as', st: 'slides_text', si: st + 1, ei: Math.min(en, b.text.length) }));
        return;
      }
      default:
        if (!KNOWN.has(code) && unknown.length < 20 && !unknown.some(u => u.code === code)) unknown.push({ entry, code, length: op.length });
    }
  }
  function count(code) { const k = String(code); census.set(k, (census.get(k) || 0) + 1); }

  // The snapshot: the presentation's starting pages and objects. Its text is baseline text when the history was
  // consolidated (it starts after revision 1); at revision 1 it holds no text of the writer's.
  const snapOut = [];
  if (raw.snapshot) {
    entry = -1; out = snapOut; emitText = (raw.startRev || 1) > 1; created = new Set();
    const walk = x => { if (isOp(x)) apply(x); else if (Array.isArray(x)) for (const y of x) walk(y); };
    walk(raw.snapshot);
  }
  orders.push({ entry: -1, order: order.slice() });

  emitText = true;
  const changelog = new Array(log.length);
  for (let i = 0; i < log.length; i++) {
    const row = log[i];
    entry = i; out = []; created = new Set(); changed = false;
    if (Array.isArray(row)) {
      apply(row[0]);
      changelog[i] = [{ ty: 'mlti', mts: out }, row[1], row[2], row[3], row[4], row[5]];
    } else changelog[i] = row;
    if (changed) orders.push({ entry: i, order: order.slice() });
  }

  const slides = [];
  for (const [id, p] of pages) if (p.type === PAGE.SLIDE) slides.push({ id, created: p.created, deleted: p.deleted, inferred: !!p.inferred });
  const deck = {
    boxes: boxList.map(b => ({ tab: b.tab, object: b.object, cell: b.cell, slide: b.slide, notes: b.notes, ph: Number.isFinite(b.ph) ? b.ph : null, x: b.x, y: b.y, z: b.z, created: b.created, ord: b.ord })),
    slides, orders,
    ops: Object.fromEntries([...census.entries()].sort((a, b) => b[1] - a[1])),
    unknownOps: unknown,
  };
  const docs = Object.assign({}, raw, { kind: 'docs-changelog', app: 'slides', changelog, snapshot: snapOut.length ? [snapOut] : null });
  return { docs, deck };
}

// Reading order on a slide: titles first, then the slide's own order of objects (the order they were made in, which is
// the order Google's text export lists them in: a slide built in columns reads column by column); table cells in row
// and column order.
export function readingOrder(a, b) {
  const ta = TITLE_PH.has(a.ph) ? 0 : 1, tb = TITLE_PH.has(b.ph) ? 0 : 1;
  if (ta !== tb) return ta - tb;
  if (a.object === b.object) return cellKey(a.cell) < cellKey(b.cell) ? -1 : cellKey(a.cell) > cellKey(b.cell) ? 1 : 0;
  const za = Number.isFinite(a.z) ? a.z : 1e9 + a.ord, zb = Number.isFinite(b.z) ? b.z : 1e9 + b.ord;
  return za - zb || a.ord - b.ord;
}
const cellKey = c => (Array.isArray(c) ? c.map(v => String(v).padStart(6, '0')).join(',') : String(c == null ? '' : c));
export const isTitleBox = b => TITLE_PH.has(b.ph);

// The slides' order after entry k, from deck.orders.
export function orderAt(orders, k) {
  let lo = 0, hi = orders.length - 1, best = orders[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (orders[mid].entry <= k) { best = orders[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return best ? best.order : [];
}

// A Slides operation without what the engine never reads: style values, list styles, theme colours, image sources and
// file names. Text, objects, pages and their placeholder types stay.
export function slimSlidesOp(op) {
  if (!isOp(op)) return op;
  switch (op[0]) {
    case OP.MULTI: return [OP.MULTI, Array.isArray(op[1]) ? op[1].map(slimSlidesOp) : op[1]];
    case OP.STYLE_TEXT: return op.slice(0, 5);
    case OP.CREATE_PAGE: return op.slice(0, 4);
    case OP.CREATE_OBJECT: {
      const ph = prop(op[4], 54);
      return [OP.CREATE_OBJECT, op[1], op[2], op[3], ph == null ? [] : [54, ph], op[5]];
    }
    case OP.INSERT_TEXT: return op.slice(0, 5);
    case OP.DELETE_OBJECTS: case OP.DELETE_PAGE: case OP.MOVE_PAGE: case OP.DELETE_TEXT: return op;
    default: return [op[0]];
  }
}

// mapText(text) -> text, applied to the text of every insertion (the anonymiser's letter substitution); ids stay.
export function slimSlidesRaw(raw, mapText = null) {
  const one = op => {
    const s = slimSlidesOp(op);
    if (!mapText || !isOp(s)) return s;
    if (s[0] === OP.MULTI && Array.isArray(s[1])) return [OP.MULTI, s[1].map(one)];
    if (s[0] === OP.INSERT_TEXT && typeof s[4] === 'string') return [s[0], s[1], s[2], s[3], mapText(s[4])];
    return s;
  };
  const snap = x => (isOp(x) ? one(x) : Array.isArray(x) ? x.map(snap) : x);
  return Object.assign({}, raw, {
    changelog: (raw.changelog || []).map(e => (Array.isArray(e) ? [one(e[0]), e[1], e[2], e[3], e[4], e[5]] : e)),
    snapshot: raw.snapshot ? snap(raw.snapshot) : null,
  });
}
