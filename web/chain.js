// Signal chain: shows the block order (06:00..06:13) as draggable pedal tiles.
// "Katana pattern" mode: a drop snaps to one of the 112 layouts computed by the device
//   (chain pattern 06:20 + position switches 06:19/21/22/23 – this is how BOSS Tone Studio works too).
// "Free" mode: writes the order directly to 06:00 (like FxFloorBoard "CUSTOM"). The device
//   stores it; whether it actually affects the sound is not verified yet → marked experimental.
import { el } from './ui.js';
import { BLOCKS, HIDDEN, VAR_COLORS } from './fx.js';
import { CHAIN_TABLE } from './chain_table.js';

export const CHAIN_NAMES = ['CHAIN 1', 'CHAIN 2-1', 'CHAIN 2-2', 'CHAIN 3-1', 'CHAIN 3-2', 'CHAIN 4-1', 'CHAIN 4-2'];
const ORDER_OFF = 6 * 128;                                   // 06:00
const SW_OFFS = { eq2: 6 * 128 + 0x19, ptn: 6 * 128 + 0x20, sr: 6 * 128 + 0x21, eq1: 6 * 128 + 0x22, pdl: 6 * 128 + 0x23 };

const decode = h => h.match(/../g).map(x => parseInt(x, 16));
const TABLE = Object.fromEntries(Object.entries(CHAIN_TABLE).map(([k, v]) => [k, decode(v)]));

export const orderOf = mem => Array.from(mem.subarray(ORDER_OFF, ORDER_OFF + 20));
export function configOf(mem) {
  const g = k => mem[SW_OFFS[k]];
  return { ptn: g('ptn'), eq2: g('eq2'), sr: g('sr'), eq1: g('eq1'), pdl: g('pdl') };
}
const keyOf = c => `${c.ptn}${c.eq2}${c.sr}${c.eq1}${c.pdl}`;
const cfgOfKey = k => ({ ptn: +k[0], eq2: +k[1], sr: +k[2], eq1: +k[3], pdl: +k[4] });
const visibleOf = (order, showHidden) => order.filter(id => BLOCKS[id] || (showHidden && id in HIDDEN));
// Does the stored order match a device pattern? (otherwise: free order)
export function isStandard(mem) {
  const o = orderOf(mem), t = TABLE[keyOf(configOf(mem))];
  return !!t && t.every((v, i) => v === o[i]);
}

// Rates how well a pattern layout matches the wanted order:
// 1. the dragged block is before/after the same blocks as wanted, 2. the other blocks
// keep their order as far as possible, 3. as few switches as possible change.
export function bestConfig(wanted, dragged, cur) {
  const pos = new Map(wanted.map((id, i) => [id, i]));
  let best = null;
  for (const [k, order] of Object.entries(TABLE)) {
    const vis = visibleOf(order, false).filter(id => pos.has(id));
    let invD = 0, invO = 0;
    for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++)
      if (pos.get(vis[i]) > pos.get(vis[j])) (vis[i] === dragged || vis[j] === dragged) ? invD++ : invO++;
    const c = cfgOfKey(k);
    const changes = ['ptn', 'eq2', 'sr', 'eq1', 'pdl'].filter(x => c[x] !== cur[x]).length;
    const score = invD * 10000 + invO * 100 + changes;
    if (!best || score < best.score) best = { k, c, score, vis };
  }
  return best;
}

