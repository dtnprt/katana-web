// Patch files: BOSS Tone Studio liveset (.tsl), SysEx (.syx), own .katana.json.
// .tsl: {"name","formatRev":"0002","device":"KATANA MkII","data":[[{memo, paramSet:{"UserPatch%<Block>":["HH",…]}}…]]}
// Block names (= .tsl keys) and sizes are the device's memory layout (data.blocks). Older files (e.g. from
// FxFloorBoard) sometimes have shorter blocks – whatever is present is taken, the rest keeps its default.
import * as K from './katana.js';

const toHex = arr => Array.from(arr, b => b.toString(16).padStart(2, '0').toUpperCase());

export function initPatch(DATA, name = 'INIT PATCH') {
  const mem = new Uint8Array(K.PATCH_MEM);
  for (const p of DATA.params) {
    const i = p.p * 128 + p.o;
    if (p.s === 16) { mem.set(K.nameToBytes(name), i); continue; }
    const raw = p.init + p.ofs;
    if (p.s === 2) mem.set(K.encode2x7(raw), i); else mem[i] = raw;
  }
  return mem;
}

export function patchToTsl(DATA, mem) {
  const paramSet = {};
  for (const b of DATA.blocks) paramSet['UserPatch%' + b.name] = toHex(mem.subarray(b.off, b.off + b.size));
  return { memo: { memo: '', isToneCentralPatch: false }, paramSet };
}
export function makeTsl(DATA, patches, name = 'KatanaWeb') {
  return JSON.stringify({ name, formatRev: '0002', device: 'KATANA MkII', data: [patches.map(m => patchToTsl(DATA, m))] });
}

export function parseTsl(DATA, text) {
  const j = JSON.parse(text);
  if (!j || !Array.isArray(j.data)) throw new Error('Not a Tone Studio file (.tsl).');
  if (j.device && !/KATANA/i.test(j.device)) throw new Error(`File is for "${j.device}", not for the Katana.`);
  if (j.device && !/MkII|Mk2|MK 2|MkⅡ/i.test(j.device)) throw new Error(`"${j.device}" is not a Katana MkII – MK1 files are not supported.`);
  const out = [];
  for (const entry of j.data.flat()) {
    const ps = entry?.paramSet; if (!ps) continue;
    const mem = initPatch(DATA, '');
    let hits = 0;
    for (const b of DATA.blocks) {
      const key = Object.keys(ps).find(k => k.replace(/^[^%]*%/, '') === b.name);
      if (!key) continue;
      const bytes = ps[key].map(h => parseInt(h, 16));
      if (bytes.some(x => !(x >= 0 && x <= 0x7F))) throw new Error(`Invalid data in block ${b.name}.`);
      mem.set(bytes.slice(0, b.size), b.off); hits++;
    }
    if (hits) out.push({ mem, name: K.nameFromMem(mem), memo: entry.memo?.memo || '' });
  }
  if (!out.length) throw new Error('The file contains no Katana patches.');
  return { name: j.name || '', patches: out };
}

// SysEx: DT1 sequence into the temp buffer (playing it with a MIDI tool loads the patch)
export function makeSyx(DATA, mem, dev = K.DEFAULT_DEVICE_ID) {
  const parts = [];
  for (const b of DATA.blocks)
    for (let o = 0; o < b.size; o += 128) {
      const off = b.off + o, len = Math.min(128, b.size - o);
      parts.push(K.dt1(K.fromLinear(K.toLinear(K.ADDR_TEMP) + off), Array.from(mem.subarray(off, off + len)), dev));
    }
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let i = 0; for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
// Reads DT1 messages to temp (60 00 …) or slots (10 nn …) → patches
export function parseSyx(DATA, bytes) {
  const patches = new Map();
  new K.SysexAssembler().push(bytes, m => {
    const p = K.parse(m); if (!p || p.cmd !== K.CMD_DT1 || !p.ok) return;
    let key, base;
    if (p.addr[0] === 0x60) { key = 'temp'; base = K.toLinear(K.ADDR_TEMP); }
    else if (p.addr[0] === 0x10 && p.addr[1] < 9) { key = 'user' + p.addr[1]; base = K.toLinear(K.ADDR_USER(p.addr[1])); }
    else return;
    if (!patches.has(key)) patches.set(key, initPatch(DATA, ''));
    const off = K.toLinear(p.addr) - base;
    if (off >= 0 && off < K.PATCH_MEM) patches.get(key).set(p.data.subarray(0, K.PATCH_MEM - off), off);
  });
  if (!patches.size) throw new Error('No Katana patch data (DT1) found in the SysEx file.');
  return [...patches.values()].map(mem => ({ mem, name: K.nameFromMem(mem) }));
}

export function parseJson(text) {
  const j = JSON.parse(text);
  if (j.format !== 'katana-mk2-temp' || !/^[0-9A-F]+$/i.test(j.data)) throw new Error('Not a KatanaWeb patch file.');
  const mem = new Uint8Array(K.PATCH_MEM);
  const raw = Uint8Array.from(j.data.match(/../g).map(h => parseInt(h, 16)));
  if (raw.some(b => b > 0x7F)) throw new Error('File contains invalid bytes (> 0x7F).');
  mem.set(raw.subarray(0, K.PATCH_MEM));
  return [{ mem, name: K.nameFromMem(mem) }];
}

export async function openPatchFile(DATA, file) {
  const n = file.name.toLowerCase();
  if (n.endsWith('.syx')) return { name: file.name, patches: parseSyx(DATA, new Uint8Array(await file.arrayBuffer())) };
  const text = await file.text();
  if (n.endsWith('.json')) return { name: file.name, patches: parseJson(text) };
  return parseTsl(DATA, text);
}

export function download(name, data, type = 'application/octet-stream') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name.replace(/[\\/:*?"<>|]+/g, '_');
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
export function pickFile(accept) {
  return new Promise(res => {
    const i = Object.assign(document.createElement('input'), { type: 'file', accept });
    i.onchange = () => res(i.files[0] || null); i.click();
  });
}

// Text summary of a patch (like FxFloorBoard "Patch Text Summary")
export function summary(DATA, mem, label, display) {
  const lines = [`Patch: ${K.nameFromMem(mem)}`, ''];
  let grp = '';
  for (const p of DATA.params) {
    if (p.s === 16 || /NIU/.test(p.d || '') || (p.fixed && !p.n) || p.p > 6) continue;
    const g = `${p.g || p.b} – ${(p.d || '').replace(/:$/, '')}`;
    if (g !== grp) { lines.push('', `[${g}]`); grp = g; }
    const i = p.p * 128 + p.o, raw = p.s === 2 ? K.decode2x7(mem[i], mem[i + 1]) : mem[i];
    lines.push(`  ${label(p).padEnd(24)} ${display(p, raw)}`);
  }
  return lines.join('\n');
}
