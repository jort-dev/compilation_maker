// Media grid: thumbnails in compilation order, selection, drag-to-reorder with live preview,
// sorting.
import { state, emit, on, checkpoint, playsAsVideo } from './state.js';
import { h, icon, iconBtn, fmtDur, naturalCompare, clamp } from './util.js';
import { thumbs, loadThumb } from './media.js';
import { menu, confirmDialog } from './ui.js';

const SORTS = [
  { key: 'name', label: 'Name', icon: 'hash', fn: (a, b) => naturalCompare(a.name, b.name) },
  { key: 'date', label: 'Date taken', icon: 'film', fn: (a, b) => a.date - b.date || naturalCompare(a.name, b.name) },
  { key: 'size', label: 'File size', icon: 'sliders', fn: (a, b) => a.size - b.size },
  { key: 'type', label: 'Photos first', icon: 'image', fn: (a, b) => (playsAsVideo(a) - playsAsVideo(b)) || naturalCompare(a.name, b.name) },
  { key: 'duration', label: 'Clip length', icon: 'clapper', fn: (a, b) => (a.duration || a.live?.duration || 0) - (b.duration || b.live?.duration || 0) },
];

export class MediaPanel {
  constructor(host, { onAdd, onSamples, onRemove, onActivate, onAllSettings }) {
    this.onAllSettings = onAllSettings;
    this.onActivate = onActivate;
    this.host = host;
    this.onAdd = onAdd;
    this.onSamples = onSamples;
    this.onRemove = onRemove;
    this.tiles = new Map(); // id -> element
    this.anchor = null;
    this.current = null;
    this.build();
    on('media', () => this.render());
    on('selection', () => this.renderSelection());
  }

