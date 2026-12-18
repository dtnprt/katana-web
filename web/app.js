// KATANA MkII · Web Tone Studio – application (editor, signal chain, librarian, system, tools)
import * as K from './katana.js';
import { $, el, hex, knob, toggle, select, row, auto, isBand, isEqGain, faderBank, setArrange, label, display, dialog, confirmDlg, promptDlg, toast } from './ui.js';
import { BLOCKS, HIDDEN, VAR_NAMES, VAR_COLORS, blockParams } from './fx.js';
import { renderChain, CHAIN_NAMES, configOf, isStandard, orderOf, TABLE, keyOf } from './chain.js';
import * as F from './files.js';

const S = {
  DATA: null, BY: null, client: null, midi: null, demo: null, connected: false, busy: false,
  view: 'editor', sub: 'fx', selected: 0x02, chainMode: 'snap', showHidden: false,
  names: Array(9).fill(''), loaded: Array(9).fill(false), clip: null, dirty: false, statusText: '', sysLoaded: false,
};
const SLOT_NAMES = ['PANEL', 'A: CH-1', 'A: CH-2', 'A: CH-3', 'A: CH-4', 'B: CH-1', 'B: CH-2', 'B: CH-3', 'B: CH-4'];
const CHAIN_BLOCK = { name: 'Chain', off: 6 * 128, size: 20 };       // order array (in the padding of Roland's table)
const sleep = ms => new Promise(r => setTimeout(r, ms));
const setStatus = (t, c) => { const s = $('status'); s.textContent = t; s.className = 'status ' + c; };
const hint = t => { $('hint').textContent = t; clearTimeout(hint.t); hint.t = setTimeout(() => { $('hint').textContent = ''; }, 9000); };
function progress(i, n) {
  let b = document.querySelector('.progress'); if (!b) document.body.append(b = el('div', { className: 'progress' }));
  b.style.width = (100 * i / n) + '%'; if (i >= n) setTimeout(() => b.remove(), 400);
}

// ---- Temp buffer parameter access ----------------------------------------------------------
const key = p => p.p * 128 + p.o;
const P = (pg, o) => S.BY.get(pg * 128 + o);
const rawAt = (mem, p) => { const i = key(p); return p.s === 2 ? K.decode2x7(mem[i], mem[i + 1]) : mem[i]; };
let watchers = new Map();
const notify = (off, len) => { for (let i = off; i < off + len; i++) watchers.get(i)?.forEach(f => f()); };
const tio = {
  get: p => rawAt(S.client.mem, p),
  set: (p, raw) => setParam(p, raw),
  watch: (p, fn) => { const k = key(p); (watchers.get(k) || watchers.set(k, new Set()).get(k)).add(fn); fn(); },
};
function setParam(p, raw) {
  const off = key(p), bytes = p.s === 2 ? K.encode2x7(raw) : [raw];
  S.client.writeParam(off, bytes); notify(off, bytes.length); markDirty();
  // Type change: also set the type slot of the active color variation (on the device the type mirrors that slot)
  for (const def of Object.values(BLOCKS)) {
    if (!def.type || !def.slots || key(P(...def.type)) !== off) continue;
    const v = S.client.mem[def.varSel[0] * 128 + def.varSel[1]];
    if (v < 3) { const so = def.slots[v][0] * 128 + def.slots[v][1]; S.client.writeParam(so, [raw]); notify(so, 1); }
  }
  if (off >= 6 * 128 + 0x19 && off <= 6 * 128 + 0x23) scheduleChainReadback();
  if (isChainRelevant(off)) refreshChain();
}
const setBytes = (off, bytes) => { S.client.writeParam(off, bytes); notify(off, bytes.length); markDirty(); };
function isChainRelevant(off) {
  return Object.values(BLOCKS).some(d => [d.sw, d.type, d.varSel].some(a => a && a[0] * 128 + a[1] === off)) || off === 6 * 128 + 0x43 || (off >= 768 && off < 788);
}
function markDirty() { if (!S.dirty) { S.dirty = true; const d = document.querySelector('.phead .dirty'); if (d) d.hidden = false; } }

// ---- Connection -----------------------------------------------------------------------------
function attach(sendFn) {
  S.client = new K.KatanaClient(sendFn);
  S.client.onLog = (dir, m, p) => {
    const l = $('log'); l.append(el('div', { className: dir + (p && !p.ok ? ' bad' : '') }, `${dir === 'tx' ? '→' : '←'} ${hex(m)}`));
    while (l.childNodes.length > 500) l.firstChild.remove(); if ($('logwrap').open) l.scrollTop = l.scrollHeight;
  };
  S.client.onParam = (off, data) => {
    notify(off, data.length);
    if (off < 16) updateName();
    if (data.length <= 20 && [...Array(data.length).keys()].some(i => isChainRelevant(off + i))) refreshChain();
  };
  S.client.onRegion = (name, off, data) => {
    if (name.startsWith('user') && off < 16) { const n = +name.slice(4); S.names[n] = K.nameFromMem(S.client.user[n]); renderPatches(); }
    if (name === 'system' || name === 'midi') for (let i = 0; i < data.length; i++) sysWatch.get(`${name}:${off + i}`)?.forEach(f => f());
  };
  S.client.onChannel = () => renderPatches();
}

async function startSession() {
  setStatus('connecting …', 'busy');
  try {
    const info = await S.client.handshake();
    setStatus('loading …', 'busy');
    await S.client.readChannel();
    await S.client.readTemp([...S.DATA.blocks, CHAIN_BLOCK], progress);
    await S.client.readPatchNames();
    S.names = S.client.user.map(K.nameFromMem);
    S.connected = true; S.dirty = false; S.loaded.fill(false); S.sysLoaded = false;
    S.statusText = `${S.demo ? 'DEMO' : 'connected'} · ID ${info.dev.toString(16).padStart(2, '0').toUpperCase()}`;
    setStatus(S.statusText, 'on');
    $('btnWrite').disabled = false;
    renderPatches(); render();
  } catch (e) { setStatus('error', 'err'); toast(e.message, 'err'); }
}

