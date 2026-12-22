// Generic UI pieces: tooltips, popovers/menus, modals, confirm dialogs, toasts, segmented controls.
import { h, icon } from './util.js';
import { keyLabel } from './keys.js';

// ---------- tooltips ----------
let tipEl, tipTimer, tipTarget;
export function initTooltips() {
  tipEl = h('div.tooltip', { role: 'tooltip' });
  document.body.append(tipEl);
  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (t === tipTarget) return;
    hideTip();
    if (!t || !t.dataset.tip) return;
    tipTarget = t;
    tipTimer = setTimeout(() => showTip(t), 350);
  });
  document.addEventListener('pointerdown', hideTip, true);
  document.addEventListener('keydown', hideTip, true);
  window.addEventListener('blur', hideTip);
}
function showTip(t) {
  if (!t.isConnected) return;
  const [label, fixedKey] = t.dataset.tip.split('  ');
  const key = t.dataset.keyAction ? keyLabel(t.dataset.keyAction) : fixedKey;
  tipEl.replaceChildren(label, key ? h('kbd', null, key) : '');
  tipEl.classList.add('show');
  const r = t.getBoundingClientRect();
  const tr = tipEl.getBoundingClientRect();
  let top = r.bottom + 8;
  if (t.dataset.tipPos === 'top' || top + tr.height > innerHeight - 4) top = r.top - tr.height - 8;
  let left = r.left + r.width / 2 - tr.width / 2;
  left = Math.max(6, Math.min(innerWidth - tr.width - 6, left));
  tipEl.style.transform = `translate(${left}px, ${top}px)`;
}
function hideTip() {
  clearTimeout(tipTimer);
  tipTarget = null;
  tipEl?.classList.remove('show');
}

// ---------- popovers ----------
let openPop = null;
/**
 * Show a popover anchored to `anchor`. content: Node. Returns {close, el, place}, or null when
 * the anchor's own popover was open: clicking the same button again closes it (toggle).
 */
export function popover(anchor, content, { align = 'start', side = 'bottom', cls = '' } = {}) {
  if (openPop && openPop.anchor === anchor) { openPop.close(); return null; }
  closePopover();
  const el = h('div.popover' + (cls ? '.' + cls : ''), { role: 'dialog' }, content);
  document.body.append(el);
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const pr = el.getBoundingClientRect();
    let top = side === 'top' ? r.top - pr.height - 8 : r.bottom + 8;
    if (side === 'bottom' && top + pr.height > innerHeight - 8) top = r.top - pr.height - 8;
    if (side === 'top' && top < 8) top = r.bottom + 8;
    let left = align === 'end' ? r.right - pr.width : align === 'center' ? r.left + r.width / 2 - pr.width / 2 : r.left;
    left = Math.max(8, Math.min(innerWidth - pr.width - 8, left));
    el.style.left = left + 'px';
    el.style.top = Math.max(8, top) + 'px';
  };
  place();
  const ro = new ResizeObserver(place);
  ro.observe(el);
  requestAnimationFrame(() => el.classList.add('show'));
  anchor.classList.add('active');
  const onDown = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  setTimeout(() => document.addEventListener('pointerdown', onDown, true));
  document.addEventListener('keydown', onKey, true);
  function close() {
    if (openPop !== api) return;
    openPop = null;
    ro.disconnect();
    anchor.classList.remove('active');
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    el.classList.remove('show');
    setTimeout(() => el.remove(), 150);
  }
  const api = { close, el, place, anchor };
  openPop = api;
  return api;
}
export function closePopover() { openPop?.close(); }
export const popoverOpen = () => !!openPop;

/**
 * Menu: items [{label, icon, onClick, danger, checked, hint, sep, heading, tip}]
 * {toggle: bool} renders a switch; clicking flips it (onClick(newValue)) and keeps the menu open.
 */
