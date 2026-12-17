// Chain blocks of the Katana MK2 and which parameters belong to which effect type.
// Block IDs = values in the order array 06:00..06:13 (verified on the device).
// Addresses as [page, offset] in the temp buffer.

// Color variations (GREEN/RED/YELLOW) – selector 06:39..06:3D, 0=GREEN 1=RED 2=YELLOW (checked on the device;
// the FxFloorBoard XML labels the selector differently: RED/GREEN/YELLOW).
export const VAR_NAMES = ['GREEN', 'RED', 'YELLOW'];
export const VAR_COLORS = ['#3ddc84', '#ff4a4a', '#ffc21a'];

export const BLOCKS = {
  0x0B: { key: 'pdl', name: 'PEDAL FX', short: 'PDL', color: '#b98cff', sw: [5, 0x50], type: [5, 0x51],
          sel: p => p.p === 5 && p.g === 'Pedal FX' && p.d !== 'FVol:',
          card: t => ({ 0: 'PFX WAH:', 1: 'PFX PBEND:', 2: 'PFX WAH95:' })[t] },
  0x0F: { key: 'bst', name: 'BOOSTER', short: 'BST', color: '#ff4a4a', sw: [0, 0x10], type: [0, 0x11],
          varSel: [6, 0x39], slots: [[6, 0x24], [6, 0x25], [6, 0x26]],
          sel: p => p.p === 0 && p.g === 'Distortion/OD' },
  0x05: { key: 'mod', name: 'MOD', short: 'MOD', color: '#2fb5ff', sw: [1, 0x00], type: [1, 0x01],
          varSel: [6, 0x3A], slots: [[6, 0x27], [6, 0x28], [6, 0x29]],
          sel: p => p.p === 1 || p.p === 2, card: t => fxCard('MOD', t) },
  0x02: { key: 'amp', name: 'AMP', short: 'AMP', color: '#ff7b2e', type: [0, 0x21],
          sel: p => (p.p === 0 && p.g === 'PreAmp') || (p.p === 6 && /^(Solo|Contour)$/.test(p.g)) || (p.p === 15 && /SOLO|Contour/.test(p.d || '')) },
  0x04: { key: 'eq1', name: 'EQ 1', short: 'EQ1', color: '#9ad1ff', sw: [0, 0x40], type: [0, 0x41],
          sel: p => p.p === 0 && p.g === 'Equalizer 1', card: t => (t ? 'GEQ1:' : 'PEQ1:') },
  0x0A: { key: 'eq2', name: 'EQ 2', short: 'EQ2', color: '#9ad1ff', sw: [0, 0x60], type: [0, 0x61],
          sel: p => p.p === 0 && p.g === 'Equalizer 2', card: t => (t ? 'GEQ2:' : 'PEQ2:') },
  0x06: { key: 'fx', name: 'FX', short: 'FX', color: '#c07bff', sw: [3, 0x00], type: [3, 0x01],
          varSel: [6, 0x3B], slots: [[6, 0x2A], [6, 0x2B], [6, 0x2C]],
          sel: p => p.p === 3 || p.p === 4, card: t => fxCard('FX', t) },
  0x0D: { key: 'ns', name: 'NOISE SUPPRESSOR', short: 'NS', color: '#8a8f98', sw: [5, 0x66],
          sel: p => p.p === 5 && p.g === 'Noise Suppressor' },
  0x0C: { key: 'fv', name: 'FOOT VOLUME', short: 'FV', color: '#8a8f98',
          sel: p => p.p === 5 && p.d === 'FVol:' },
  0x01: { key: 'lp', name: 'SEND/RETURN', short: 'S/R', color: '#d0d0d0', sw: [5, 0x62],
          sel: p => p.p === 5 && p.g === 'Send/Return' },
  0x07: { key: 'dd1', name: 'DELAY 1', short: 'DLY1', color: '#3ddc84', sw: [5, 0x00], type: [5, 0x01],
          varSel: [6, 0x3C], slots: [[6, 0x2D], [6, 0x2E], [6, 0x2F]],
          sel: p => p.p === 5 && /^Delay 1/.test(p.g || ''), card: t => delayCards('DD1', t) },
  0x08: { key: 'dd2', name: 'DELAY 2', short: 'DLY2', color: '#3ddc84', sw: [5, 0x20], type: [5, 0x21],
          varSel: [6, 0x3D], slots: [[6, 0x33], [6, 0x34], [6, 0x35]], layer: [[6, 0x36], [6, 0x37], [6, 0x38]],
          sel: p => p.p === 5 && /^Delay 2/.test(p.g || ''), card: t => delayCards('DD2', t) },
  0x09: { key: 'rv', name: 'REVERB', short: 'REV', color: '#ffc21a', sw: [5, 0x40], type: [5, 0x41],
          varSel: [6, 0x3D], slots: [[6, 0x30], [6, 0x31], [6, 0x32]], layer: [[6, 0x36], [6, 0x37], [6, 0x38]],
          sel: p => p.p === 5 && p.g === 'Reverb' },
  0x12: { key: 'cab', name: 'CABINET', short: 'CAB', color: '#a0a4ab', fixedPos: true,
          sel: p => p.p === 6 && p.o === 0x43 },
};
// Internal blocks without their own controls (shown in the chain only optionally)
export const HIDDEN = { 0x00: 'CS', 0x03: 'CH B', 0x0E: 'NS 2', 0x10: 'USB', 0x11: 'CN S', 0x13: 'CN M' };

