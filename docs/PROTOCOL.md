# Boss Katana MK2 – USB-MIDI/SysEx Protocol

Documentation of the editor protocol that *BOSS TONE STUDIO for KATANA MkII* uses to control the amp.
The description is platform-independent (browser, Linux, ESP32-S3, RP2040).

> **Verification status (honest):** All information comes from three independent sources (see §10) that
> agree with each other. The web editor and the tests run against a simulated amp; **a test on real hardware
> is still pending.** Items that come from only one source or were *inferred* from code are marked ⚠.

## 1 Transport

* On its USB-B port the Katana MK2 enumerates as a **class-compliant USB-MIDI device** (port name contains `KATANA`).
  On Linux: `amidi -l` (ALSA rawmidi, e.g. `hw:1,0,0`); in the browser, Web MIDI with `sysex: true`.
* Only **System Exclusive** is used (Roland manufacturer ID `41`). A SysEx message can be up to
  ≈ 141 bytes long (128 data bytes) and is delivered in one piece by USB-MIDI.
* Only **one editor** may be connected to an amp at a time (BOSS Tone Studio and this editor are mutually exclusive).

## 2 Frame format

All numbers are hexadecimal. Every byte between `F0` and `F7` is ≤ `7F`.

```
DT1 (send/report data):     F0 41 <dev> 00 00 00 33 12 <addr:4> <data:1..128> <chk> F7
RQ1 (request data):         F0 41 <dev> 00 00 00 33 11 <addr:4> <size:4>       <chk> F7
Identity request:           F0 7E 7F 06 01 F7
Identity reply:             F0 7E <dev> 06 02 41 33 03 … F7
```

| Field | Meaning |
|---|---|
| `41` | Roland |
| `<dev>` | Device ID. **Measured on the MkII head: `00`** (responds to `00` and `7F`, ignores `10`). Take the value from the identity reply (byte 2), as BTS does. |
| `00 00 00 33` | Model ID "KATANA" (4 bytes) |
| `12` / `11` | DT1 / RQ1 |
| `<addr>` | 4 × 7-bit address, see §3 |
| `<size>` | Number of bytes, 7-bit encoded like an address (`1992` → `00 00 0F 48`) |
| `<chk>` | Roland checksum |

### Checksum

Computed over address + data (or address + size), **not** over the header:

```
chk = (128 − (Σ bytes mod 128)) mod 128
```

Example – enable editor mode: `F0 41 10 00 00 00 33 12 7F 00 00 01 01 <chk> F7`, Σ = 7F+00+00+01+01 = 0x81 → 0x81 mod 128 = 1 → `chk = 7F`.

## 3 Addresses

An address is four 7-bit bytes. Treated as a number (base 128):

```
linear = ((a0·128 + a1)·128 + a2)·128 + a3          a = [a0 a1 a2 a3]
```

Arithmetic (adding offsets, block lengths) is done in **linear space**; encoding back happens only for the wire.
An overflow of byte 3 (`7F`+1) therefore carries into byte 2 – there is **no** bit 7 (`0x80`).
Example: `60 00 01 7F` + 1 = `60 00 02 00`. The same encoding applies to the RQ1 size field.

The temp buffer is addressed as "pages" of 128 bytes: address `60 00 <page> <offset>`, linear index in the buffer = `page·128 + offset`.

> Roland's `address_map.js` stores addresses in a "pre-nibble" notation (`0x60000000`, block base `0x0100` = page 01).
> On the wire this is `addr & 0x7F7F7F7F`. Blocks longer than 128 bytes (e.g. `Fx(1)`, 225 bytes) continue into the next page in linear
> space; **parameter offsets within a block are counted linearly** (offset 0x80 = next page, offset 0).

## 4 Values

| Type | Encoding |
|---|---|
| `1×7` | 1 byte, 0–127. Stored raw value = display value + `ofs` (e.g. EQ gain −20…+20 dB ⇒ raw 0…40, `ofs` = 20). |
| `2×7` | 2 bytes, `hi·128 + lo` (e.g. delay time 1…2000 ms: 2000 = `0F 50`) |
| String | 16 bytes ASCII (patch name, `20`–`7D`), padded with spaces |

