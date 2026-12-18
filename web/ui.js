// Small DOM helpers and controls (knob, switch, select, slider, fader).
// Each control gets a parameter object p from katana_mk2.json and a memory adapter:
//   io = { get(p) → raw value, set(p, raw), watch(p, fn) }
export const $ = id => document.getElementById(id);
export function el(tag, props = {}, ...kids) {
  const { dataset, style, ...rest } = props;
  const e = Object.assign(document.createElement(tag), rest);
  if (dataset) Object.assign(e.dataset, dataset);
  if (style) e.style.cssText = style;
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const hex = u => [...u].map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
export const rng = p => [p.lo + p.ofs, p.hi + p.ofs];
export const unit = p => (p.u || '').replace(/^raw$/, '').trim();

const XP_TIP = ' — EXPERIMENTAL: not used by the KATANA MkII firmware';
export function label(p) {
  if (p.n && !/^\s*$/.test(p.n)) return p.n;
  const nm = (p.rn || '').toLowerCase().replace(/_/g, ' ');
  return nm ? nm[0].toUpperCase() + nm.slice(1) : '—';
}
export function display(p, raw) {
  if (p.e) { const o = p.e.find(x => x[0] === raw); if (o && o[1]) return o[1]; }
  let v = raw - p.ofs; const u = unit(p);
  if (p.x) {   // scaled display range [min, max, raw steps], e.g. ±12 dB in 0.5 dB steps
    const step = (p.x[1] - p.x[0]) / p.x[2], dec = Number.isInteger(step) ? 0 : Math.min(2, String(step).split('.')[1].length);
    v = (p.x[0] + v * step).toFixed(dec);
    if (dec && p.x[0] < 0 && +v > 0) v = '+' + v;
  }
  return u ? `${v}${/^[%°]/.test(u) ? '' : ' '}${u}` : String(v);
}
// Enum options: hide empty entries (unused by the device), but always show the current value
function options(p, cur) {
  return p.e.filter(([v, l]) => l || v === cur).map(([v, l]) => [v, l || `Value ${v}`]);
}
const isSwitch = p => !p.e?.length ? (p.lo === 0 && p.hi === 1 && p.s !== 2) : (p.e.length === 2 && p.lo === 0 && p.hi === 1);
const isEnum = p => p.e && p.e.length <= 64 && !isSwitch(p) && p.e.filter(x => x[1]).length > 1 && !p.e.every(x => /^-?\d/.test(x[1]));

// ---- Knob -------------------------------------------------------------------
export function knob(p, io, { lab, fmt, curve = 1, size } = {}) {
  const [lo, hi] = rng(p);
  const pt = el('i', { className: 'pt' }), arc = el('i', { className: 'arc' });
  const dial = el('div', { className: 'dial' }, arc, pt);
  const v = el('div', { className: 'v' });
  const root = el('div', { className: 'knob' + (size ? ' ' + size : '') + (p.xp ? ' xp' : ''), tabIndex: 0, title: `${label(p)} — double-click: default, Shift: fine${p.xp ? XP_TIP : ''}` },
    el('div', { className: 'lbl' }, lab ?? label(p)), dial, v);
  let cur = lo, timer = null;
  const t = raw => Math.pow(clamp((raw - lo) / ((hi - lo) || 1), 0, 1), 1 / curve);
  const rawOf = tt => Math.round(lo + (hi - lo) * Math.pow(clamp(tt, 0, 1), curve));
  const show = raw => {
    cur = raw; const a = -135 + 270 * t(raw);
    pt.style.setProperty('--a', a + 'deg'); arc.style.setProperty('--p', t(raw));
    v.textContent = fmt ? fmt(raw) : display(p, raw);
  };
  const push = raw => {
    raw = clamp(raw, lo, hi); if (raw === cur) return; show(raw);
    clearTimeout(timer); timer = setTimeout(() => io.set(p, cur), 15);
  };
  let drag = null;
  dial.onpointerdown = e => { e.preventDefault(); dial.setPointerCapture(e.pointerId); drag = { y: e.clientY, t: t(cur) }; root.focus(); };
  dial.onpointermove = e => { if (drag) push(rawOf(drag.t + (drag.y - e.clientY) / (e.shiftKey ? 800 : 200))); };
  dial.onpointerup = dial.onpointercancel = () => { drag = null; };
  dial.ondblclick = () => push(p.init + p.ofs);
  root.onwheel = e => { e.preventDefault(); push(cur + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 1 : Math.max(1, Math.round((hi - lo) / 50)))); };
  root.onkeydown = e => {
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[e.key];
    if (d) { e.preventDefault(); push(cur + d); }
  };
  if (p.fixed) root.classList.add('dis');
  io.watch(p, () => show(io.get(p)));
  return root;
}

