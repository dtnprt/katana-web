// Boss Katana MK2 – SysEx protocol (transport-independent, no DOM).
// See docs/PROTOCOL.md. Everything here is deliberately small and nearly stateless so it
// ports 1:1 to C/C++ (ESP32-S3 / RP2040 with TinyUSB MIDI host).

export const SYSEX_START = 0xF0, SYSEX_END = 0xF7, ROLAND = 0x41;
export const MODEL_ID = [0x00, 0x00, 0x00, 0x33];     // model ID "KATANA" (4 bytes)
export const DEFAULT_DEVICE_ID = 0x00;                 // observed on the device (replies to 00 and 7F, NOT to 10); taken over from the identity reply
export const EDITOR_LEVEL = 8;                          // MkII communication level (BTS 2.1.0)
export const CMD_RQ1 = 0x11, CMD_DT1 = 0x12;

// Addresses (4 × 7 bits)
export const ADDR_TEMP = [0x60, 0x00, 0x00, 0x00];    // temporary patch buffer ("temp buffer")
export const TEMP_PAGES = 16;                          // pages 00..0F
export const TEMP_SIZE = 15 * 128 + 72;                // 1992 bytes (page 0F has only 72)
export const ADDR_EDITOR_LEVEL = [0x7F, 0x00, 0x00, 0x00];
export const ADDR_EDITOR_MODE = [0x7F, 0x00, 0x00, 0x01];
export const ADDR_EDITOR_REVISION = [0x7F, 0x00, 0x00, 0x03];
export const ADDR_PATCH_SELECT = [0x7F, 0x00, 0x01, 0x00];
export const ADDR_CHANNEL = [0x00, 0x01, 0x00, 0x00];  // current patch number (info block)
export const ADDR_WRITE_SLOT = [0x7F, 0x00, 0x01, 0x04];

export const CHANNELS = ['Panel', 'A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4'];
export const ADDR_USER = n => [0x10, n, 0x00, 0x00];  // slot n (0=Panel, 1..8=A1..B4) – verified on the device
export const ADDR_SYSTEM = [0x00, 0x00, 0x00, 0x00];
export const ADDR_MIDI = [0x00, 0x02, 0x00, 0x00];
export const ADDR_TEMP_CLEAR = [0x7F, 0x01, 0x00, 0x03];
export const PATCH_MEM = TEMP_PAGES * 128;            // 2048-byte mirror per patch
// Memory regions mirrored by the client (linear start address, size)
export const REGIONS = {
  temp: { addr: [0x60, 0, 0, 0], size: PATCH_MEM },
  system: { addr: [0, 0, 0, 0], size: 4 * 128 },
  midi: { addr: [0, 2, 0, 0], size: 128 },
};
for (let n = 0; n < 9; n++) REGIONS['user' + n] = { addr: [0x10, n, 0, 0], size: PATCH_MEM };

// ---- 7-bit address arithmetic -------------------------------------------------
export const toLinear = a => (((a[0] * 128 + a[1]) * 128 + a[2]) * 128 + a[3]);
export function fromLinear(n) {
  return [(n >> 21) & 0x7F, (n >> 14) & 0x7F, (n >> 7) & 0x7F, n & 0x7F];
}
export const sizeField = fromLinear;                   // RQ1 size: same 7-bit encoding
export const sizeFromField = toLinear;

// ---- Roland checksum -------------------------------------------------------
export function checksum(bytes) {
  let sum = 0;
  for (const b of bytes) sum += b;
  return (128 - (sum % 128)) % 128;
}

export function frame(cmd, addr, body, dev = DEFAULT_DEVICE_ID) {
  const payload = [...addr, ...body];
  return Uint8Array.from([SYSEX_START, ROLAND, dev, ...MODEL_ID, cmd, ...payload, checksum(payload), SYSEX_END]);
}
export const dt1 = (addr, data, dev = DEFAULT_DEVICE_ID) => frame(CMD_DT1, addr, data, dev);
export const rq1 = (addr, size, dev = DEFAULT_DEVICE_ID) => frame(CMD_RQ1, addr, sizeField(size), dev);

export const IDENTITY_REQUEST = Uint8Array.from([0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7]);