Selection lists (amp type, effect type …) are raw values 0…n; the labels are in [PARAMETERS.md](PARAMETERS.md).
Which parameters of an effect group *take effect* depends on the selected type – but the amp holds the values of **all** types
at the same time (e.g. the parameter set for every MOD type lives in `Fx(1)`), so they can be read and written independently.

## 5 Memory map

| Address | Content |
|---|---|
| `00 00 00 00` … | **System**: USB level, global EQ, line out, GAFC function (`00 00 01 20`) |
| `00 01 00 00` | **Info**: current patch/channel number (2 bytes, `00 nn`) – read with RQ1 |
| `00 02 00 00` | **MIDI** settings |
| `10 00 00 00` … `10 08 00 00` | **User patches 1…9** (each `10 nn 00 00`), same layout as the temp buffer |
| `60 00 00 00` | **Temp buffer**: the currently sounding, editable patch |
| `7F 00 00 00` | Commands (§6) |
| `7F 01 02 00` | Status (e.g. pedal/level meter, GAFC type `7F 01 02 02`) |

### Patch blocks (same for temp buffer and user patches)

Offset = linear index in the patch (`page·128 + offset`), length in bytes. Source: Roland's address table, lengths confirmed by Katatone
(`mk2_blocks`).

| Block | Page:Off | Length | Content |
|---|---|---|---|
| PatchName | 00:00 | 16 | Name |
| Patch_0 | 00:10 | 72 | Booster, preamp, EQ 1 |
| Eq(2) | 00:60 | 24 | EQ 2 |
| Fx(1) | 01:00 | 225 | MOD (all types) |
| Fx(2) | 03:00 | 225 | FX (all types) |
| Delay(1) / Delay(2) | 05:00 / 05:20 | 26 | Delay 1 / 2 |
| Patch_1 | 05:40 | 91 | Reverb, pedal FX, send/return, NS, master |
| Patch_2 | 06:20 | 36 | Chain, panel positions, solo, contour base |
| Status | 06:50 | 18 | Effect switch state (Booster, MOD, FX …) |
| KnobAsgn | 07:00 | 34 | Knob assign |
| ExpPedalAsgn (+MinMax) | 08:00 (+30) | 34 (+78) | Assign for expression pedal |
| GafcExp1/2/3Asgn (+MinMax) | 09:/0A:/0B: | 34 (+78) | GA-FC EXP 1–3 |
| GafcExExp1/2/3Asgn (+MinMax) | 0C:/0D:/0E: | 34 (+78) | GA-FC-EX EXP 1–3 |
| CtrlAsgn / FsAsgn | 0F:00 / 0F:08 | 8 / 2 | Control/FS assign |
| Patch_Mk2V2 | 0F:10 | 22 | Additional parameters from FW 2 (solo EQ/delay …) |
| Contour(1..3) | 0F:30 / 38 / 40 | 2 each | Contour |