// ---- Switch (toggle look) -----------------------------------------------------
export function toggle(p, io, { lab, on = 'ON', off = 'OFF' } = {}) {
  const b = el('button', { className: 'tgl' + (p.xp ? ' xp' : ''), title: label(p) + (p.xp ? XP_TIP : '') });
  const set = v => { b.classList.toggle('on', !!v); b.textContent = v ? on : off; b.setAttribute('aria-pressed', !!v); };
  b.onclick = () => { const n = io.get(p) ? 0 : 1; set(n); io.set(p, n); };
  io.watch(p, () => set(io.get(p)));
  return lab === null ? b : el('div', { className: 'ctl-sw' + (p.xp ? ' xp' : '') }, el('div', { className: 'lbl' }, lab ?? label(p)), b);
}

// ---- Select -----------------------------------------------------------------
// Optional per-parameter option order: fn([[value, label]]) → same list, null = separator line
const arrangers = new WeakMap();
export const setArrange = (p, fn) => p && arrangers.set(p, fn);
const SEP = '──────────────';
export function select(p, io, { lab, cls = '' } = {}) {
  const s = el('select', { className: 'sel ' + cls + (p.xp ? ' xp' : ''), title: label(p) + (p.xp ? XP_TIP : '') });
  const fill = cur => {
    const list = (arrangers.get(p) || (x => x))(options(p, cur));
    s.replaceChildren(...list.map(o => o ? el('option', { value: o[0], textContent: o[1] }) : el('option', { disabled: true, textContent: SEP })));
    s.value = cur;
  };
  s.onchange = () => io.set(p, +s.value);
  fill(p.init + p.ofs);
  io.watch(p, () => { const cur = io.get(p); if (![...s.options].some(o => !o.disabled && +o.value === cur)) fill(cur); s.value = cur; });
  return lab === null ? s : el('div', { className: 'ctl-sel' + (p.xp ? ' xp' : '') }, el('div', { className: 'lbl' }, lab ?? label(p)), s);
}

// ---- Row for list views (all parameters, system) --------------------------------
export function row(p, io) {
  const [lo, hi] = rng(p);
  const lab = el('span', { className: 'lab', title: label(p) }, label(p));
  let input, val = el('span', { className: 'val' });
  if (isSwitch(p)) {
    input = el('input', { type: 'checkbox', className: 'sw' });
    input.onchange = () => io.set(p, input.checked ? 1 : 0);
    io.watch(p, () => { input.checked = io.get(p) === 1; });
    val = null;
  } else if (isEnum(p)) {
    input = select(p, io, { lab: null }); val = null;
  } else if (p.s === 2 || hi - lo > 400) {
    input = el('input', { type: 'number', min: lo - p.ofs, max: hi - p.ofs, step: 1 });
    input.onchange = () => io.set(p, clamp((+input.value | 0) + p.ofs, lo, hi));
    io.watch(p, () => { input.value = io.get(p) - p.ofs; });
    val.textContent = unit(p);
  } else {
    input = el('input', { type: 'range', min: lo, max: hi, step: 1 });
    let t = null;
    const show = () => { val.textContent = display(p, +input.value); };
    input.oninput = () => { show(); clearTimeout(t); t = setTimeout(() => io.set(p, +input.value), 15); };
    input.ondblclick = () => { input.value = p.init + p.ofs; input.oninput(); };
    io.watch(p, () => { input.value = io.get(p); show(); });
  }
  const r = el('div', { className: 'row' }, lab, input, val);
  if (p.fixed) { r.classList.add('fixed'); input.disabled = true; }
  if (p.xp) { r.classList.add('xp'); r.title = label(p) + XP_TIP; }
  r.dataset.q = `${label(p)} ${p.g || ''} ${p.d || ''} ${p.rn || ''}`.toLowerCase();
  return r;
}

