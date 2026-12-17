import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as K from '../web/katana.js';

const hex = u => [...u].map(b => b.toString(16).padStart(2, '0')).join(' ').toUpperCase();
const dataUrl = new URL('../web/data/katana_mk2.json', import.meta.url);
const data = existsSync(dataUrl) ? JSON.parse(readFileSync(dataUrl)) : null;   // generated locally (tools/build_data.sh), not part of the project
if (!data) console.log('Note: web/data/katana_mk2.json missing – data-based tests skipped');

// Reference frames (FxFloorBoard / BTS)
assert.equal(hex(K.dt1([0x7F,0,0,1],[1],0x00)), 'F0 41 00 00 00 00 33 12 7F 00 00 01 01 7F F7');      // editor mode on
assert.equal(hex(K.rq1([0,1,0,0], 2, 0x00)), 'F0 41 00 00 00 00 33 11 00 01 00 00 00 00 00 02 7D F7'); // current patch
assert.equal(hex(K.sizeField(1992)), '00 00 0F 48');                                                  // 7-bit size (temp buffer)
assert.deepEqual(K.fromLinear(K.toLinear([0x60,0,1,0x7F]) + 1), [0x60,0,2,0]);                      // page overflow
const p = K.parse(K.dt1([0x60,0,5,0x22],[0x0F,0x50]));
assert.ok(p.ok && p.data[0] === 0x0F && K.decode2x7(0x0F,0x50) === 2000);

// Examples from docs/PROTOCOL.md §9
assert.equal(hex(K.dt1([0x60,0,0,0x10],[1],0x10)), 'F0 41 10 00 00 00 33 12 60 00 00 10 01 0F F7');
assert.equal(hex(K.dt1([0x60,0,5,2],[3,16],0x10)), 'F0 41 10 00 00 00 33 12 60 00 05 02 03 10 06 F7');
assert.equal(hex(K.dt1([0x7F,0,1,0],[0,1],0x10)), 'F0 41 10 00 00 00 33 12 7F 00 01 00 00 01 7F F7');

if (data) {
// Blocks from the Roland table: total & gapless address layout
assert.equal(data.blocks.length, 31);
assert.equal(data.blocks.find(b => b.name === 'Fx(1)').size, 225);
// Roland: 88 parameters with 2x7 (delay times, assign min/max …) excluding the 16-byte name
assert.equal(data.params.filter(x => x.s === 2).length, 88);

}

// Mock round trip: handshake, read block, write parameter
const amp = new K.MockAmp(m => setTimeout(() => cli.receive(m), 0));
const cli = new K.KatanaClient(m => amp.receive(m), { gapMs: 1 });
const info = await cli.handshake();
assert.equal(info.level, 8); assert.equal(cli.dev, 0x00);
const blocks = data ? data.blocks : [{ off: 0, size: 16 }, { off: 16, size: 72 }];
await cli.readTemp(blocks);
assert.equal(K.nameFromMem(cli.mem), 'DEMO PATCH');
cli.writeParam(0x22, [77]);
await new Promise(r => setTimeout(r, 30));
assert.equal(amp.mem[0x22], 77);
console.log('OK – all protocol tests passed');
process.exit(0);