// MOD/FX: card abbreviation from the parameter list → type number
const FX_CODES = { TW: 0, AW: 1, SWAH: 2, ACS: 3, LM: 4, GEQ: 6, PEQ: 7, GS: 9, SG: 10, WSY: 12, OC: 14, PS: 15, HR: 16,
  AC: 18, PH: 19, FL: 20, TR: 21, RT: 22, UV: 23, SL: 25, VB: 26, RM: 27, HU: 28, '2CE': 29, AGS: 31,
  PH90: 35, FL117: 36, WAH95: 37, DC30: 38, HOC: 39, PBEND: 40 };
function fxCard(prefix, t) {
  const code = Object.keys(FX_CODES).find(k => FX_CODES[k] === t);
  return code ? [`${prefix} ${code}:`, ...(t === 16 ? ['User Scale'] : [])] : null;
}
function delayCards(prefix, t) {
  const c = [`${prefix}:`];
  if (t >= 3 && t <= 5) c.push(`${prefix}: Delay1`, `${prefix}: Delay2`);
  if (t === 9) c.push(`${prefix}: Modulate`);
  if (t === 7 || t === 8) c.push(`${prefix}:Vintage`);
  return c;
}

// Splits a block's parameters into main (matching the current type) and other parameters.
export function blockParams(def, params, typeRaw) {
  const skip = new Set([def.sw, def.type].filter(Boolean).map(([pg, o]) => pg * 128 + o));
  const all = params.filter(p => def.sel(p) && !skip.has(p.p * 128 + p.o) && p.s !== 16 && !/NIU/.test(p.d || '') && !(p.fixed && !p.n));
  let cards = def.card ? def.card(typeRaw) : null;
  if (cards && !Array.isArray(cards)) cards = [cards];
  if (!cards) return { main: all, more: [] };
  const hit = p => cards.some(c => c === 'User Scale' ? /User Scale/.test(p.d || '') : (p.d || '').replace(/\s+/g, ' ') === c);
  // The block's general card (e.g. "MOD:", "DD1:") always belongs to the main parameters
  const general = p => /^(MOD|FX|DD1|DD2):$/.test(p.d || '');
  return { main: all.filter(p => hit(p) || general(p)), more: all.filter(p => !hit(p) && !general(p)) };
}