// Parser: returns {cmd, addr:[4], data:Uint8Array, ok} or null (not Katana / not RQ1/DT1)
export function parse(msg) {
  if (msg.length < 14 || msg[0] !== SYSEX_START || msg[msg.length - 1] !== SYSEX_END) return null;
  if (msg[1] !== ROLAND) return null;
  for (let i = 0; i < MODEL_ID.length; i++) if (msg[3 + i] !== MODEL_ID[i]) return null;
  const cmd = msg[7];
  if (cmd !== CMD_DT1 && cmd !== CMD_RQ1) return null;
  const payload = msg.slice(8, msg.length - 2);
  const ok = checksum(payload) === msg[msg.length - 2];
  return { cmd, dev: msg[2], addr: Array.from(payload.slice(0, 4)), data: payload.slice(4), ok };
}

// Reassembles SysEx from arbitrary byte chunks (Web MIDI normally delivers whole messages).
export class SysexAssembler {
  constructor() { this.buf = []; }
  push(bytes, cb) {
    for (const b of bytes) {
      if (b === SYSEX_START) this.buf = [b];
      else if (this.buf.length) {
        this.buf.push(b);
        if (b === SYSEX_END) { cb(Uint8Array.from(this.buf)); this.buf = []; }
      }
    }
  }
}

// ---- Value encoding ----------------------------------------------------------
export const encode2x7 = v => [(v >> 7) & 0x7F, v & 0x7F];
export const decode2x7 = (hi, lo) => (hi << 7) | lo;

export function nameFromMem(mem) {
  let s = '';
  for (let i = 0; i < 16; i++) s += String.fromCharCode(mem[i] >= 0x20 && mem[i] < 0x7F ? mem[i] : 0x20);
  return s.trimEnd();
}
export function nameToBytes(name) {
  const out = [];
  for (let i = 0; i < 16; i++) { const c = name.charCodeAt(i); out.push(c >= 0x20 && c < 0x7F ? c : 0x20); }
  return out;
}

