// Find in every version: searches the text as it stood after every entry of the history, including text that was later
// deleted or rewritten. Docs' own Find sees only the current text, and Google's version history has no search at all.
//
// A result is a passage: one place where the text stood, identified by the characters that spelled it (the character
// identities of replay.js). A word that sat in the essay for 400 steps is one passage, with the step it appeared and the
// step it went (if it went). The same characters can spell it again later (the words between them inserted and then
// deleted again): that is the same passage, with a second span of steps. And text replaced by the same text at the same
// place in one entry (streaming dictation rewriting its phrase, a suggestion accepted, a restored version) carries on as
// the same passage, spelled by the new characters from then on.
//
// The search sweeps the history once. Deleted characters stay in each tab's sequence as tombstones, so the text after
// entry k is the characters with ins <= k < del, in sequence order. A passage can only appear at entry k next to a
// character entry k inserted or deleted, so after each entry only the few characters around its changes are searched
// (a Fenwick tree over each tab's sequence counts and finds the visible characters there). Pure: no DOM.

export const MIN_QUERY = 2;
export const MAX_PASSAGES = 1000;
const CONTEXT = 60;            // characters of context on each side of a passage, in the list

// One code unit in, one out, so positions stay put: lower case, curly quotes as straight ones, special spaces, tabs and
// line or paragraph breaks as a space. The other control codes (tables, breaks, markers) never match.
let FOLD = null;
export function foldTable() {
  if (FOLD) return FOLD;
  const f = new Uint16Array(65536);
  for (let c = 0; c < 65536; c++) {
    f[c] = c;
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const l = String.fromCharCode(c).toLowerCase();
    if (l.length === 1) f[c] = l.charCodeAt(0);
  }
  for (let c = 0; c < 0x20; c++) f[c] = 0;
  for (const c of [0x2018, 0x2019, 0x201a, 0x201b, 0x2032, 0x02bc]) f[c] = 0x27;
  for (const c of [0x201c, 0x201d, 0x201e, 0x2033]) f[c] = 0x22;
  for (const c of [9, 10, 0x0b, 0xa0, 0x2002, 0x2003, 0x2007, 0x2009, 0x200a, 0x202f]) f[c] = 0x20;
  return (FOLD = f);
}

// The query as folded codes, or null when there is nothing to search for (under MIN_QUERY characters once trimmed).
export function foldQuery(q) {
  const s = String(q == null ? '' : q).trim();
  if (s.length < MIN_QUERY) return null;
  const F = foldTable();
  const out = new Uint16Array(s.length);
  for (let i = 0; i < s.length; i++) { out[i] = F[s.charCodeAt(i)]; if (!out[i]) return null; }
  return out;
}

// A Fenwick tree over one tab's sequence: how many characters are visible before a position, and where the j-th is.
class Fenwick {
  constructor(n) { this.n = n; this.t = new Int32Array(n + 1); this.top = 1; while (this.top * 2 <= n) this.top *= 2; }
  build(vis) {
    const t = this.t, n = this.n;
    for (let i = 1; i <= n; i++) {
      t[i] += vis[i - 1];
      const j = i + (i & -i);
      if (j <= n) t[j] += t[i];
    }
  }
  add(p, d) { for (let i = p + 1; i <= this.n; i += i & -i) this.t[i] += d; }
  before(p) { let s = 0; for (let i = p; i > 0; i -= i & -i) s += this.t[i]; return s; }
  select(j) {            // the position of the j-th visible character (0-based)
    let pos = 0, rem = j + 1;
    for (let step = this.top; step > 0; step >>= 1) {
      const q = pos + step;
      if (q <= this.n && this.t[q] < rem) { pos = q; rem -= this.t[q]; }
    }
    return pos;
  }
}