async function connectMidi() {
  if (!navigator.requestMIDIAccess) throw new Error('This browser does not support Web MIDI (use Chrome/Chromium/Brave/Edge or Firefox ≥ 108).');
  S.midi = await navigator.requestMIDIAccess({ sysex: true });
}
// Identity request (read-only) on one port pair
async function probe(inp, out) {
  await inp.open(); await out.open();
  attach(m => out.send(m));
  inp.onmidimessage = e => S.client.receive(e.data);
  const ok = new Promise(res => { S.client.onIdentity = () => res(true); setTimeout(() => res(false), 900); });
  S.client.identity();
  return ok;
}
async function connect() {
  if (!S.midi) await connectMidi();
  const outs = [...S.midi.outputs.values()], ins = [...S.midi.inputs.values()];
  const pairs = [];
  for (const o of outs) { const i = ins.find(x => x.name === o.name); if (i && /katana/i.test(o.name)) pairs.push([i, o]); }
  if (!pairs.length) for (const o of outs) { const i = ins.find(x => x.name === o.name); if (i) pairs.push([i, o]); }
  if (!pairs.length) throw new Error('No MIDI port found. Is the Katana connected via USB and switched on?');
  setStatus('searching …', 'busy');
  S.demo = null;
  for (const [inp, out] of pairs) {
    if (await probe(inp, out)) return startSession();
    inp.onmidimessage = null;
  }
  setStatus('no reply', 'err');
  throw new Error('No MIDI port answered the identity request. Is BOSS Tone Studio or another editor running?');
}
function connectDemo() {
  S.demo = new K.MockAmp(m => setTimeout(() => S.client.receive(m), 1));
  const dm = S.demo;
  // Fill the demo slots with init values and a device-identical chain
  const demoNames = ['KATANA Mk2', 'Clean Glass', 'Crunch Rhythm', 'Brown Lead', 'Ambient Swell', 'Blues Drive', 'Funk Wah', 'Metal Core', 'Acoustic Sim'];
  const chainFor = mem => { mem.set(TABLE[keyOf(configOf(mem))] || TABLE['21010'], 768); };
  demoNames.forEach((n, i) => { const m = F.initPatch(S.DATA, n); m[6 * 128 + 0x20] = i % 7; chainFor(m); dm.user(i).set(m); });
  dm.mem.set(dm.user(1)); dm.channel = 1;
  dm.onWrite = (lin, data, r) => {                     // like the device: recompute the order from pattern + switches
    const off = lin - r.lin, end = off + data.length;
    if (r.buf.length === K.PATCH_MEM && off <= 6 * 128 + 0x23 && end > 6 * 128 + 0x19 && !(off === 768 && data.length === 20)) chainFor(r.buf);
  };
  attach(m => dm.receive(m));
  startSession();
}

// ---- Channel select, write --------------------------------------------------------------------
async function chooseChannel(n) {
  if (S.busy || !S.connected) return;
  if (S.dirty && !(await confirmDlg('Change channel', 'The current patch has been edited and not saved.\nDiscard the changes and switch?', 'Discard'))) return;
  S.busy = true;
  try {
    setStatus('loading …', 'busy');
    S.client.selectChannel(n); S.client.channel = n; renderPatches();
    await S.client.drain(); await sleep(250);
    await S.client.readTemp([...S.DATA.blocks, CHAIN_BLOCK], progress);
    S.dirty = false; setStatus(S.statusText, 'on'); render();
  } finally { S.busy = false; }
}
async function writeDialog() {
  let pick = S.client.channel ?? 1;
  const grid = el('div', { className: 'slotpick' }, SLOT_NAMES.map((s, n) =>
    el('button', { className: n === pick ? 'on' : '', onclick: () => { pick = n; grid.querySelectorAll('button').forEach((x, i) => x.classList.toggle('on', i === n)); } },
      el('small', {}, s), S.names[n] || '—')));
  const ok = await dialog('Save patch (WRITE)', el('div', {},
    el('p', {}, `Write “${K.nameFromMem(S.client.mem)}” to which slot? Its current content will be overwritten.`), grid),
    [['Cancel', null], ['Save', true]]);
  if (!ok) return;
  S.client.writeToSlot(pick); await S.client.drain();
  S.names[pick] = K.nameFromMem(S.client.mem); S.client.user[pick].set(S.client.mem); S.loaded[pick] = true;
  S.client.channel = pick; S.dirty = false;
  await sleep(150); await S.client.readChannel();
  renderPatches(); render(); toast(`Saved to ${SLOT_NAMES[pick]}.`);
}

// ---- Sidebar -----------------------------------------------------------------------------------
function renderPatches() {
  const a = $('patches');
  if (!S.connected) { a.replaceChildren(); return; }
  a.replaceChildren(el('h4', {}, 'USER PATCHES'), ...SLOT_NAMES.map((s, n) =>
    el('button', { className: 'pt' + (S.client.channel === n ? ' cur' : ''), onclick: () => chooseChannel(n), title: 'Select channel' },
      el('small', {}, s), el('span', {}, S.names[n] || '—'))));
}
function updateName() {
  const i = document.querySelector('.phead input.name');
  if (i && document.activeElement !== i) i.value = K.nameFromMem(S.client.mem);
}

// ---- Views ---------------------------------------------------------------------------------------
function render() {
  watchers = new Map(); sysWatch = new Map(); chainHost = null;
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('active', b.dataset.view === S.view));
  if (!S.connected) return;
  ({ editor: renderEditor, library: renderLibrary, system: renderSystem, tools: renderTools })[S.view]();
}

// ---- EDITOR ----
function renderEditor() {
  const m = $('main');
  const name = el('input', { className: 'name', maxLength: 16, value: K.nameFromMem(S.client.mem), spellcheck: false, title: 'Patch name (16 characters)' });
  name.onchange = () => setBytes(0, K.nameToBytes(name.value));
  const sub = el('div', { className: 'subnav' }, [['fx', 'EFFECTS'], ['assign', 'ASSIGNS'], ['all', 'ALL PARAMETERS']].map(([k, t]) =>
    el('button', { className: S.sub === k ? 'active' : '', textContent: t, onclick: () => { S.sub = k; render(); } })));
  m.replaceChildren(el('div', { className: 'phead' },
    el('span', { className: 'slot' }, `[${SLOT_NAMES[S.client.channel] ?? '?'}]`), name,
    el('span', { className: 'dirty', hidden: !S.dirty }, '● EDITED'), sub));
  if (S.sub === 'fx') { m.append(ampSection(), chainSection(), el('div', { id: 'fxsect' })); renderFx(); }
  else if (S.sub === 'assign') m.append(assignView());
  else m.append(listView([...Array(16).keys()], () => true, false));
}