// store: { mem, setBytes(off, bytes), readBack(off, size) → Promise, onSelect(id), selected, get(page,off) }
export function renderChain(store, { mode = 'snap', showHidden = false, onChange } = {}) {
  const mem = store.mem;
  const order = orderOf(mem), vis = visibleOf(order, showHidden);
  const strip = el('div', { className: 'chain' });
  strip.append(el('div', { className: 'jack' }, 'IN'));
  const tiles = el('div', { className: 'tiles' });
  for (const id of vis) tiles.append(tile(id));
  strip.append(tiles, el('div', { className: 'jack' }, 'OUT'));

  function tile(id) {
    const def = BLOCKS[id];
    if (!def) return el('div', { className: 'tile hidden-blk', dataset: { id } }, el('span', { className: 'nm' }, HIDDEN[id]), el('span', { className: 'ty' }, 'internal'));
    const on = def.sw ? !!mem[def.sw[0] * 128 + def.sw[1]] : true;
    const vi = def.varSel ? mem[def.varSel[0] * 128 + def.varSel[1]] : null;
    const led = el('button', { className: 'led' + (on ? ' on' : ''), title: def.sw ? 'On/Off' : 'always on', disabled: !def.sw });
    led.style.setProperty('--c', vi != null && vi < 3 ? VAR_COLORS[vi] : def.color);
    const t = el('div', { className: 'tile' + (on ? '' : ' off') + (store.selected === id ? ' sel' : '') + (def.fixedPos ? ' fixed' : ''),
      dataset: { id }, tabIndex: 0, title: def.name },
      led, el('span', { className: 'nm' }, def.short), el('span', { className: 'ty' }, store.typeName(def) || ''));
    t.style.setProperty('--c', def.color);
    led.onclick = e => { e.stopPropagation(); if (def.sw) store.toggle(def); };
    t.onclick = () => { if (!t.dataset.dragged) store.onSelect(id); };
    t.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); store.onSelect(id); }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.altKey && !def.fixedPos) {
        e.preventDefault(); const ids = [...tiles.children].map(x => +x.dataset.id); const i = ids.indexOf(id);
        const j = i + (e.key === 'ArrowLeft' ? -1 : 1); if (j < 0 || j >= ids.length) return;
        ids.splice(i, 1); ids.splice(j, 0, id); drop(id, ids);
      }
    };
    if (!def.fixedPos) t.onpointerdown = e => startDrag(e, t, id);
    return t;
  }

  // Pointer-based dragging (mouse and touch)
  function startDrag(e, t, id) {
    if (e.button > 0 || e.target.classList.contains('led')) return;
    const x0 = e.clientX; let dragging = false;
    const move = ev => {
      if (!dragging && Math.abs(ev.clientX - x0) < 6) return;
      if (!dragging) { dragging = true; t.classList.add('drag'); t.dataset.dragged = '1'; }
      t.style.transform = `translateX(${ev.clientX - x0 - (t._shift || 0)}px)`;
      // Live reordering based on tile centers
      const sibs = [...tiles.children].filter(x => x !== t);
      let before = null;
      for (const s of sibs) { const r = s.getBoundingClientRect(); if (ev.clientX < r.left + r.width / 2) { before = s; break; } }
      const last = sibs[sibs.length - 1];
      if (!before && last && BLOCKS[+last.dataset.id]?.fixedPos) before = last;   // never after CAB
      const r0 = t.getBoundingClientRect().left;
      if (before !== t.nextSibling) {
        tiles.insertBefore(t, before);
        const r1 = t.getBoundingClientRect().left; t._shift = (t._shift || 0) + (r1 - r0);
        t.style.transform = `translateX(${ev.clientX - x0 - t._shift}px)`;
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
      if (!dragging) return;
      t.classList.remove('drag'); t.style.transform = ''; t._shift = 0;
      setTimeout(() => delete t.dataset.dragged, 0);
      drop(id, [...tiles.children].map(x => +x.dataset.id));
    };
    // Listen on window: the tile loses pointer capture when it is moved in the DOM
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }

  async function drop(id, wantedVis) {
    if (wantedVis.join() === vis.join()) return onChange?.();
    const wanted = wantedVis.filter(x => BLOCKS[x]);
    if (mode === 'snap') {
      const cur = configOf(mem), best = bestConfig(wanted, id, cur);
      const curVis = visibleOf(TABLE[keyOf(cur)] || order, false);
      if (!best || best.k === keyOf(cur) || best.vis.indexOf(id) === curVis.indexOf(id)) {
        store.hint(`${BLOCKS[id].name}: the Katana allows this position in no chain pattern.`);
        return onChange?.();
      }
      await store.applyConfig(best.c);
      store.hint(`${CHAIN_NAMES[best.c.ptn]} · ${describe(best.c)}`);
    } else {
      // Free order: internal blocks keep their position relative to their neighbors
      const full = orderOf(mem).filter(x => x !== id);
      const after = wantedVis[wantedVis.indexOf(id) + 1];
      const pos = after != null ? full.indexOf(after) : full.indexOf(0x12);   // before CAB when dragged to the end
      full.splice(pos < 0 ? full.length : pos, 0, id);
      await store.applyOrder(full);
    }
    onChange?.();
  }
  return strip;
}

export function describe(c) {
  return [
    c.pdl ? 'Pedal FX post amp' : 'Pedal FX at input',
    c.eq1 ? 'EQ 1 post amp' : 'EQ 1 pre amp',
    c.sr ? 'Send/Return post reverb' : 'Send/Return post amp',
  ].join(' · ');
}
export { TABLE, keyOf };