// ---- Client -----------------------------------------------------------------
// send(Uint8Array) is provided by the transport (Web MIDI, mock, later USB host).
export class KatanaClient {
  constructor(send, { dev = DEFAULT_DEVICE_ID, gapMs = 20 } = {}) {
    this.rawSend = send; this.dev = dev; this.gapMs = gapMs;
    this.mem = new Uint8Array(PATCH_MEM);              // mirror of the temp buffer
    this.regions = Object.entries(REGIONS).map(([name, r]) => ({ name, lin: toLinear(r.addr), size: r.size,
      buf: name === 'temp' ? this.mem : new Uint8Array(r.size) }));
    this.user = Array.from({ length: 9 }, (_, n) => this.regions.find(r => r.name === 'user' + n).buf);
    this.sys = this.regions.find(r => r.name === 'system').buf;
    this.midi = this.regions.find(r => r.name === 'midi').buf;
    this.onRegion = null;    // (name, offset, Uint8Array) – DT1 to another region (library/system)
    this.channel = null;
    this.onParam = null;     // (linearOffset, Uint8Array) – device reports a change / read reply
    this.onChannel = null;   // (n)
    this.onLog = null;       // ('tx'|'rx', bytes, parsed)
    this.onIdentity = null;
    this._queue = []; this._timer = null; this._waiters = [];
    this.asm = new SysexAssembler();
  }
  // Send queue with minimum gap (the Katana chokes on bursts)
  send(msg) {
    this._queue.push(msg);
    if (!this._timer) this._pump();
  }
  _pump() {
    const m = this._queue.shift();
    if (!m) { this._timer = null; return; }
    this.onLog?.('tx', m, parse(m));
    this.rawSend(m);
    this._timer = setTimeout(() => this._pump(), this.gapMs);
  }
  receive(bytes) { this.asm.push(bytes, m => this._handle(m)); }
  _handle(m) {
    const p = parse(m);
    this.onLog?.('rx', m, p);
    if (!p) {
      if (m[1] === 0x7E && m[3] === 0x06 && m[4] === 0x02 && m[5] === ROLAND) { this.dev = m[2]; this.onIdentity?.(m); }
      return;
    }
    if (p.cmd !== CMD_DT1 || !p.ok) return;
    const lin = toLinear(p.addr), base = toLinear(ADDR_TEMP);
    this.onRaw?.(lin, p.data);
    if (lin >= base && lin < base + this.mem.length) {
      const off = lin - base;
      this.mem.set(p.data.subarray(0, this.mem.length - off), off);
      this.onParam?.(off, p.data);
    } else if (this._toRegion(lin, p.data)) {
      /* library / system */
    } else if (lin === toLinear(ADDR_CHANNEL) && p.data.length >= 2) {
      this.channel = p.data[1];
      this.onChannel?.(this.channel);
    }
    this._waiters.forEach(w => w());
  }
  // Waits until nothing has arrived for `ms` (end of a multi-part reply)
  _quiet(ms, timeout) {
    return new Promise((res, rej) => {
      let t = setTimeout(done, timeout), q = null;
      const poke = () => { clearTimeout(q); q = setTimeout(done, ms); };
      const self = this;
      function done() { clearTimeout(t); clearTimeout(q); self._waiters = self._waiters.filter(w => w !== poke); res(); }
      this._waiters.push(poke);
    });
  }
  _toRegion(lin, data) {
    for (const r of this.regions) {
      if (r.name === 'temp' || lin < r.lin || lin >= r.lin + r.size) continue;
      const off = lin - r.lin;
      r.buf.set(data.subarray(0, r.size - off), off);
      this.onRegion?.(r.name, off, data);
      return true;
    }
    return false;
  }
  identity() { this.send(IDENTITY_REQUEST); }
  // Read any region (reply lands in the matching mirror); larger regions in 128-byte chunks like BTS
  async read(addr, size, chunk = 128) {
    const lin = toLinear(addr);
    for (let o = 0; o < size; o += chunk) {
      this.send(rq1(fromLinear(lin + o), Math.min(chunk, size - o), this.dev));
      await this._quiet(120, 4000);
    }
  }
  // Read/write patch blocks from a base address (temp or slot)
  async readBlocks(baseAddr, blocks, progress) {
    const base = toLinear(baseAddr);
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      this.send(rq1(fromLinear(base + b.off), b.size, this.dev));
      await this._quiet(120, 4000);
      progress?.(i + 1, blocks.length);
    }
  }
  writeBlocks(baseAddr, mem, blocks) {
    const base = toLinear(baseAddr);
    for (const b of blocks)
      for (let o = 0; o < b.size; o += 128) {
        const off = b.off + o, len = Math.min(128, b.size - o);
        this.send(dt1(fromLinear(base + off), Array.from(mem.subarray(off, off + len)), this.dev));
      }
  }
  async readPatch(n, blocks, progress) { await this.readBlocks(ADDR_USER(n), blocks, progress); return this.user[n]; }
  async readPatchNames() { for (let n = 0; n < 9; n++) { this.send(rq1(ADDR_USER(n), 16, this.dev)); } await this._quiet(150, 3000); return this.user.map(nameFromMem); }
  writePatch(n, mem, blocks) { this.user[n].set(mem.subarray(0, PATCH_MEM)); this.writeBlocks(ADDR_USER(n), mem, blocks); }
  writeAt(addr, bytes) { this._toRegion(toLinear(addr), Uint8Array.from(bytes)); this.send(dt1(addr, bytes, this.dev)); }
  // Wait until the send queue is empty (e.g. before a channel change after a bulk write)
  drain() { return new Promise(res => { const t = () => (this._timer || this._queue.length) ? setTimeout(t, 20) : res(); t(); }); }
  setEditorMode(on) { this.send(dt1(ADDR_EDITOR_MODE, [on ? 1 : 0], this.dev)); }
  async readChannel() { this.send(rq1(ADDR_CHANNEL, 2, this.dev)); await this._quiet(150, 1500); return this.channel; }
  // Like BTS: its patch list writes the current patch number (System%Info, 00 01 00 00); 7F 00 01 00 is ignored by the amp
  selectChannel(n) { this.send(dt1(ADDR_CHANNEL, [0x00, n], this.dev)); }
  // Reads 1 byte (level/revision) and returns it
  async readByte(addr) {
    const lin = toLinear(addr); let got = null;
    const old = this.onRaw; this.onRaw = (l, d) => { if (l === lin) got = d[0]; };
    this.send(rq1(addr, 1, this.dev)); await this._quiet(100, 2000);
    this.onRaw = old; return got;
  }
  // Official connect sequence (BTS): identity → check level → editor mode → revision
  async handshake() {
    this.identity(); await this._quiet(150, 2000);
    const level = await this.readByte(ADDR_EDITOR_LEVEL);
    if (level === null) throw new Error('No reply (editor level). Is the Katana in play mode and no other editor connected?');
    if (level !== EDITOR_LEVEL) throw new Error(`Editor level ${level} ≠ ${EDITOR_LEVEL}: firmware does not match this editor.`);
    this.setEditorMode(true);
    this.revision = await this.readByte(ADDR_EDITOR_REVISION);
    return { dev: this.dev, level, revision: this.revision };
  }
  // Reads the temp buffer block by block (like BTS); blocks = [{off,size}]
  async readTemp(blocks, progress) { await this.readBlocks(ADDR_TEMP, blocks, progress); return this.mem; }
  writeParam(offset, bytes) { this.mem.set(bytes, offset); this.send(dt1(fromLinear(toLinear(ADDR_TEMP) + offset), bytes, this.dev)); }
  writeToSlot(n) { this.send(dt1(ADDR_WRITE_SLOT, [0x00, n], this.dev)); }
  // Write the buffer back block by block (imported patch); blocks = [{off,size}], ≤128 bytes per DT1
  writeTemp(mem, blocks) { this.mem.set(mem.subarray(0, this.mem.length)); this.writeBlocks(ADDR_TEMP, mem, blocks); }
}