// A: the analysis (analyse.js). Returns { query, passages, truncated, inFinal, removed }, the passages in the order they
// first appeared. Each passage: { tab (index into A.tabs), spans ([from, to, ids]: the entries after which it stood,
// from inclusive, to exclusive, and the characters that spelled it then; from -1 when it was there when the history
// begins, to >= entries.n when it is in the final text; one span's to equals the next one's from where it carried on in
// new characters), start (first from), appeared (the from of each span that is a fresh appearance), inFinal, origin
// (the most common origin of its first characters), author (user index, -1 for baseline text), before, text, after (the
// text around it as it last stood) }.
export function searchHistory(A, query, opts = {}) {
  const P = foldQuery(query);
  const res = { query: String(query == null ? '' : query).trim(), passages: [], truncated: false, inFinal: 0, removed: 0 };
  if (!P) return res;
  const m = P.length, max = opts.max || MAX_PASSAGES;
  const F = foldTable();
  const C = A.chars, n = A.entries.n, tabs = A.tabs;
  const { code, ins, del } = C;
  const vis = (id, k) => ins[id] <= k && del[id] > k;

  // Where each character sits, and the characters each entry made visible or hid (a compressed list per entry).
  const tabOf = new Int32Array(C.n).fill(-1), posOf = new Int32Array(C.n);
  const off = new Int32Array(n + 1);
  for (let ti = 0; ti < tabs.length; ti++) {
    const seq = tabs[ti].seq;
    for (let p = 0; p < seq.length; p++) {
      const id = seq[p];
      tabOf[id] = ti; posOf[id] = p;
      const a = ins[id], d = del[id];
      if (a >= d) continue;                        // never visible: inserted and deleted by the same entry
      if (a >= 0 && a < n) off[a + 1]++;
      if (d < n) off[d + 1]++;
    }
  }
  for (let k = 0; k < n; k++) off[k + 1] += off[k];
  const ev = new Int32Array(off[n]);
  {
    const fill = off.slice(0, n);
    for (let ti = 0; ti < tabs.length; ti++) for (const id of tabs[ti].seq) {
      const a = ins[id], d = del[id];
      if (a >= d) continue;
      if (a >= 0 && a < n) ev[fill[a]++] = id;
      if (d < n) ev[fill[d]++] = id;
    }
  }

  // The text when the history begins (baseline text, entry -1).
  const fen = tabs.map(t => new Fenwick(t.seq.length));
  const count = new Int32Array(tabs.length);
  tabs.forEach((t, ti) => {
    const v = new Uint8Array(t.seq.length);
    for (let p = 0; p < v.length; p++) if (vis(t.seq[p], -1)) { v[p] = 1; count[ti]++; }
    fen[ti].build(v);
  });

  const byKey = new Map(), passages = [];
  const endsAt = new Map();      // entry -> passages whose current span ends there
  const pending = new Map();     // `${tab}:${rank}` -> a passage the current entry ended, by where it stood just before
  let stop = false;
  // The end of a passage that stands after entry k: the first later entry that deletes one of its characters or puts a
  // character back between them.
  const endOf = (ids, ti, k) => {
    let e = 0x7fffffff;
    for (let i = 0; i < ids.length; i++) if (del[ids[i]] < e) e = del[ids[i]];
    const seq = tabs[ti].seq, pL = posOf[ids[ids.length - 1]];
    for (let p = posOf[ids[0]] + 1; p < pL; p++) { const id = seq[p]; if (ins[id] > k && ins[id] < del[id] && ins[id] < e) e = ins[id]; }
    return e;
  };
  const found = (ti, ids, k) => {
    const key = ids[0] + ',' + ids[ids.length - 1];
    const span = [k, endOf(ids, ti, k), Int32Array.from(ids)];
    let p = byKey.get(key);
    // New characters standing where a passage stood until this entry: the same passage, carried on.
    if (!p && pending.size) { p = pending.get(ti + ':' + fen[ti].before(posOf[ids[0]])); if (p) byKey.set(key, p); }
    if (!p) {
      if (passages.length >= max) { res.truncated = true; stop = true; return; }
      p = { tab: ti, spans: [] };
      byKey.set(key, p);
      passages.push(p);
    }
    p.spans.push(span);
    if (span[1] < n) { const l = endsAt.get(span[1]); if (l) l.push(p); else endsAt.set(span[1], [p]); }
  };
  // Every match of P in the visible characters w (ids) after entry k; isNew(first, last) says whether the match did not
  // stand after entry k - 1.
  const match = (ti, w, k, isNew) => {
    const L = w.length;
    for (let o = 0; o + m <= L && !stop; o++) {
      let j = 0;
      while (j < m && F[code[w[o + j]]] === P[j]) j++;
      if (j < m) continue;
      const ids = w.slice(o, o + m);
      if (isNew(posOf[ids[0]], posOf[ids[m - 1]])) found(ti, ids, k);
    }
  };

  tabs.forEach((t, ti) => {
    const w = [];
    for (const id of t.seq) if (vis(id, -1)) w.push(id);
    match(ti, w, -1, () => true);
  });

  // The sweep.
  const changed = tabs.map(() => []);
  const touched = [];
  for (let k = 0; k < n && !stop; k++) {
    if (off[k] === off[k + 1]) continue;
    // The passages this entry ends, by where each stood just before it (the trees still hold the text after k - 1).
    const ending = endsAt.get(k);
    if (ending) {
      for (const p of ending) { const sp = p.spans[p.spans.length - 1]; pending.set(p.tab + ':' + fen[p.tab].before(posOf[sp[2][0]]), p); }
      endsAt.delete(k);
    }
    for (let x = off[k]; x < off[k + 1]; x++) {
      const id = ev[x], ti = tabOf[id];
      if (ti < 0) continue;
      const born = ins[id] === k;
      fen[ti].add(posOf[id], born ? 1 : -1);
      count[ti] += born ? 1 : -1;
      if (!changed[ti].length) touched.push(ti);
      changed[ti].push(posOf[id]);
    }
    for (const ti of touched) {
      const ps = Int32Array.from(changed[ti]).sort();
      changed[ti].length = 0;
      const seq = tabs[ti].seq, f = fen[ti], total = count[ti];
      if (!total) continue;
      // A match that did not stand before entry k holds one of its changes between its first and last character.
      const isNew = (a, b) => {
        let lo = 0, hi = ps.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (ps[mid] < a) lo = mid + 1; else hi = mid; }
        return lo < ps.length && ps[lo] <= b;
      };
      // Windows of visible characters around the changes, by rank: m - 1 on each side of each change, merged.
      let wLo = -1, wHi = -1;
      const flush = () => {
        if (wLo < 0) return;
        const w = [];
        let p = f.select(wLo);
        for (let j = wLo; j <= wHi; j++) {
          if (j > wLo) {
            let q = p + 1, steps = 0;
            while (q < seq.length && steps < 32 && !vis(seq[q], k)) { q++; steps++; }
            p = q < seq.length && vis(seq[q], k) ? q : f.select(j);
          }
          w.push(seq[p]);
        }
        match(ti, w, k, isNew);
      };
      let last = -1;
      for (let i = 0; i < ps.length && !stop; i++) {
        if (ps[i] === last) continue;
        last = ps[i];
        const r = f.before(ps[i]);
        const lo = Math.max(0, r - (m - 1)), hi = Math.min(total - 1, r + (m - 1));
        if (lo > hi) continue;
        if (wLo >= 0 && lo <= wHi + 1) { if (hi > wHi) wHi = hi; continue; }
        flush();
        wLo = lo; wHi = hi;
      }
      if (!stop) flush();
    }
    touched.length = 0;
    pending.clear();
  }

  // Describe each passage: where it was in the order of the text, how it arrived, who wrote it, its context.
  const E = A.entries;
  for (const p of passages) {
    const first = p.spans[0], last = p.spans[p.spans.length - 1];
    p.start = first[0];
    p.appeared = p.spans.filter((sp, i) => i === 0 || sp[0] !== p.spans[i - 1][1]).map(sp => sp[0]);
    p.inFinal = last[1] >= n;
    const oc = new Map(), au = new Map();
    for (const id of first[2]) {
      oc.set(A.origin[id], (oc.get(A.origin[id]) || 0) + 1);
      const u = ins[id] >= 0 ? E.uid[ins[id]] : -1;
      au.set(u, (au.get(u) || 0) + 1);
    }
    p.origin = [...oc.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    p.author = [...au.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    p.pos = posOf[first[2][0]];
    // Its context as it last stood: in the final text if it is there, else just before it went.
    const ids = last[2];
    Object.assign(p, context(C, tabs[p.tab].seq, posOf[ids[0]], posOf[ids[ids.length - 1]], ids, Math.min(n - 1, last[1] - 1)));
    res.passages.push(p);
    if (p.inFinal) res.inFinal++; else res.removed++;
  }
  res.passages.sort((a, b) => a.start - b.start || a.tab - b.tab || a.pos - b.pos);
  return res;
}

// The text of a passage and up to CONTEXT visible characters on each side, after entry k.
function context(C, seq, pF, pL, ids, k) {
  const { code, ins, del } = C;
  const show = c => (c === 10 || c === 0x0b ? ' ¶ ' : c === 0x1c ? ' │ ' : c < 0x20 && c !== 9 ? ' ' : String.fromCharCode(c));
  const before = [], after = [];
  for (let p = pF - 1, steps = 0; p >= 0 && before.length < CONTEXT && steps < 20000; p--, steps++) {
    const id = seq[p];
    if (ins[id] <= k && del[id] > k) before.push(show(code[id]));
  }
  for (let p = pL + 1, steps = 0; p < seq.length && after.length < CONTEXT && steps < 20000; p++, steps++) {
    const id = seq[p];
    if (ins[id] <= k && del[id] > k) after.push(show(code[id]));
  }
  let text = '';
  for (const id of ids) text += show(code[id]);
  return { before: before.reverse().join(''), text, after: after.join('') };
}

// The characters that spell passage p after entry k, or null when it does not stand then.
export function idsAt(p, k) {
  for (const [a, b, ids] of p.spans) { if (a > k) return null; if (k < b) return ids; }
  return null;
}
export const standsAt = (p, k) => idsAt(p, k) != null;