The individual parameters with address, range and label: **[PARAMETERS.md](PARAMETERS.md)** (generated from FxFloorBoard's `midi.xml`, see README).

### Signal chain (06:00–06:23)

**Order array `06:00`–`06:13` (20 bytes)** – lies in the padding of Patch_1 and is therefore missing from Roland's block table and from `.tsl` files;
FxFloorBoard writes it for its free chain ("CUSTOM"). Each byte is a block ID in signal order:

| ID | Block | ID | Block | ID | Block | ID | Block |
|---|---|---|---|---|---|---|---|
| 00 | CS (internal) | 05 | MOD (FX1) | 0A | EQ 2 | 0F | Booster |
| 01 | Send/Return | 06 | FX (FX2) | 0B | Pedal FX | 10 | USB (internal) |
| 02 | Amp (channel A) | 07 | Delay 1 | 0C | Foot Volume | 11 | CN_S (internal) |
| 03 | Channel B (internal) | 08 | Delay 2 | 0D | Noise Suppressor | 12 | Cab |
| 04 | EQ 1 | 09 | Reverb | 0E | NS 2 (internal) | 13 | CN_M (internal) |

**The amp recomputes the array itself** as soon as one of these bytes changes (measured on hardware):

| Address | Meaning | Values |
|---|---|---|
| `06:20` | Chain pattern | 0…6 = CHAIN 1, 2-1, 2-2, 3-1, 3-2, 4-1, 4-2 |
| `06:21` | Send/return position | 0 = after amp, 1 = after reverb |
| `06:22` | EQ 1 position | 0 = before amp, 1 = after amp |
| `06:23` | Pedal FX position | 0 = input, 1 = after amp |
| `06:19` | ⚠ EQ 2 position | moves EQ 2 only relative to the internal block CS; meaning unclear |

All 7 × 2⁴ = 112 combinations were measured; each yields its own valid permutation (table: `web/chain_table.js`).
If the same pattern is written again, the amp does not recompute. A **freely written array** at `06:00` is stored unchanged –
⚠ whether it is also routed that way in terms of sound has not yet been checked by ear.

### Color variations (GREEN/RED/YELLOW)

Booster, MOD, FX, Delay 1 and Reverb each have three type memories; the selector says which one is currently active.
**Value 0 = GREEN, 1 = RED, 2 = YELLOW** (confirmed on hardware; the FxFloorBoard XML labels this incorrectly).

| Effect | Select | Type memory G/R/Y | Active type |
|---|---|---|---|
| Booster | 06:39 | 06:24–26 | 00:11 |
| MOD | 06:3A | 06:27–29 | 01:01 |
| FX | 06:3B | 06:2A–2C | 03:01 |
| Delay 1 | 06:3C | 06:2D–2F | 05:01 |
| Reverb / Delay 2 | 06:3D | 06:30–32 (RV), 06:33–35 (DD2), 06:36–38 (mode) | 05:41 / 05:21 |

The active type mirrors the memory of the selected color. Changing the type therefore also writes the memory of the active color (as BTS does).

## 6 Commands

| Purpose | Frame (address ⇒ data) | Source |
|---|---|---|
| Read editor level | RQ1 `7F 00 00 00`, size 1 ⇒ reply `08` (MkII) | BTS |
| Editor mode on / off | DT1 `7F 00 00 01` ⇒ `01` / `00` | BTS, FxFloorBoard |
| Read editor revision | RQ1 `7F 00 00 03`, size 1 | BTS |
| Read current patch number | RQ1 `00 01 00 00`, size 2 ⇒ DT1 `00 nn` | BTS, FxFloorBoard |
| Select channel/patch | DT1 `00 01 00 00` ⇒ `00 nn` | BTS (patch list bound to `System%Info`) |
| ~~Select channel/patch~~ | DT1 `7F 00 01 00` ⇒ `00 nn` – **no effect on the MkII** (tested) | BTS (`PATCH_SELECT`, unused), Katatone |
| Save temp buffer to slot | DT1 `7F 00 01 04` ⇒ `00 nn` | BTS (`PATCH_WRITE`), FxFloorBoard |
| Clear/initialize temp buffer | DT1 `7F 01 00 03` | BTS (`PATCH_TEMP_CLEAR`) ⚠ effect untested |

`nn` – channel number 0…8: Panel = 0, A1–A4 = 1–4, B1–B4 = 5–8 (the Katana-50 only has A1, A2, B1, B2 as 1, 2, 5, 6).
**Confirmed on hardware:** `10 nn 00 00` is the slot of channel `nn` (name in the temp buffer = name in `10 nn` of the active channel).
In the librarian, BTS writes slots directly via DT1 to `10 nn …` (without going through the temp buffer).

**Saving** is destructive: `7F 00 01 04` permanently overwrites the channel. The web editor asks for confirmation first.

## 7 Connection sequence (as in BTS)

1. Send identity request; check reply `F0 7E <dev> 06 02 41 33 03 …` (byte 5 = `41`, byte 6 = `33`); remember `<dev>`.
2. RQ1 `7F 00 00 00` (1 byte) – level must be **8**. Lower ⇒ the amp is older than the editor expects; higher ⇒ the editor is too old.
3. DT1 `7F 00 00 01` ⇒ `01` (editor mode). From now on the Katana itself reports changes to knobs/switches as DT1 (same format, address in the temp buffer).
4. RQ1 `7F 00 00 03` (revision, 1 byte).
5. Read patch names, system, temp buffer, status block by block.
6. On exit: DT1 `7F 00 00 01` ⇒ `00`.

Timeout for an RQ1 reply: 15 s (BTS); an error at level/identity usually means "wrong mode/another editor active".

## 8 Reading and writing

* **Read:** RQ1 with block address and length. The amp replies with one or more DT1 (each ≤ 128 data bytes) with
  *the same or consecutive* addresses. Match replies by **address**, not by order, and take the length actually
  delivered (the amp truncates at block boundaries). End of reply = silence of ≈ 100–300 ms.
* **Read block by block** (as BTS does), not as a single giant RQ1 across gaps. FxFloorBoard, by contrast, reads `60 00 00 00` with size
  `00 00 0F 48` (1992 bytes) in one go – this also works, but is the less clean method.
* **Write a single parameter:** DT1 to the parameter address, 1 or 2 data bytes. Takes effect immediately in the temp buffer and is heard immediately, but is
  not saved until `7F 00 01 04` is sent.
* **Multiple bytes:** up to 128 data bytes per DT1; block writes in chunks of ≤ 128.
* **Pacing:** ≥ **20 ms** between two messages (BTS: `interval = 20`). Katatone additionally waits `len·1000/3125` ms, which is not necessary
  on USB but harmless. Never send a new RQ1 while a reply is still in progress.
* Raw bytes ≥ `80` must never appear in data (they would be interpreted as a MIDI status byte) – the editor checks this on import.

## 9 Frame examples

```
Editor mode on (dev 00)    F0 41 10 00 00 00 33 12 7F 00 00 01 01 7F F7
Read patch number          F0 41 10 00 00 00 33 11 00 01 00 00 00 00 00 02 7D F7
Select channel A1          F0 41 10 00 00 00 33 12 00 01 00 00 00 01 7E F7
Booster on                 F0 41 10 00 00 00 33 12 60 00 00 10 01 0F F7      (Σ = 60+10+01 = 0x71 → chk = 128−113 = 0F)
Delay 1 time 400 ms        F0 41 10 00 00 00 33 12 60 00 05 02 03 10 06 F7   (400 = 3·128 + 16)
```

The tests in `tests/protocol.test.mjs` check checksum, address overflow, size field and a complete handshake against a mock amp.

## 10 Sources and cross-check

| Source | Contribution |
|---|---|
| **BOSS TONE STUDIO for KATANA MkII 2.1.0** (`js/config/address_map.js`, `product_setting.js`, `address_const.js`, `midi_connect_controller.js`) | authoritative address/size/range table, handshake, command addresses, pacing (20 ms) |
| **Katana FxFloorBoard MK2** (SourceForge, `midi.xml`, `SysxIO.cpp`; GPL) | selection list labels, parameter/group names, channel numbers, bulk read |
| **Katatone** (github.com/jpbarraca/katatone) | address arithmetic (7-bit linear space), block lengths (`mk2_blocks`), Gen 3 variant |

Cross-check: 1465 parameter addresses (Roland) unique, all of them also present in FxFloorBoard's `midi.xml`, which is the sole source of the shipped database (`tools/extract_params_gpl.py`, comparison: `tools/compare_params.py`); 495 of 535 selection lists match the FxFloorBoard XML in value range –
the 40 differences are newer firmware entries missing from the older XML (shown as "Value N" in the editor). Block lengths: Roland = Katatone = FxFloorBoard.

### Distinction from Gen 3 / MK1

Katatone describes the **Katana Gen 3** (model ID `01 05 07`, nibble addresses, 80 blocks). The MK2 uses model ID `00 00 00 33` and the
considerably smaller layout described here. The MK1 shares the model ID but has a different parameter layout and editor level – **this editor is for the MK2 only.**

## 11 Open items

* Confirmed on hardware: device ID 00, editor level 8, slot numbering, chain computation, color order. Open: `7F 01 00 03`, `06:19`, sound of a free chain.
* Effect-specific parameter visibility (which knobs belong to which MOD/FX type) cannot be derived from the address table; the editor shows all groups.