// ---- Mock amp (demo mode & tests) -------------------------------------------
// Behaves like the device: device ID 00, temp buffer, 9 slots, system; selecting a channel loads
// the slot into the temp buffer, PATCH_WRITE stores it back.
export class MockAmp {
  constructor(reply, dev = 0x00) {
    this.reply = reply; this.dev = dev; this.channel = 1; this.editor = false;
    this.space = new Map();                    // region name → {lin, buf}
    for (const [name, r] of Object.entries(REGIONS)) this.space.set(name, { lin: toLinear(r.addr), buf: new Uint8Array(r.size) });
    this.mem = this.space.get('temp').buf;
    this.mem.set(nameToBytes('DEMO PATCH'), 0);
    this.mem[0x20] = 1; this.mem[0x21] = 0x16; this.mem[0x22] = 60;
    this.asm = new SysexAssembler();
  }
  user(n) { return this.space.get('user' + n).buf; }
  _find(lin) { for (const r of this.space.values()) if (lin >= r.lin && lin < r.lin + r.buf.length) return r; return null; }
  receive(bytes) { this.asm.push(bytes, m => this._on(m)); }
  _send(addr, data) { this.reply(dt1(addr, data, this.dev)); }
  _on(m) {
    if (m[1] === 0x7E && m[3] === 0x06 && m[4] === 0x01) {
      return setTimeout(() => this.reply(Uint8Array.from([0xF0, 0x7E, this.dev, 0x06, 0x02, 0x41, 0x33, 0x03, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0xF7])), 5);
    }
    const p = parse(m); if (!p || !p.ok) return;
    if (p.dev !== this.dev && p.dev !== 0x7F) return;              // like the device: wrong ID is ignored
    const lin = toLinear(p.addr);
    if (p.cmd === CMD_RQ1) {
      const size = sizeFromField(Array.from(p.data.slice(0, 4)));
      if (lin === toLinear(ADDR_CHANNEL)) return this._send(ADDR_CHANNEL, [0, this.channel]);
      if (lin === toLinear(ADDR_EDITOR_LEVEL)) return this._send(ADDR_EDITOR_LEVEL, [EDITOR_LEVEL]);
      if (lin === toLinear(ADDR_EDITOR_REVISION)) return this._send(ADDR_EDITOR_REVISION, [0]);
      const r = this._find(lin); if (!r) return;
      for (let o = 0; o < size; o += 128) {
        const len = Math.min(128, size - o), s = lin - r.lin + o;
        setTimeout(() => this._send(fromLinear(lin + o), Array.from(r.buf.subarray(s, s + len))), 5 + o / 8);
      }
    } else {
      if (lin === toLinear(ADDR_EDITOR_MODE)) this.editor = p.data[0] === 1;
      else if (lin === toLinear(ADDR_CHANNEL) || lin === toLinear(ADDR_PATCH_SELECT)) { this.channel = p.data[1]; this.mem.set(this.user(this.channel)); }
      else if (lin === toLinear(ADDR_WRITE_SLOT)) { this.user(p.data[1]).set(this.mem); this.channel = p.data[1]; }
      else { const r = this._find(lin); if (r) { r.buf.set(p.data.subarray(0, r.buf.length - (lin - r.lin)), lin - r.lin); this.onWrite?.(lin, p.data, r); } }
    }
  }
}