// ---- Amp type: panel amps ([CLEAN] …) with a VARIANT switch (Var [Clean] …), sneaky amps below a line ----
const PANEL_ORDER = ['ACOUSTIC', 'CLEAN', 'CRUNCH', 'LEAD', 'BROWN'];
let ampCache = null;
function AMPS() {
  if (ampCache?.p === P(0, 0x21)) return ampCache;
  const p = P(0, 0x21), e = p.e.filter(([, l]) => l), nm = l => l.replace(/^Var\s*/i, '').replace(/[[\]]/g, '').trim().toUpperCase();
  const base = e.filter(([, l]) => /^\[/.test(l)), vars = e.filter(([, l]) => /^Var\b/i.test(l));
  const a = { p, label: new Map(e), varOf: new Map(), baseOf: new Map(),
    panel: base.sort((x, y) => PANEL_ORDER.indexOf(nm(x[1])) - PANEL_ORDER.indexOf(nm(y[1]))).map(([v]) => v),
    sneaky: e.filter(([, l]) => !l.includes('[')).map(([v]) => v) };
  for (const [v, l] of base) { const m = vars.find(x => nm(x[1]) === nm(l)); if (m) { a.varOf.set(v, m[0]); a.baseOf.set(m[0], v); } }
  return ampCache = a;
}
const titleCase = t => t.toLowerCase().replace(/(^|[\s-])\S/g, c => c.toUpperCase());
function ampName(v, { mark = false } = {}) {
  const a = AMPS(), b = a.baseOf.get(v) ?? v, l = a.label.get(b) ?? `Value ${b}`;
  const n = /^\[/.test(l) ? titleCase(l.replace(/[[\]]/g, '')) : l;
  return a.baseOf.has(v) ? `${n} (Variant)` : mark && a.sneaky.includes(v) ? `${n} (Sneaky)` : n;
}
function ampTypeCtl(io, { lab = 'AMP TYPE', cls = 'big' } = {}) {
  const a = AMPS(), p = a.p;
  const opt = v => el('option', { value: v, textContent: ampName(v, { mark: true }) });
  const s = el('select', { className: 'sel ' + cls, title: label(p) },
    a.panel.map(opt), el('option', { disabled: true, textContent: '──────────────' }), a.sneaky.map(opt));
  const sw = el('button', { className: 'tgl', textContent: 'VARIANT', title: 'Variant of the panel amp (like the VARIATION button on the amp)' });
  const isVar = () => a.baseOf.has(io.get(p));
  s.onchange = () => { const b = +s.value; io.set(p, isVar() && a.varOf.has(b) ? a.varOf.get(b) : b); };
  sw.onclick = () => { const v = io.get(p), b = a.baseOf.get(v) ?? v; if (a.varOf.has(b)) { io.set(p, a.baseOf.has(v) ? b : a.varOf.get(b)); sw.dispatchEvent(new Event('change', { bubbles: true })); } };
  io.watch(p, () => {
    const v = io.get(p), b = a.baseOf.get(v) ?? v;
    if (![...s.options].some(o => !o.disabled && +o.value === b)) s.append(opt(b));
    s.value = b; sw.disabled = !a.varOf.has(b);
    sw.classList.toggle('on', a.baseOf.has(v)); sw.setAttribute('aria-pressed', a.baseOf.has(v));
  });
  const ctl = el('div', { className: 'ampsel' }, s, sw);
  return lab === null ? ctl : el('div', { className: 'ctl-sel' }, el('div', { className: 'lbl' }, lab), ctl);
}

function ampSection() {
  const k = (pg, o, lab, opts) => P(pg, o) ? knob(P(pg, o), tio, { lab, ...opts }) : null;
  return el('section', { className: 'sect' },
    el('header', {}, el('h2', {}, 'AMPLIFIER'), el('span', { className: 'sp' }),
      el('button', { className: 'small', textContent: 'All amp parameters →', onclick: () => selectBlock(0x02) })),
    el('div', { className: 'in' }, el('div', { className: 'ctlrow' },
      ampTypeCtl(tio),
      k(0, 0x22, 'GAIN', { size: 'lg' }), k(0, 0x28, 'VOLUME', { size: 'lg' }),
      el('div', { className: 'div' }),
      k(0, 0x24, 'BASS'), k(0, 0x25, 'MIDDLE'), k(0, 0x26, 'TREBLE'), k(0, 0x27, 'PRESENCE'),
      toggle(P(0, 0x29), tio, { lab: 'BRIGHT' }),
      el('div', { className: 'div' }),
      toggle(P(6, 0x14), tio, { lab: 'SOLO' }), k(6, 0x15, 'SOLO LVL'),
      toggle(P(6, 0x16), tio, { lab: 'CONTOUR' }), select(P(6, 0x17), tio, { lab: 'CONTOUR TYPE' }),
      el('div', { className: 'div' }),
      select(P(6, 0x43), tio, { lab: 'CAB RESONANCE' }), k(5, 0x70, 'PATCH LVL'))));
}

// ---- Signal chain ----
let chainHost = null, chainTimer = null;
function chainSection() {
  chainHost = el('div');
  const mode = (m, t, tip) => el('button', { className: S.chainMode === m ? 'on' : '', textContent: t, title: tip, onclick: () => { S.chainMode = m; render(); } });
  const hid = el('input', { type: 'checkbox', checked: S.showHidden });
  hid.onchange = () => { S.showHidden = hid.checked; refreshChain(); };
  const s = el('section', { className: 'sect', id: 'chainsect' },
    el('header', {}, el('h2', {}, 'SIGNAL CHAIN'), el('span', { id: 'chainbadge' }), el('span', { className: 'sp' }),
      el('span', { className: 'muted', style: 'font-size:12px' }, 'Drag a tile to move · click to edit · LED = on/off'),
      el('div', { className: 'seg' },
        mode('snap', 'Katana patterns', 'Dropping snaps to an arrangement the device supports (like BOSS Tone Studio).'),
        mode('free', 'Free ⚠', 'Writes the order directly (like FxFloorBoard “Custom”). Experimental: the device stores it, the effect on the sound has not been verified yet.')),
      el('label', { className: 'lbl', style: 'display:flex;gap:6px;align-items:center;cursor:pointer' }, hid, 'internal blocks')),
    chainHost, el('div', { className: 'chainbar', id: 'chainbar' }));
  setTimeout(refreshChain, 0);
  return s;
}
function chainStore() {
  return {
    mem: S.client.mem, selected: S.selected,
    typeName: def => {
      if (def.key === 'cab') return display(P(6, 0x43), S.client.mem[6 * 128 + 0x43]);
      if (!def.type) return '';
      const p = P(...def.type), v = rawAt(S.client.mem, p);
      if (def.key === 'eq1' || def.key === 'eq2') return v ? 'GRAPHIC' : 'PARAMETRIC';
      if (def.key === 'amp') return ampName(v);
      return display(p, v);
    },
    toggle: def => { const p = P(...def.sw); setParam(p, tio.get(p) ? 0 : 1); },
    onSelect: id => selectBlock(id),
    hint,
    applyConfig: async c => {
      setBytes(6 * 128 + 0x19, [c.eq2]); setBytes(6 * 128 + 0x20, [c.ptn, c.sr, c.eq1, c.pdl]);
      await chainReadback();
    },
    applyOrder: async arr => {
      setBytes(768, arr); await chainReadback();
      const back = orderOf(S.client.mem);
      hint(back.every((v, i) => v === arr[i]) ? 'Free order accepted by the device – please check how it sounds.' : 'The device did not accept the order.');
    },
  };
}
async function chainReadback() {
  await S.client.drain(); await sleep(80);
  await S.client.read([0x60, 0, 6, 0], 20); refreshChain();
}
function scheduleChainReadback() { clearTimeout(chainTimer); chainTimer = setTimeout(chainReadback, 250); }
function refreshChain() {
  if (!chainHost || !chainHost.isConnected) return;
  chainHost.replaceChildren(renderChain(chainStore(), { mode: S.chainMode, showHidden: S.showHidden, onChange: refreshChain }));
  const std = isStandard(S.client.mem), c = configOf(S.client.mem);
  $('chainbadge').replaceChildren(el('span', { className: 'badge ' + (std ? 'std' : 'custom') }, std ? CHAIN_NAMES[c.ptn] ?? '?' : 'CUSTOM'));
  const seg = (lab, opts, cur, on, tip) => el('div', { className: 'grp', title: tip || '' }, el('span', { className: 'lbl' }, lab),
    el('div', { className: 'seg' }, opts.map((t, i) => el('button', { className: cur === i ? 'on' : '', textContent: t, onclick: () => on(i) }))));
  const apply = patch => chainStore().applyConfig({ ...c, ...patch });
  $('chainbar').replaceChildren(
    seg('PATTERN', CHAIN_NAMES.map(n => n.replace('CHAIN ', '')), c.ptn, i => apply({ ptn: i }), 'Chain pattern 06:20 (as on the device)'),
    seg('PEDAL FX', ['Input', 'Post amp'], c.pdl, i => apply({ pdl: i })),
    seg('EQ 1', ['Pre amp', 'Post amp'], c.eq1, i => apply({ eq1: i })),
    seg('SEND/RETURN', ['Post amp', 'Post reverb'], c.sr, i => apply({ sr: i })),
    seg('EQ 2 ⚠', ['0', '1'], c.eq2, i => apply({ eq2: i }), '06:19 – only moves EQ 2 relative to the internal block “CS”; meaning still unclear.'));
}
function selectBlock(id) {
  S.selected = id;
  if (S.view !== 'editor' || S.sub !== 'fx') { S.view = 'editor'; S.sub = 'fx'; render(); } else { refreshChain(); renderFx(); }
  document.getElementById('fxsect')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ---- Effect editor ----
function renderFx() {
  const host = $('fxsect'); if (!host) return;
  const def = BLOCKS[S.selected] || BLOCKS[0x02], mem = S.client.mem;
  const typeP = def.type && P(...def.type), typeRaw = typeP ? rawAt(mem, typeP) : 0;
  const { main, more } = blockParams(def, S.DATA.params, typeRaw);
  const head = el('div', { className: 'fxhead' });
  const title = el('span', { className: 'title' }, def.name); title.style.setProperty('--c', def.color); head.append(title);
  if (def.sw) head.append(toggle(P(...def.sw), tio, { lab: null }));
  const vi = def.varSel ? mem[def.varSel[0] * 128 + def.varSel[1]] : null;
  if (def.varSel) head.append(el('div', { className: 'var', title: 'Color variation (like the button on the amp)' }, VAR_NAMES.map((n, i) => {
    const b = el('button', { className: vi === i ? 'on' : '', title: n, onclick: () => setVariation(def, i) }); b.style.setProperty('--c', VAR_COLORS[i]); return b;
  })));
  if (typeP) {
    const t = def.key === 'amp' ? ampTypeCtl(tio, { lab: null }) : select(typeP, tio, { lab: null, cls: 'big' });
    t.addEventListener('change', () => setTimeout(renderFx, 30));
    head.append(t);
  }
  if (def.layer && vi < 3) head.append(el('span', { className: 'lbl' }, 'RV/DD2 MODE'), select(P(...def.layer[vi]), tio, { lab: null }));
  const body = el('div', { className: 'in' });
  const bands = main.filter(isBand), rest = main.filter(p => !isBand(p));
  if (rest.length) body.append(el('div', { className: 'fxgrid' }, rest.map(p => auto(p, tio))));
  if (bands.length) body.append(faderBank(bands, () => tio));
  if (!main.length) body.append(el('p', { className: 'muted' }, 'No further parameters for this type.'));
  if (more.length) body.append(el('details', { className: 'more' }, el('summary', {}, `More parameters (${more.length}) – other types / advanced`),
    el('div', { className: 'cards', style: 'margin-top:10px' }, groupCards(more, true))));
  host.replaceChildren(el('section', { className: 'sect' }, el('header', {}, head), body));
}
function setVariation(def, i) {
  setBytes(def.varSel[0] * 128 + def.varSel[1], [i]);
  setParam(P(...def.type), S.client.mem[def.slots[i][0] * 128 + def.slots[i][1]]);
  refreshChain(); renderFx();
}

// ---- Lists (assigns / all parameters) ----
const visible = p => !(p.s === 16 || /NIU/.test((p.d || '') + (p.n || '')) || (p.fixed && !p.n));
function groupCards(params, open) {
  const cards = new Map();
  for (const p of params) { const c = ((p.d || p.g || p.b) + '').replace(/:$/, ''); (cards.get(c) || cards.set(c, []).get(c)).push(p); }
  return [...cards].map(([name, items]) => el('details', { className: 'card', open },
    el('summary', {}, name, el('span', { className: 'cnt' }, items.length)), el('div', { className: 'body' }, items.map(p => row(p, tio)))));
}
function listView(pages, filter, open) {
  const pg = new Set(pages), sections = new Map();
  for (const p of S.DATA.params) {
    if (!pg.has(p.p) || !visible(p) || !filter(p)) continue;
    const sec = (p.g || p.b).replace(/:$/, '').replace(/\s+\d{3,}$/, '');
    (sections.get(sec) || sections.set(sec, []).get(sec)).push(p);
  }
  return sectionsView([...sections].map(([sec, items]) => [sec, groupCards(items, open)]));
}
// Sections [[title, cards]] with a search field and expand/collapse
function sectionsView(sections) {
  const search = el('input', { className: 'search', placeholder: 'Search parameters …', type: 'search' });
  const wrap = el('div');
  for (const [sec, cards] of sections) if (cards.length) wrap.append(el('div', { className: 'lsec' }, el('h3', { className: 'secttl' }, sec), el('div', { className: 'cards' }, cards)));
  search.oninput = () => {
    const q = search.value.trim().toLowerCase();
    wrap.querySelectorAll('.row').forEach(r => { r.hidden = !!q && !r.dataset.q.includes(q); });
    wrap.querySelectorAll('details.card').forEach(c => { const any = [...c.querySelectorAll('.row')].some(r => !r.hidden); c.hidden = !any; if (q && any) c.open = true; });
    wrap.querySelectorAll('.lsec').forEach(s => { s.hidden = ![...s.querySelectorAll('details.card')].some(c => !c.hidden); });
  };
  const tgl = el('button', { textContent: 'Expand / collapse all', onclick: () => { const c = [...wrap.querySelectorAll('details.card')]; const o = c.some(x => x.open); c.forEach(x => { x.open = !o; }); } });
  return el('div', {}, el('div', { className: 'toolbar' }, search, tgl), wrap);
}
const card = (name, items, open = true) => el('details', { className: 'card', open },
  el('summary', {}, name, el('span', { className: 'cnt' }, items.length)), el('div', { className: 'body' }, items.map(p => row(p, tio))));
// Same parameter with another label (watchers/writes go by address, so a copy is fine)
const as = (p, n) => p && { ...p, n };

// ---- Assigns: foot switches, expression pedals, then one card per effect ----
const PEDALS = [['ExpPedalAsgn', 'EXP pedal'], ['GafcExp1Asgn', 'GA-FC EXP1'], ['GafcExp2Asgn', 'GA-FC EXP2'], ['GafcExp3Asgn', 'GA-FC EXP3'],
  ['GafcExExp1Asgn', 'GA-FC EX EXP1'], ['GafcExExp2Asgn', 'GA-FC EX EXP2'], ['GafcExExp3Asgn', 'GA-FC EX EXP3']];
function assignView() {
  const ok = p => p && visible(p);
  const of = b => S.DATA.params.filter(p => p.b === b && visible(p));
  const ctrl = d => S.DATA.params.filter(p => p.b === 'CtrlAsgn' && p.d === d && visible(p));
  const pick = (list, re) => list.find(p => re.test(p.n || ''));
  const gafc = ctrl('GAFC'), gafcEx = ctrl('GAFC-EX');
  const fs = [
    card('Foot switch jack (FS-6 / FS-7)', of('FsAsgn').map(p => as(p, p.n.replace('FS1 ', '') + (/Tip/.test(p.n) ? ' (switch 1)' : ' (switch 2)')))),
    card('GA-FC', [as(P(6, 0x41), 'FS1'), as(P(6, 0x42), 'FS2'), as(pick(gafc, /FS3/), 'FS3')].filter(ok)),
    card('GA-FC EX', gafcEx.filter(p => /FS/.test(p.n)).map(p => as(p, p.n.replace(' Switch', '')))),
  ];
  const exp = [
    card('EXP pedal jack', [as(P(6, 0x3E), 'EXP pedal')].filter(ok)),
    card('GA-FC', [as(P(6, 0x3F), 'EXP1'), as(P(6, 0x40), 'EXP2'), as(pick(gafc, /EXP3/), 'EXP3')].filter(ok)),
    card('GA-FC EX', gafcEx.filter(p => /EXP/.test(p.n)).map(p => as(p, p.n.replace(' Pedal', '')))),
  ];
  const knobs = of('KnobAsgn'), pedals = PEDALS.map(([b, n]) => {
    const mm = [];   // min/max pairs, grouped by effect in memory order
    for (const p of of(b + 'MinMax')) { const g = mm[mm.length - 1]; if (g && g.d === p.d) g.ps.push(p); else mm.push({ d: p.d, ps: [p] }); }
    return { n, targets: of(b), mm };
  });
  const fx = knobs.map((k, i) => card(k.n, [as(k, 'Knob'), ...pedals.flatMap(({ n, targets, mm }) => [
    as(targets[i], n), ...(mm[i]?.ps || []).map(p => as(p, `${n} ${(p.n || '').toLowerCase()}`))])].filter(Boolean), false));
  const rest = S.DATA.params.filter(p => (p.b === 'Patch_Mk2V2' || /^Contour\(/.test(p.b)) && visible(p));
  return sectionsView([['FOOT SWITCHES', fs.filter(c => c.querySelector('.row'))], ['EXPRESSION PEDALS', exp.filter(c => c.querySelector('.row'))],
    ['EFFECTS – KNOB & PEDAL ASSIGN', fx], ['SOLO / CONTOUR', groupCards(rest, true)]]);
}

// ---- LIBRARIAN ----
function renderLibrary() {
  const m = $('main');
  const rows = SLOT_NAMES.map((s, n) => el('tr', { className: S.client.channel === n ? 'cur' : '' },
    el('td', { className: 'slot' }, s), el('td', { className: 'nm' }, S.names[n] || '—'),
    el('td', { className: 'act' },
      el('button', { className: 'small', textContent: 'Load', title: 'Select this channel on the amp and open it in the editor', onclick: () => chooseChannel(n).then(() => { S.view = 'editor'; render(); }) }),
      el('button', { className: 'small', textContent: 'Copy', onclick: () => copySlot(n) }),
      el('button', { className: 'small', textContent: 'Paste', disabled: !S.clip, onclick: () => pasteSlot(n) }),
      el('button', { className: 'small', textContent: 'Rename', onclick: () => renameSlot(n) }),
      el('button', { className: 'small', textContent: 'Export', onclick: () => exportSlot(n) }),
      el('button', { className: 'small', textContent: 'Import', onclick: () => importSlot(n) }),
      el('button', { className: 'small danger', textContent: 'Init', onclick: () => initSlot(n) }))));
  m.replaceChildren(
    el('div', { className: 'phead' }, el('span', { className: 'slot' }, 'LIBRARIAN'),
      el('span', { className: 'clip' }, S.clip ? `Clipboard: “${K.nameFromMem(S.clip)}”` : 'Clipboard empty')),
    el('div', { className: 'toolbar' },
      el('button', { textContent: 'Read all patches', onclick: () => readAll().then(renderLibrary) }),
      el('button', { textContent: 'Save backup (.tsl)', onclick: backupAll }),
      el('button', { textContent: 'Restore backup …', onclick: restoreAll }),
      el('span', { style: 'flex:1' }),
      el('button', { textContent: 'Load file into editor …', onclick: loadFileToTemp }),
      el('button', { textContent: 'Export editor patch …', onclick: exportTemp })),
    el('section', { className: 'sect' }, el('table', { className: 'lib' },
      el('thead', {}, el('tr', {}, el('th', {}, 'SLOT'), el('th', {}, 'NAME'), el('th', {}))), el('tbody', {}, rows))),
    el('p', { className: 'muted' }, 'Slots are written directly via DT1 to 10 nn … (like BOSS Tone Studio). WRITE (top right) saves the patch being edited. .tsl files are interchangeable with BOSS Tone Studio and FxFloorBoard.'));
}
async function ensureSlot(n) { if (!S.loaded[n]) { await S.client.readPatch(n, S.DATA.blocks); S.loaded[n] = true; } return S.client.user[n]; }
async function readAll() { for (let n = 0; n < 9; n++) { S.loaded[n] = false; await ensureSlot(n); progress(n + 1, 9); } S.names = S.client.user.map(K.nameFromMem); renderPatches(); toast('All 9 patches read.'); }
async function copySlot(n) { S.clip = Uint8Array.from(await ensureSlot(n)); toast(`“${K.nameFromMem(S.clip)}” copied.`); renderLibrary(); }
async function writeSlot(n, mem, what) {
  if (!(await confirmDlg('Overwrite slot', `${what} → ${SLOT_NAMES[n]} (“${S.names[n]}”).\nThe current content will be lost.`, 'Overwrite'))) return false;
  S.client.writePatch(n, mem, S.DATA.blocks); await S.client.drain();
  S.names[n] = K.nameFromMem(mem); S.loaded[n] = true; renderPatches();
  if (S.client.channel === n) toast('Note: this channel is active – select it again on the left to hear the change.', 'warn');
  return true;
}
async function pasteSlot(n) { if (S.clip && await writeSlot(n, S.clip, `Paste “${K.nameFromMem(S.clip)}”`)) renderLibrary(); }
async function initSlot(n) { if (await writeSlot(n, F.initPatch(S.DATA, 'INIT PATCH'), 'Initialize (INIT values)')) renderLibrary(); }
async function renameSlot(n) {
  const v = await promptDlg(`Rename: ${SLOT_NAMES[n]}`, S.names[n]); if (v == null) return;
  S.client.writeAt(K.ADDR_USER(n), K.nameToBytes(v)); S.names[n] = K.nameFromMem(K.nameToBytes(v)); renderPatches(); renderLibrary();
}
async function exportSlot(n) { const mem = await ensureSlot(n); F.download(`${K.nameFromMem(mem) || 'patch'}.tsl`, F.makeTsl(S.DATA, [mem], K.nameFromMem(mem)), 'application/json'); }
async function choosePatch(file) {
  const r = await F.openPatchFile(S.DATA, file);
  if (r.patches.length === 1) return r.patches[0];
  let pick = 0;
  const list = el('div', { className: 'slotpick' }, r.patches.map((p, i) => el('button', { className: i === 0 ? 'on' : '', onclick: () => { pick = i; list.querySelectorAll('button').forEach((x, j) => x.classList.toggle('on', j === i)); } }, el('small', {}, `#${i + 1}`), p.name || '—')));
  return (await dialog(`Choose a patch from “${r.name || file.name}”`, list, [['Cancel', null], ['Use', () => r.patches[pick]]])) || null;
}
async function importSlot(n) {
  const f = await F.pickFile('.tsl,.syx,.json'); if (!f) return;
  try { const p = await choosePatch(f); if (p && await writeSlot(n, p.mem, `Import “${p.name}”`)) renderLibrary(); } catch (e) { toast(e.message, 'err'); }
}
async function backupAll() {
  await readAll();
  const d = new Date().toISOString().slice(0, 10);
  F.download(`Katana-Backup-${d}.tsl`, F.makeTsl(S.DATA, S.client.user, `Katana Backup ${d}`), 'application/json');
}
async function restoreAll() {
  const f = await F.pickFile('.tsl,.syx'); if (!f) return;
  try {
    const r = await F.openPatchFile(S.DATA, f), list = r.patches.slice(0, 9);
    const txt = list.map((p, i) => `${SLOT_NAMES[i].padEnd(9)} ← ${p.name}`).join('\n');
    if (!(await confirmDlg('Restore backup', `Write ${list.length} patch(es) from “${f.name}”:\n\n${txt}\n\nThe current content of these slots will be lost.`, 'Restore'))) return;
    for (let i = 0; i < list.length; i++) { S.client.writePatch(i, list[i].mem, S.DATA.blocks); S.names[i] = list[i].name; S.loaded[i] = true; progress(i + 1, list.length); await S.client.drain(); }
    renderPatches(); renderLibrary(); toast('Backup restored.');
  } catch (e) { toast(e.message, 'err'); }
}
async function loadFileToTemp() {
  const f = await F.pickFile('.tsl,.syx,.json'); if (!f) return;
  try {
    const p = await choosePatch(f); if (!p) return;
    const chain = S.client.mem.slice(768, 788);
    S.client.writeTemp(p.mem, S.DATA.blocks); S.client.mem.set(chain, 768);
    await chainReadback(); S.dirty = true; S.view = 'editor'; S.sub = 'fx'; render();
    toast(`“${p.name}” loaded into the editor (not saved yet).`);
  } catch (e) { toast(e.message, 'err'); }
}
async function exportTemp() {
  const nm = K.nameFromMem(S.client.mem) || 'patch';
  const fmt = await dialog('Export editor patch', el('p', {}, `Save “${nm}” as …`),
    [['Cancel', null], ['SysEx (.syx)', 'syx'], ['KatanaWeb (.json)', 'json'], ['Tone Studio (.tsl)', 'tsl']]);
  if (fmt === 'tsl') F.download(`${nm}.tsl`, F.makeTsl(S.DATA, [S.client.mem], nm), 'application/json');
  if (fmt === 'syx') F.download(`${nm}.syx`, F.makeSyx(S.DATA, S.client.mem, S.client.dev));
  if (fmt === 'json') F.download(`${nm}.katana.json`, JSON.stringify({ format: 'katana-mk2-temp', version: 1, name: nm, data: hex(S.client.mem).replace(/ /g, '') }), 'application/json');
}

// ---- SYSTEM ----
let sysWatch = new Map();
const sysLoc = p => ({ region: p.a[1] === 2 ? 'midi' : 'system', off: p.a[2] * 128 + p.a[3] });
const sio = {
  get: p => { const { region, off } = sysLoc(p), b = region === 'midi' ? S.client.midi : S.client.sys; return p.s === 2 ? K.decode2x7(b[off], b[off + 1]) : b[off]; },
  set: (p, raw) => { const bytes = p.s === 2 ? K.encode2x7(raw) : [raw]; S.client.writeAt(p.a, bytes); const { region, off } = sysLoc(p); sysWatch.get(`${region}:${off}`)?.forEach(f => f()); },
  watch: (p, fn) => { const { region, off } = sysLoc(p), k = `${region}:${off}`; (sysWatch.get(k) || sysWatch.set(k, new Set()).get(k)).add(fn); fn(); },
};
const sysParams = () => S.DATA.system.filter(p => p.b !== 'Info' && !p.fixed);
async function readSystem() {
  const end = list => Math.max(...list.map(p => p.a[2] * 128 + p.a[3] + p.s));
  await S.client.read(K.ADDR_SYSTEM, end(sysParams().filter(p => p.a[1] === 0)));
  await S.client.read(K.ADDR_MIDI, end(sysParams().filter(p => p.a[1] === 2)));
  S.sysLoaded = true;
}
const wrapSys = p => ({ get: () => sio.get(p), set: (_, raw) => sio.set(p, raw), watch: (_, fn) => sio.watch(p, fn) });
async function renderSystem() {
  const m = $('main');
  if (!S.sysLoaded) { m.replaceChildren(el('p', { className: 'muted' }, 'Reading system settings …')); await readSystem(); if (S.view !== 'system') return; }
  const groupOf = b => b === 'Midi' ? 'MIDI' : b.startsWith('SysEq') ? 'GLOBAL EQ' : b.startsWith('Lineout') ? 'LINE OUT' : b === 'GafcSetting' ? 'GA-FC' : 'SYSTEM';
  const groups = new Map();
  for (const p of sysParams()) { const g = groupOf(p.b); (groups.get(g) || groups.set(g, []).get(g)).push(p); }
  const wrap = el('div');
  for (const [g, items] of groups) {
    const cards = new Map();
    for (const p of items) { const n = p.b.match(/\((\d)\)/); const c = (p.g || p.b) + (n ? ` ${n[1]}` : ''); (cards.get(c) || cards.set(c, []).get(c)).push(p); }
    wrap.append(el('h3', { className: 'secttl' }, g), el('div', { className: 'cards' }, [...cards].map(([c, ps]) =>
      el('details', { className: 'card', open: true }, el('summary', {}, c, el('span', { className: 'cnt' }, ps.length)),
        el('div', { className: 'body' }, ps.filter(p => !isEqGain(p)).map(p => row(p, wrapSys(p))),
          ...[ps.filter(p => isEqGain(p) && !isBand(p)), ps.filter(isBand)].map(b => b.length ? faderBank(b, wrapSys) : null))))));
  }
  m.replaceChildren(el('div', { className: 'phead' }, el('span', { className: 'slot' }, 'SYSTEM'), el('span', { className: 'muted' }, 'Changes take effect immediately and apply to all patches.')),
    el('div', { className: 'toolbar' },
      el('button', { textContent: 'Read again', onclick: () => { S.sysLoaded = false; render(); } }),
      el('button', { textContent: 'Save system (.json)', onclick: saveSystem }),
      el('button', { textContent: 'Restore system …', onclick: loadSystem })), wrap);
}
const sysKey = p => p.a.map(x => x.toString(16).padStart(2, '0')).join('');
function saveSystem() {
  const values = Object.fromEntries(sysParams().map(p => [sysKey(p), sio.get(p)]));
  F.download(`Katana-System-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ format: 'katana-mk2-system', version: 1, values }, null, 1), 'application/json');
}
async function loadSystem() {
  const f = await F.pickFile('.json'); if (!f) return;
  try {
    const j = JSON.parse(await f.text()); if (j.format !== 'katana-mk2-system') throw new Error('Not a KatanaWeb system file.');
    if (!(await confirmDlg('Restore system', `Apply the system settings from “${f.name}”?`, 'Restore'))) return;
    let n = 0;
    for (const p of sysParams()) { const v = j.values?.[sysKey(p)]; if (Number.isInteger(v) && v >= p.lo + p.ofs && v <= p.hi + p.ofs) { sio.set(p, v); n++; } }
    await S.client.drain(); toast(`${n} system parameters written.`); render();
  } catch (e) { toast(e.message, 'err'); }
}

// ---- TOOLS ----
function renderTools() {
  const m = $('main'), out = el('pre', { className: 'out' });
  const chainTxt = () => {
    const order = orderOf(S.client.mem), c = configOf(S.client.mem);
    return `06:00      ${hex(order)}\n           ${order.map(id => BLOCKS[id]?.short || HIDDEN[id] || '?').join(' → ')}\n` +
      `06:19..23  EQ2=${c.eq2} · pattern=${c.ptn} (${CHAIN_NAMES[c.ptn]}) · S/R=${c.sr} · EQ1=${c.eq1} · PDL=${c.pdl}\n` +
      `           → ${isStandard(S.client.mem) ? 'matches the device pattern' : 'CUSTOM (differs from the device pattern)'}`;
  };
  const raw = el('input', { className: 'txt', placeholder: 'F0 41 00 00 00 00 33 11 60 00 00 00 00 00 00 10 70 F7', style: 'flex:1', spellcheck: false });
  const send = () => {
    const b = raw.value.trim().split(/[\s,]+/).filter(Boolean).map(x => parseInt(x, 16));
    if (!b.length || b.some(x => !(x >= 0 && x <= 255)) || b[0] !== 0xF0 || b[b.length - 1] !== 0xF7) return toast('Invalid SysEx message (hex, F0 … F7).', 'err');
    S.client.send(Uint8Array.from(b)); $('logwrap').open = true;
  };
  raw.onkeydown = e => { if (e.key === 'Enter') send(); };
  m.replaceChildren(el('div', { className: 'phead' }, el('span', { className: 'slot' }, 'TOOLS')),
    el('div', { className: 'toolbar' },
      el('button', { textContent: 'Patch summary', onclick: () => { out.textContent = F.summary(S.DATA, S.client.mem, label, display); } }),
      el('button', { textContent: 'Patch list', onclick: () => { out.textContent = SLOT_NAMES.map((s, n) => `${s.padEnd(9)} ${S.names[n]}`).join('\n'); } }),
      el('button', { textContent: 'Chain (raw)', onclick: () => { out.textContent = chainTxt(); } }),
      el('button', { textContent: 'Copy text', onclick: () => navigator.clipboard?.writeText(out.textContent).then(() => toast('Copied.')) })),
    el('section', { className: 'sect' }, el('header', {}, el('h2', {}, 'SEND SYSEX'), el('span', { className: 'muted' }, 'for cross-checking – replies appear in the SysEx monitor below')),
      el('div', { className: 'in', style: 'display:flex;gap:8px' }, raw, el('button', { className: 'primary', textContent: 'Send', onclick: send }))),
    out);
  out.textContent = chainTxt();
}

// ---- Experimental mode: unlock parameters the MK2 does not use (range from midi.xml, data field 'exp') ----
const EXP_KEY = 'katana-web.experimental';
function applyExperimental(on) {
  for (const p of [...S.DATA.params, ...S.DATA.system]) {
    if (!p.exp) continue;
    if (on && !p._std) {
      p._std = Object.fromEntries(['lo', 'hi', 'ofs', 'e', 'u', 'x', 's', 'n', 'd', 'init', 'fixed'].map(k => [k, p[k]]));
      const raw = p.init + p.ofs;
      for (const k of ['e', 'u', 'x']) delete p[k];
      Object.assign(p, p.exp, { fixed: false, xp: true, d: (p.d || '').replace(/\s*\(NIU\)/, '') });
      p.init = raw - p.ofs;
    } else if (!on && p._std) {
      for (const k of ['lo', 'hi', 'ofs', 'e', 'u', 'x', 's', 'n', 'd', 'init', 'fixed', 'xp']) delete p[k];
      Object.assign(p, Object.fromEntries(Object.entries(p._std).filter(([, v]) => v !== undefined)));
      delete p._std;
    }
  }
  S.exp = on; document.body.classList.toggle('exp', on);
  $('btnExp').classList.toggle('on', on); $('btnExp').textContent = on ? '⚠ EXPERIMENTAL' : 'EXPERIMENTAL';
}
$('btnExp').onclick = async () => {
  if (!S.DATA) return;
  if (!S.exp && !(await confirmDlg('Experimental mode',
    'Shows parameters that exist in the KATANA MkII memory but are not used by its firmware or by BOSS Tone Studio – ' +
    'e.g. mic/cabinet settings, a 3-way gain switch and USB options. They are probably meant for other models such as the KATANA Artist.\n\n' +
    'Values outside the normal range may cause unexpected sound, loud volume jumps or odd behaviour, and they are stored with the patch when you WRITE. ' +
    'Turn the volume down and back up your patches first. Use at your own risk.', 'Enable'))) return;
  applyExperimental(!S.exp); localStorage.setItem(EXP_KEY, S.exp ? '1' : '');
  render();
  toast(S.exp ? 'Experimental parameters unlocked (marked orange).' : 'Experimental parameters hidden again.');
};

// ---- Startup -----------------------------------------------------------------------------------
document.querySelectorAll('#nav button').forEach(b => { b.onclick = () => { S.view = b.dataset.view; render(); }; });
$('btnConnect').onclick = () => connect().catch(e => { setStatus('error', 'err'); toast(e.message || String(e), 'err'); });
$('btnDemo').onclick = connectDemo;
$('btnWrite').onclick = () => S.connected && writeDialog();
(async () => {
  try { S.DATA = await (await fetch('data/katana_mk2.json')).json(); }
  catch { $('main').replaceChildren(el('section', { className: 'welcome' }, el('h1', {}, 'Data missing'), el('p', {}, 'web/data/katana_mk2.json is missing. Run tools/build_data.sh once (see README).'))); return; }
  S.BY = new Map(S.DATA.params.map(p => [key(p), p]));
  if (localStorage.getItem(EXP_KEY)) applyExperimental(true);
  // Amp type in plain lists: panel amps, their variants, a line, then the sneaky amps
  setArrange(P(0, 0x21), list => {
    const a = AMPS(), at = v => a.panel.indexOf(a.baseOf.get(v) ?? v) + (a.baseOf.has(v) ? 10 : 0);
    const panel = list.filter(([v]) => at(v) >= 0).sort((x, y) => at(x[0]) - at(y[0])), rest = list.filter(([v]) => at(v) < 0);
    return [...panel.map(([v]) => [v, ampName(v)]), ...(rest.length ? [null] : []), ...rest.map(([v]) => [v, ampName(v, { mark: true })])];
  });
  const q = new URLSearchParams(location.search);
  if (q.get('view')) S.view = q.get('view');
  if (q.get('sub')) S.sub = q.get('sub');
  if (q.get('block')) S.selected = parseInt(q.get('block'), 16);
  if (q.has('demo')) connectDemo();
})();