  build() {
    this.count = h('span.panel-title');
    this.sortBtn = iconBtn('sort', 'Sort', (e) => this.sortMenu(e.currentTarget));
    const addBtn = iconBtn('plus', 'Add photos & videos', () => this.onAdd());
    this.allBtn = iconBtn('sliders', 'Settings for all items', () => this.onAllSettings?.());
    this.head = h('div.panel-head', null, this.count, h('div.grow'), this.allBtn, this.sortBtn, addBtn);
    this.grid = h('div.grid', { role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Media' });
    this.empty = h('div.panel-empty', null,
      h('button.drop-card.small', { type: 'button', onclick: () => this.onAdd() },
        icon('image', 28), h('strong', null, 'Add photos & videos'), h('span.muted', null, 'or drop them here')),
      h('button.btn.ghost.small', { type: 'button', onclick: () => this.onSamples() }, icon('sparkles', 15), 'Generate samples'));
    this.scroller = h('div.grid-scroll', null, this.grid);
    this.host.append(this.head, this.scroller, this.empty);
    this.grid.addEventListener('pointerdown', (e) => this.down(e));
  }

  render() {
    const media = state.media;
    this.host.classList.toggle('is-empty', media.length === 0);
    this.count.textContent = media.length ? `${media.length} item${media.length === 1 ? '' : 's'}` : 'Media';
    const seen = new Set();
    media.forEach((m, i) => {
      let el = this.tiles.get(m.id);
      if (!el) { el = this.tile(m); this.tiles.set(m.id, el); }
      this.updateTile(el, m, i);
      seen.add(m.id);
      if (this.grid.children[i] !== el) this.grid.insertBefore(el, this.grid.children[i] || null);
    });
    for (const [id, el] of this.tiles) if (!seen.has(id)) { el.remove(); this.tiles.delete(id); }
    this.renderSelection();
  }

  tile(m) {
    const img = h('img', { alt: '', draggable: false });
    const el = h('div.tile', { role: 'option', dataset: { id: m.id }, tabIndex: -1 },
      h('div.tile-img', null, img),
      h('span.tile-num'),
      h('span.tile-badges'),
      h('span.tile-check', null, icon('check', 12)));
    const setImg = (t) => { if (t) img.src = t.src; };
    const t = thumbs.get(m.id);
    if (t) setImg(t); else loadThumb(m.id).then(setImg);
    return el;
  }

  updateTile(el, m, i) {
    el.querySelector('.tile-num').textContent = i + 1;
    el.title = m.name;
    const badges = el.querySelector('.tile-badges');
    const parts = [];
    if (m.live) parts.push(h('span.badge' + (m.s.useLive ? '.on' : ''), { 'data-tip': m.s.useLive ? 'Live photo: plays motion' : 'Live photo: still' }, icon('live', 12)));
    if (m.type === 'video') parts.push(h('span.badge', null, icon('film', 11), fmtDur(m.duration)));
    else if (m.s.zoom && !playsAsVideo(m)) parts.push(h('span.badge.ghost', { 'data-tip': 'Slow zoom' }, icon('zoomIn', 11)));
    badges.replaceChildren(...parts);
  }

  renderSelection() {
    const sel = new Set(state.ui.selMedia);
    for (const [id, el] of this.tiles) {
      el.classList.toggle('selected', sel.has(id));
      el.setAttribute('aria-selected', String(sel.has(id)));
    }
  }

  setCurrent(id) {
    if (id === this.current) return;
    if (this.current) this.tiles.get(this.current)?.classList.remove('current');
    this.current = id;
    if (id) this.tiles.get(id)?.classList.add('current');
  }

  reveal(id) {
    this.tiles.get(id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  select(id, e) {
    const ids = state.media.map((m) => m.id);
    let sel = new Set(state.ui.selMedia);
    if (e?.shiftKey && this.anchor && ids.includes(this.anchor)) {
      const a = ids.indexOf(this.anchor), b = ids.indexOf(id);
      if (!(e.ctrlKey || e.metaKey)) sel = new Set();
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) sel.add(ids[i]);
    } else if (e?.ctrlKey || e?.metaKey) {
      if (sel.has(id)) sel.delete(id); else sel.add(id);
      this.anchor = id;
    } else {
      sel = new Set([id]);
      this.anchor = id;
    }
    state.ui.selMedia = ids.filter((x) => sel.has(x));
    emit('selection');
  }

  // ---------- sorting ----------
  sortMenu(anchor) {
    const items = [
      { heading: 'Sort by' },
      ...SORTS.map((s) => ({ label: s.label, icon: s.icon, checked: !state.manualOrder && state.sortKey === s.key, onClick: () => this.sort(s.key) })),
      { sep: true },
      { label: 'Shuffle', icon: 'shuffle', onClick: () => this.sort('shuffle') },
      { label: 'Reverse order', icon: 'sort', onClick: () => this.sort('reverse') },
    ];
    menu(anchor, items, { align: 'end' });
  }

  async sort(key) {
    if (state.manualOrder && key !== 'reverse') {
      const ok = await confirmDialog('Replace your manual order?', 'You arranged items by hand. Sorting will change that order (you can undo).', { ok: 'Sort' });
      if (!ok) return;
    }
    checkpoint();
    const m = [...state.media];
    if (key === 'shuffle') {
      for (let i = m.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [m[i], m[j]] = [m[j], m[i]]; }
      state.sortKey = 'shuffle';
      state.manualOrder = false;
    } else if (key === 'reverse') {
      m.reverse();
    } else {
      const s = SORTS.find((x) => x.key === key);
      m.sort(s.fn);
      state.sortKey = key;
      state.manualOrder = false;
    }
    this.animate(() => { state.media = m; emit('media'); });
  }

  /** FLIP animation around a DOM-changing callback */
  animate(change) {
    const before = new Map();
    for (const [id, el] of this.tiles) before.set(id, el.getBoundingClientRect());
    change();
    for (const [id, el] of this.tiles) {
      const a = before.get(id);
      if (!a || el.classList.contains('dragging')) continue;
      const b = el.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (!dx && !dy) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.7,.3,1)' });
    }
  }

  // ---------- pointer: select / drag ----------
  down(e) {
    const tile = e.target.closest('.tile');
    if (!tile || e.button !== 0) return;
    const id = tile.dataset.id;
    const x0 = e.clientX, y0 = e.clientY;
    let drag = null, canceled = false;
    const wasSelected = state.ui.selMedia.includes(id);
    if (!wasSelected || e.shiftKey || e.ctrlKey || e.metaKey) this.select(id, e);

    const move = (ev) => {
      if (!drag) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        drag = this.startDrag(id, tile, ev);
      }
      this.dragMove(drag, ev);
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', key, true);
      if (drag) this.endDrag(drag, true);
      else if (!canceled && !(ev.shiftKey || ev.ctrlKey || ev.metaKey)) {
        if (wasSelected) this.select(id, ev);
        this.onActivate?.(id);
      }
    };
    const key = (ev) => {
      if (ev.key === 'Escape' && drag) {
        ev.stopPropagation();
        this.endDrag(drag, false);
        drag = null;
        canceled = true;
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', key, true);
  }

  startDrag(id, tile, ev) {
    const ids = state.ui.selMedia.includes(id) ? [...state.ui.selMedia] : [id];
    const r = tile.getBoundingClientRect();
    const img = tile.querySelector('img');
    const ghost = h('div.drag-ghost', null,
      ids.length > 1 ? h('div.ghost-stack') : null,
      h('img', { src: img.src, alt: '' }),
      ids.length > 1 ? h('span.ghost-count', null, ids.length) : null);
    ghost.style.width = r.width + 'px';
    ghost.style.height = r.height + 'px';
    document.body.append(ghost);
    document.body.classList.add('is-dragging');
    const dragSet = new Set(ids);
    for (const d of ids) this.tiles.get(d)?.classList.add('dragging');
    const original = state.media.map((m) => m.id);
    return { ids, dragSet, ghost, ox: ev.clientX - r.left, oy: ev.clientY - r.top, original, order: original, scrollTimer: null, lastEv: ev };
  }

  dragMove(d, ev) {
    d.lastEv = ev;
    d.ghost.style.transform = `translate(${ev.clientX - d.ox}px, ${ev.clientY - d.oy}px) rotate(-2deg)`;
    // auto scroll near edges
    const sr = this.scroller.getBoundingClientRect();
    const edge = 40;
    const speed = ev.clientY < sr.top + edge ? -1 : ev.clientY > sr.bottom - edge ? 1 : 0;
    if (speed && !d.scrollTimer) {
      d.scrollTimer = setInterval(() => { this.scroller.scrollTop += speed * 12; this.dragMove(d, d.lastEv); }, 16);
    } else if (!speed && d.scrollTimer) { clearInterval(d.scrollTimer); d.scrollTimer = null; }

    // target index among the non-dragged tiles
    const others = d.order.filter((id) => !d.dragSet.has(id));
    let idx = others.length;
    for (let i = 0; i < others.length; i++) {
      const r = this.tiles.get(others[i]).getBoundingClientRect();
      if (ev.clientY < r.top) { idx = i; break; }
      if (ev.clientY <= r.bottom && ev.clientX < r.left + r.width / 2) { idx = i; break; }
    }
    const newOrder = [...others.slice(0, idx), ...d.ids, ...others.slice(idx)];
    if (newOrder.join() === d.order.join()) return;
    d.order = newOrder;
    this.animate(() => {
      newOrder.forEach((id, i) => {
        const el = this.tiles.get(id);
        if (this.grid.children[i] !== el) this.grid.insertBefore(el, this.grid.children[i] || null);
        el.querySelector('.tile-num').textContent = i + 1;
      });
    });
  }

  endDrag(d, commit) {
    clearInterval(d.scrollTimer);
    d.ghost.remove();
    document.body.classList.remove('is-dragging');
    for (const id of d.ids) this.tiles.get(id)?.classList.remove('dragging');
    if (commit && d.order.join() !== d.original.join()) {
      checkpoint();
      const byId = new Map(state.media.map((m) => [m.id, m]));
      state.media = d.order.map((id) => byId.get(id));
      state.manualOrder = true;
      emit('media');
    } else {
      // restore DOM order
      this.animate(() => this.render());
    }
  }

  /** Move items (ids) so the first lands at 1-based position pos */
  moveTo(ids, pos) {
    const set = new Set(ids);
    const moving = state.media.filter((m) => set.has(m.id));
    const rest = state.media.filter((m) => !set.has(m.id));
    const idx = clamp(Math.round(pos) - 1, 0, rest.length);
    checkpoint();
    this.animate(() => {
      state.media = [...rest.slice(0, idx), ...moving, ...rest.slice(idx)];
      state.manualOrder = true;
      emit('media');
    });
  }
}
