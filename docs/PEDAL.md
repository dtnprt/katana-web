# Touch Pedal (ESP32-S3 / RP2040) – Concept

Goal: a foot pedal with a touchscreen that fully controls the Katana MK2 **via USB**. The pedal is the **USB host** and the Katana the device –
the protocol is the same as in the web editor ([PROTOCOL.md](PROTOCOL.md)); the pedal plays the role of the "editor".

## Choice of controller

| | ESP32-S3 | RP2040 |
|---|---|---|
| USB host | native USB OTG (ESP-IDF `usb_host`; MIDI class via component/TinyUSB host) | natively only practical on the device side; host via **Pico-PIO-USB** + TinyUSB (`tuh_midi`) |
| Display | RGB/SPI + LVGL, plenty of RAM/PSRAM | SPI display + LVGL possible, RAM tight (264 KB) |
| Recommendation | **ESP32-S3** (single chip, ready-made boards with touch displays, enough RAM for LVGL) | feasible, more effort for the host stack |

Both have enough performance: the entire patch mirror is ≈ 2 KB, a SysEx buffer 256 B.

> Hardware notes: as a USB *device*, the Katana provides no power for a host – the pedal must **supply VBUS itself**
> (5 V, switch/current limiter) and needs a USB-B-to-OTG cable. For a prototype with a development board, mind the VBUS jumper/diode.
> The behavior of the Katana on an embedded host (enumeration, timing) is **untested**.

## Software layers

```
┌ UI (LVGL): channel tiles · effect switches · knobs · tuner/looper placeholder
├ Pedal logic: presets, setlist, footswitch actions, tap tempo
├ katana_client  ← port of web/katana.js (frame building, checksum, send queue ≥ 20 ms, handshake, block reads, mirror)
├ sysex_rx       ← reassembly up to F7, checksum verification, DT1 → mirror + callback
└ usb_midi_host  ← TinyUSB / ESP-IDF USB host, bulk IN/OUT, USB-MIDI event packets (CIN 4–7 for SysEx)
```

### What carries over 1:1

* `checksum`, `toLinear/fromLinear`, `frame`, `parse`, `SysexAssembler`, `KatanaClient` in `web/katana.js` are deliberately small, nearly stateless and DOM-free –
  portable to C in ≈ 200 lines.
* The parameter table comes ready-made as a C header: **`firmware/katana_mk2_params.h`** (`tools/gen_docs.py` generates it from the JSON database):
  `katana_blocks[]` (blocks to read) and `katana_params[]` (offset, size, range, offset bias, initial value).
* The tests (`tests/protocol.test.mjs`) provide reference frames for unit tests on the host (`gcc`, no hardware).

### USB-MIDI specifics

On USB, SysEx travels in 4-byte packets (`cable/CIN, b1, b2, b3`): CIN `4` = SysEx continues, `5` = ends with 1 byte, `6` = ends with 2, `7` = ends with 3.
A 141-byte frame is ≈ 47 packets – the library (`tuh_midi_stream_read/write`) usually handles this; otherwise pack it yourself.

## Core actions and their addresses (temp buffer, DT1 with 1 byte)

All from Roland's table (`docs/PARAMETERS.md`, generated locally, see README); `01` = on, `00` = off.

| Action | Address |
|---|---|
| Select channel (Panel/A1–A4/B1–B4) | `7F 00 01 00` ⇒ `00 nn` |
| Booster on/off | `60 00 00 10` |
| MOD on/off | `60 00 01 00` |
| FX on/off | `60 00 03 00` |
| Delay 1 / Delay 2 on/off | `60 00 05 00` / `60 00 05 20` |
| Reverb on/off | `60 00 05 40` |
| Patch name | `60 00 00 00` (16 bytes) |

Footswitch logic: send changes immediately as DT1 and update the mirror; in editor mode the Katana itself reports changes on its panel, so the display stays in sync.
Save persistently only on an explicit command (`7F 00 01 04`).

## Milestones

1. **Host test (PC):** `katana_client` in C, unit tests against the reference frames; optionally a Linux tool with ALSA rawmidi against the real Katana (handshake + `readTemp`).
2. **USB host on the board:** enumeration of the Katana, identity request/reply, read level – test on hardware (resolve open items from PROTOCOL.md §11).
3. **Mirror & live switching:** channel changes, effect switches, feedback from the panel.
4. **Touch UI:** tiles, knobs; read patch names.
5. **Presets/setlists** (flash/LittleFS), tap tempo (delay time 2×7), expression via ADC (pedal → parameter, e.g. master/wah).
