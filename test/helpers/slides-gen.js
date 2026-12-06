// Synthetic Google Slides histories, in the shape of the changelog the presentation's revisions/load returns (see the
// vocabulary at the top of src/engine/slides.js). The generator also keeps every box's intended text, so a test can
// compare what the engine rebuilds with what was written. Synthetic data only.

export const DECK = '1PrEsEnTaTiOnIdAbCdEfGhIjKlMnOpQrStUvWxYz0123';

const T0 = Date.UTC(2026, 0, 5, 9, 0, 0);
const TITLE_TR = [2.8402, 0, 0, 0.1909, 12468, 17801];
const BODY_TR = [2.8402, 0, 0, 1.1388, 12468, 46099];
const NOTES_TR = [1.8288, 0, 0, 1.3716, 27432, 173736];

export class SlidesGen {
  constructor(opts = {}) {
    this.uid = opts.uid || '101';
    this.sid = opts.sid || 'sess1';
    this.t = opts.t0 || T0;
    this.rev = (opts.startRev || 1) - 1;
    this.startRev = opts.startRev || 1;
    this.seq = 0;
    this.n = 0;
    this.log = [];
    this.text = new Map();      // objectId -> text
    this.order = [];            // slide ids in presentation order
    this.slidesOf = new Map();  // slideId -> { slide, title, body, notes }
    // The theme's pages, as a new presentation's snapshot lists them.
    this.snapshot = opts.snapshot || [[[12, 'm', 0, 2, []], [12, 'l', 0, 1, []]]];
  }

  id() { return 'g' + (++this.n).toString(36) + '_0_' + this.n; }

  // One entry holding the given operations (several are wrapped in [4, [...]], as Slides does).
  entry(ops, { gap = 200, uid = this.uid } = {}) {
    this.t += gap;
    this.rev++;
    const m = ops.length === 1 ? ops[0] : [4, ops];
    this.log.push([m, this.t, uid, this.rev, this.sid, this.seq++]);
    return this;
  }

  // The operations that create a title-and-body slide with a speaker-notes box, and the new ids.
  slideOps(index) {
    const ids = { slide: this.id(), title: this.id(), body: this.id(), notes: this.id() };
    const ops = [
      [12, ids.slide, index, 0, [1, 'simple-light-2']],
      [18, [ids.slide], [], [2, 'TITLE_AND_BODY'], []],
      [3, ids.title, 108, TITLE_TR, [55, 0, 54, 15], ids.slide],
      [3, ids.body, 108, BODY_TR, [55, 0, 54, 1], ids.slide],
      [3, ids.notes, 108, NOTES_TR, [55, 1, 54, 1], ids.slide + ':notes'],
    ];
    return { ids, ops };
  }

  addSlide(index = this.order.length, opts = {}) {
    const { ids, ops } = this.slideOps(index);
    this.entry(ops, opts);
    this.order.splice(index, 0, ids.slide);
    this.slidesOf.set(ids.slide, ids);
    for (const k of ['title', 'body', 'notes']) this.text.set(ids[k], '');
    return ids;
  }

  // A text box of its own on a slide (not a placeholder).
  addBox(slide, { x = 50000, y = 120000, opts = {} } = {}) {
    const id = this.id();
    this.entry([[3, id, 108, [1, 0, 0, 1, x, y], [55, 0], slide]], opts);
    this.text.set(id, '');
    return id;
  }

  type(obj, s, { at, per = 1, gap = 180 } = {}) {
    let pos = at == null ? this.text.get(obj).length : at;
    for (let i = 0; i < s.length; i += per) {
      const part = s.slice(i, i + per);
      this.entry([[15, obj, null, pos, part]], { gap });
      this.text.set(obj, this.text.get(obj).slice(0, pos) + part + this.text.get(obj).slice(pos));
      pos += part.length;
    }
    return this;
  }

  paste(obj, s, { at, gap = 4000 } = {}) { return this.type(obj, s, { at, per: s.length, gap }); }

  del(obj, start, end, opts = {}) {
    this.entry([[16, obj, null, start, end]], opts);
    const t = this.text.get(obj);
    this.text.set(obj, t.slice(0, start) + t.slice(end));
    return this;
  }

  style(obj, start, end) { return this.entry([[17, obj, null, start, end, [1, 1]]]); }

  deleteObjects(ids) {
    this.entry([[0, ids]]);
    for (const id of ids) this.text.delete(id);
    return this;
  }

  deleteSlide(slide) {
    const index = this.order.indexOf(slide);
    this.entry([[13, index, 0, null, slide]]);
    this.order.splice(index, 1);
    const ids = this.slidesOf.get(slide);
    if (ids) for (const k of ['title', 'body', 'notes']) this.text.delete(ids[k]);
    return this;
  }

  move(from, to) {
    this.entry([[14, from, to, 0]]);
    const [id] = this.order.splice(from, 1);
    this.order.splice(to, 0, id);
    return this;
  }

  // Slide > Duplicate slide: a new slide after the original, with the same boxes and their text, in one save.
  duplicate(slide) {
    const src = this.slidesOf.get(slide);
    const index = this.order.indexOf(slide) + 1;
    const { ids, ops } = this.slideOps(index);
    for (const k of ['title', 'body', 'notes']) {
      const s = this.text.get(src[k]);
      if (s) ops.push([15, ids[k], null, 0, s]);
      this.text.set(ids[k], s);
    }
    this.entry(ops, { gap: 1500 });
    this.order.splice(index, 0, ids.slide);
    this.slidesOf.set(ids.slide, ids);
    return ids;
  }

  build(extra = {}) {
    return Object.assign({
      kind: 'slides-changelog', app: 'slides', docId: DECK,
      revCount: this.rev, startRev: this.startRev, consolidated: this.startRev > 1,
      snapshot: this.snapshot, changelog: this.log,
      tiles: [{ start: this.startRev, end: this.rev, endMillis: this.t, users: [this.uid] }],
      userMap: { [this.uid]: { name: 'Sample Student', color: '#123456' } },
      fetchedAt: this.t + 60000,
    }, extra);
  }
}