// ---- Vertical fader (graphic EQ bands) -------------------------------------------
export const isBand = p => /\bGEQ\d?:/.test(p.d || '');
export const isEqGain = p => isBand(p) || (/\bPEQ\d?:/.test(p.d || '') && unit(p) === 'dB');
export function fader(p, io, { lab } = {}) {
  const [lo, hi] = rng(p);
  const input = el('input', { type: 'range', min: lo, max: hi, step: 1, title: `${label(p)} — double-click: default` });
  const v = el('div', { className: 'v' });
  let t = null;
  const show = () => { v.textContent = display(p, +input.value).replace(/\s*dB$/, ''); };
  input.oninput = () => { show(); clearTimeout(t); t = setTimeout(() => io.set(p, +input.value), 15); };
  input.ondblclick = () => { input.value = p.init + p.ofs; input.oninput(); };
  if (p.fixed) input.disabled = true;
  io.watch(p, () => { input.value = io.get(p); show(); });
  return el('div', { className: 'fader' + (p.fixed ? ' dis' : '') }, v, el('div', { className: 'slot' }, input),
    el('div', { className: 'lbl', title: label(p) }, lab ?? label(p).replace(/khz$/i, 'k').replace(/hz$/i, '').replace(/ ?gain$/i, '')));
}
// Bank of faders; ioOf(p) → memory adapter for each parameter
export const faderBank = (ps, ioOf) => el('div', { className: 'eqbank', title: 'dB' }, ps.map(p => fader(p, ioOf(p))));

// Matching panel control for the parameter kind
export function auto(p, io, opts = {}) {
  if (isSwitch(p)) return toggle(p, io, opts);
  if (isEnum(p)) return select(p, io, opts);
  if (p.s === 2) return knob(p, io, { curve: 2, ...opts });
  return knob(p, io, opts);
}

// Modal dialog (Promise → value or null)
export function dialog(title, body, buttons = [['Cancel', null], ['OK', true]]) {
  return new Promise(res => {
    const close = v => { d.close(); d.remove(); res(v); };
    const d = el('dialog', { className: 'dlg' },
      el('header', {}, title), el('div', { className: 'dlg-body' }, body),
      el('footer', {}, buttons.map(([t, v], i) => el('button', { className: i === buttons.length - 1 ? 'primary' : '', textContent: t, onclick: () => close(typeof v === 'function' ? v() : v) }))));
    d.addEventListener('cancel', e => { e.preventDefault(); close(null); });
    document.body.append(d); d.showModal();
  });
}
export const confirmDlg = (title, text, ok = 'OK') => dialog(title, el('p', {}, text), [['Cancel', false], [ok, true]]);
export function promptDlg(title, value = '', maxLength = 16) {
  const inp = el('input', { className: 'txt', value, maxLength, spellcheck: false });
  setTimeout(() => { inp.focus(); inp.select(); }, 0);
  return dialog(title, inp, [['Cancel', null], ['OK', () => inp.value]]);
}
export function toast(text, kind = '') {
  const t = el('div', { className: 'toast ' + kind }, text);
  document.body.append(t); setTimeout(() => t.classList.add('out'), 2600); setTimeout(() => t.remove(), 3200);
}
