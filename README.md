# Katana MK2 – Docs & Web Editor

* **Web editor** (`web/`): browser editor for the Boss Katana MK2 over USB (Web MIDI, no driver, runs on Linux).
* **Documentation** (`docs/`): [PROTOCOL.md](docs/PROTOCOL.md) (SysEx protocol), [PARAMETERS.md](docs/PARAMETERS.md) (all ≈ 1460 parameters, generated), [PEDAL.md](docs/PEDAL.md) (concept for an ESP32-S3/RP2040 touch pedal).
* **Firmware basis** (`firmware/katana_mk2_params.h`): generated C tables.

## Usage

```sh
./serve.sh            # → http://localhost:8765
```

Open Chromium/Chrome/Edge (or Firefox ≥ 108), connect the Katana via USB and power it on, click **CONNECT**, allow MIDI/SysEx access.
`?demo` (button **DEMO**) starts a simulated amp – this lets you explore everything without a device. The browser must use `localhost` or https.
On Linux the Katana should be visible with `amidi -l`; no other program (BOSS Tone Studio, Katatone, FxFloorBoard) may be connected at the same time.

Layout as in BOSS Tone Studio:

* **EDITOR** – amp section with rotary knobs; **signal chain** as tiles: drag = move, click = edit effect, LED = on/off.
  Mode *Katana patterns* snaps to the nearest arrangement supported by the device (7 patterns × pedal FX/EQ1/S/R position, as in BTS);
  mode *Free ⚠* writes the order directly (like FxFloorBoard "Custom"). Effect editor with type selection, color variations GREEN/RED/YELLOW,
  the knobs of the selected type and all remaining parameters. Sub tabs *ASSIGNS* (Knob/Exp/GA-FC/FS) and *ALL PARAMETERS* with search
  (alongside *EFFECTS*).
* **LIBRARIAN** – all 9 slots: load, copy/paste, rename, init, import/export (`.tsl`, `.syx`, `.katana.json`),
  full backup as `.tsl` and restore. `.tsl` is interchangeable with BOSS Tone Studio and FxFloorBoard.
* **SYSTEM** – USB, global EQ, line out, power amp in, GA-FC, MIDI; back up/restore as JSON.
* **TOOLS** – patch summary as text, patch list, raw view of the chain, send arbitrary SysEx; SysEx monitor at the bottom.
* **WRITE** saves the editor patch to a selectable channel (with confirmation).

Not implemented yet (FxFloorBoard has it): EZ Tone, export as MK1 `.tsl`.

### BOSS Tone Studio on Linux (for cross-checking)

```sh
tools/bts-wine.sh                 # uses data/bts_katana2_w210.zip, prefix data/wine-bts
BTS_DEVTOOLS=1 tools/bts-wine.sh  # additionally Chrome DevTools on 127.0.0.1:9333
```

The script unpacks the installer without running it and patches a function (3 bytes) that crashes under Wine. BTS unpacks its UI
via the ZIP folder feature of the Windows shell, which Wine does not support; the script instead unpacks it beforehand with `7z`. It also registers
fonts so that CEF displays text. The Wine prefix only sees `C:` and the COM ports, not the home directory.
BTS and this editor must not be connected at the same time.

## Develop

```sh
node tests/protocol.test.mjs                       # protocol tests (reference frames, mock amp)
tools/build_data.sh <FxFloorBoard-zip> [<BTS-zip>]  # generate data, PARAMETERS.md, C header (+ optional comparison)
```

`web/katana.js` = protocol (no DOM, portable), `web/app.js` = UI (`ui.js` controls, `fx.js` effect blocks, `chain.js` signal chain, `files.js` file formats), `web/chain_table.js` = measured chain table, `web/data/katana_mk2.json` = parameter database.

## Status and limitations

* Protocol checked on a MkII head (reading, temp buffer, chain). The new UI has so far only been tested in demo mode. **WRITE and the librarian actions permanently overwrite slots** – save a backup first.
* Read order, timeouts and error handling are kept simple (no automatic retry).

## License and data sources

The project is licensed under the **GNU GPL v3** (see `LICENSE`), because the parameter database is derived from GPL data.

The parameter database (`web/data/katana_mk2.json`) and the files generated from it (`docs/PARAMETERS.md`, `firmware/katana_mk2_params.h`)
are generated **only** from *Katana FxFloorBoard MK2* by Colin Willcocks (GPL v3, sourceforge.net/projects/fxfloorboard):
`midi.xml` (addresses, ranges, names, selection lists, assign targets), `default.syx` and `system.syx` (initial values).
A few documented corrections (unused bytes, ranges of some assign min/max values) are in `tools/extract_params_gpl.py`.
No data from BOSS TONE STUDIO is used or redistributed.

Regenerate (nothing is executed, the archives are only unpacked and read as text):

```sh
tools/build_data.sh data/Katana_Mk2_FxFloorBoard_source_code_20240515.zip
# optional, local only: compare with BOSS Tone Studio's address table
tools/build_data.sh data/Katana_Mk2_FxFloorBoard_source_code_20240515.zip data/bts_katana2_w210.zip
```

Comparison result (FxFloorBoard vs. BTS 2.1.0): all 1465 patch and 155 system addresses, the block layout and the 1045 assign targets match.
Differences: assign min/max ranges (BTS: generic 0–127, FxFloorBoard: 0–100), selection lists that are longer in newer firmware
(the additional values have no label in either source and stay hidden), display ranges (FxFloorBoard shows EQ gains as ±12 dB
in 0.5 dB steps, BTS as raw −24…+24) and initial values (different INIT patch).
Katatone (Apache 2.0) was read as a reference; no code was taken from it.