export function menu(anchor, items, opts) {
  const list = h('div.menu', { role: 'menu' });
  for (const it of items) {
    if (it.sep) { list.append(h('div.menu-sep')); continue; }
    if (it.heading) { list.append(h('div.menu-heading', null, it.heading)); continue; }
    if (it.toggle !== undefined) {
      let on = !!it.toggle;
      const sw = h('span.menu-switch' + (on ? '.on' : ''));
      const btn = h('button.menu-item', {
        type: 'button', role: 'menuitemcheckbox', 'aria-checked': String(on), 'data-tip': it.tip || null,
        onclick: () => { on = !on; sw.classList.toggle('on', on); btn.setAttribute('aria-checked', String(on)); it.onClick?.(on); },
      }, it.icon ? icon(it.icon, 16) : h('span.menu-ic'), h('span.menu-label', null, it.label), sw);
      list.append(btn);
      continue;
    }
    list.append(h('button.menu-item' + (it.danger ? '.danger' : '') + (it.checked ? '.checked' : ''), {
      type: 'button', role: 'menuitem', disabled: it.disabled,
      onclick: () => { pop.close(); it.onClick?.(); },
    },
    it.icon ? icon(it.icon, 16) : h('span.menu-ic'),
    h('span.menu-label', null, it.label),
    it.checked ? icon('check', 14) : it.hint ? h('kbd', null, it.hint) : null));
  }
  const pop = popover(anchor, list, opts);
  return pop;
}

// ---------- modal ----------
let modalStack = [];
export function modal(title, body, { wide = false, onClose } = {}) {
  const close = () => {
    modalStack = modalStack.filter((m) => m !== api);
    back.classList.remove('show');
    document.removeEventListener('keydown', onKey, true);
    setTimeout(() => back.remove(), 160);
    onClose?.();
  };
  const onKey = (e) => {
    if (modalStack[modalStack.length - 1] !== api) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  };
  const dlg = h('div.modal' + (wide ? '.wide' : ''), { role: 'dialog', 'aria-modal': 'true' },
    h('div.modal-head', null, h('h2', null, title), h('button.ibtn', { type: 'button', 'aria-label': 'Close', onclick: close }, icon('x'))),
    h('div.modal-body', null, body));
  const back = h('div.modal-back', { onpointerdown: (e) => { if (e.target === back) close(); } }, dlg);
  document.body.append(back);
  document.addEventListener('keydown', onKey, true);
  requestAnimationFrame(() => back.classList.add('show'));
  const api = { close, el: dlg };
  modalStack.push(api);
  return api;
}
export const modalOpen = () => modalStack.length > 0;

export function confirmDialog(title, text, { ok = 'OK', cancel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const okBtn = h('button.btn' + (danger ? '.danger' : '.primary'), { type: 'button', onclick: () => { result = true; m.close(); } }, ok);
    const body = h('div.confirm', null,
      text ? h('p', null, text) : null,
      h('div.row.end', null, h('button.btn', { type: 'button', onclick: () => m.close() }, cancel), okBtn));
    const m = modal(title, body, { onClose: () => resolve(result) });
    setTimeout(() => okBtn.focus(), 50);
  });
}

// ---------- toasts ----------
let toastWrap;
export function toast(text, { type = 'info', ms = 2600, action } = {}) {
  if (!toastWrap) { toastWrap = h('div.toasts'); document.body.append(toastWrap); }
  const t = h('div.toast.' + type, null, h('span', null, text),
    action ? h('button.toast-act', { type: 'button', onclick: () => { action.fn(); t.remove(); } }, action.label) : null);
  toastWrap.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 250); }, ms);
}

// ---------- form controls ----------
/** Segmented control. options: [{value,label,tip,badge}] */
export function segmented(options, value, onChange, { small = false } = {}) {
  const wrap = h('div.seg' + (small ? '.small' : ''), { role: 'radiogroup' });
  const render = (val) => {
    wrap.replaceChildren(...options.map((o) => h('button.seg-btn' + (o.value === val ? '.on' : '') + (o.mixed ? '' : ''), {
      type: 'button', role: 'radio', 'aria-checked': String(o.value === val), 'data-tip': o.tip || null,
      onclick: () => { render(o.value); onChange(o.value); },
    }, o.label, o.badge ? h('span.seg-badge', null, o.badge) : null)));
  };
  render(value);
  wrap.set = render;
  return wrap;
}

export function toggle(checked, onChange, { mixed = false, label } = {}) {
  const input = h('input', { type: 'checkbox', role: 'switch' });
  input.checked = !!checked;
  input.indeterminate = mixed;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label.switch', null, input, h('span.track', null, h('span.knob')), label ? h('span.switch-label', null, label) : null);
}

export function field(label, control, hint) {
  return h('div.field', null, h('div.field-label', null, label, hint ? h('span.hint', { 'data-tip': hint }, icon('info', 13)) : null), control);
}
