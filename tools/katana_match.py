#!/usr/bin/env python3
"""Match the KATANA MkII to a NAM profile by reamping, and save the result as a Tone Studio patch (.tsl).

Chain: DI WAV -> Scarlett out 4 -> reamp box -> KATANA -> cab -> mic (Scarlett in 1). The played signal is
recorded back through a hardware loopback (capture 10 = PCM 4), so PipeWire buffer slips do not matter.
Target: DI -> NAM profile (+ cab IR if the profile is amp-only). The search compares long-term 1/3-octave
spectrum shape and dynamics, and walks amp type, gain, booster and EQ via SysEx in the temporary patch.

  python3 tools/katana_match.py --nam NAM/x.nam [--ir NAM/cab.wav] --name "My Patch" [--slot B3]

Needs a Python with torch + neural-amp-modeler for rendering (env NAM_PYTHON). --slot overwrites a user
channel after backing it up to data/; without it the result stays in the temp buffer and the .tsl file.
"""
import argparse, datetime, json, os, re, subprocess, sys, time
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import ir_measure as m
import katana_sysex as K

FS = 48000
SINK = 'alsa_output.usb-Focusrite_Scarlett_8i6_USB_F8AT5VH2510C43-00.pro-output-0'
SRC = 'alsa_input.usb-Focusrite_Scarlett_8i6_USB_F8AT5VH2510C43-00.pro-input-0'
OUT_CH, REF_CH = 3, 9                      # 0-based: out 4, capture 10 (loopback PCM 4)
NAM_PYTHON = os.environ.get('NAM_PYTHON', '/tmp/claude-1000/s/050052874653/scratchpad/namenv/bin/python')
DATA = json.load(open(ROOT / 'web/data/katana_mk2.json'))
AMP = {24: 'Lead', 23: 'Brown', 31: 'Lead (Variant)', 32: 'Brown (Variant)', 4: 'HiGain Stack', 6: 'Extreme Lead',
       7: 'Core Metal', 21: 'R-Fier Modern', 22: 'T-Amp Lead', 16: 'BG Lead', 20: 'R-Fier Vintage',
       30: 'Crunch (Variant)', 11: 'Crunch', 18: 'MS-1959 I', 13: 'VO Drive', 8: 'Clean', 9: 'Clean Twin', 29: 'Clean (Variant)',
       0: 'Natural Clean', 2: 'Combo Crunch', 3: 'Stack Crunch', 10: 'Pro Crunch', 12: 'Deluxe Crunch', 14: 'VO Lead',
       15: 'Match Drive', 17: 'BG Drive', 19: 'MS-1959 I+II', 5: 'Power Drive'}
SETS = {'high': [24, 23, 31, 32, 4, 6, 7, 21, 22, 16],
        'crunch': [11, 30, 23, 32, 18, 13, 3, 2, 12, 10],
        'clean': [8, 29, 9, 0, 12, 11, 30]}
PRM = {'type': 0x21, 'gain': 0x22, 'bass': 0x24, 'middle': 0x25, 'treble': 0x26, 'presence': 0x27, 'volume': 0x28,
       'boost': 0x10, 'btype': 0x11, 'bdrive': 0x12, 'btone': 0x14, 'blevel': 0x17, 'ns': 5 * 128 + 0x66,
       'eq1': 0x40, 'eq1sel': 0x41}
# Graphic EQ in EQ 1, which sits after the amp (EQ 2 is always right before the amp on the MkII).
# Raw 0..48 = -12..+12 dB in 0.5 dB steps.
GEQ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
GEQ_ADDR = 0x4D
OFF = {5 * 128 + 0x62: 0, 5 * 128 + 0x66: 0, 0x40: 0, 0x60: 0, 128: 0, 384: 0, 640: 0, 672: 0, 704: 0, 720: 0,
       6 * 128 + 0x14: 0, 6 * 128 + 0x16: 0}         # loop, NS, EQ1/2, MOD, FX, delays, reverb, pedal FX, solo, contour
SLOTS = {'PANEL': 0, 'A1': 1, 'A2': 2, 'A3': 3, 'A4': 4, 'B1': 5, 'B2': 6, 'B3': 7, 'B4': 8}
CENTERS = [80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300]


def spectrum(y, fs=FS):
    n = 8192; w = np.hanning(n); S = np.zeros(n // 2 + 1)
    for i in range(0, len(y) - n, n // 2):
        S += np.abs(np.fft.rfft(y[i:i + n] * w)) ** 2
    return np.fft.rfftfreq(n, 1 / fs), S


def features(y):
    """1/3-octave long-term spectrum (shape, mean removed), dynamics (std of 25 ms RMS in dB), mean level."""
    f, S = spectrum(y)
    bands = np.array([10 * np.log10(S[(f >= c / 2 ** (1 / 6)) & (f < c * 2 ** (1 / 6))].mean() + 1e-20) for c in CENTERS])
    fr = int(0.025 * FS)
    e = 20 * np.log10(np.sqrt((y[:len(y) // fr * fr].reshape(-1, fr) ** 2).mean(1)) + 1e-12)
    e = e[e > e.max() - 40]
    return bands - bands.mean(), float(e.std()), float(bands.mean())


def has_cab(y):
    """A guitar cab + mic drops steeply above ~5 kHz; an amp without cab does not."""
    f, S = spectrum(y)
    b = lambda a, c: 10 * np.log10(S[(f >= a) & (f < c)].mean() + 1e-20)
    return b(7500, 8500) - b(3600, 4400) < -25


def distance(a, b):
    return float(np.sqrt(np.mean((a[0] - b[0]) ** 2)) + 1.5 * abs(a[1] - b[1]))


class Rig:
    def __init__(self, di, out, mic_ch, room_ch=None):
        self.di, self.out, self.n, self.state = di, out, 0, {}
        self.mic_ch, self.room_ch, self.room = mic_ch, room_ch, None
        seq = np.concatenate([np.zeros(FS), di, np.zeros(FS // 2)])
        play = np.zeros((len(seq), 6)); play[:, OUT_CH] = seq
        self.play = out / 'play.wav'; m.write_wav(self.play, play, FS)
        self.port = K.port()

    def set(self, **kv):
        for k, v in kv.items():
            if k == 'geq':
                if v != self.state.get('geq'):
                    self.geq(v)
                continue
            if self.state.get(k) != v:
                K.send(K.dt1(K.tmp_addr(PRM[k]), [int(v)]), self.port); time.sleep(0.04)
                self.state[k] = v

    def run(self):
        self.n += 1
        time.sleep(0.4)
        rf = self.out / 'rec.wav'
        rec = subprocess.Popen(['pw-record', '--target', SRC, '--rate', str(FS), '--channels', '10', *m.pw_raw(10),
                                '--format', 's32', str(rf)])
        time.sleep(0.8)
        subprocess.run(['pw-play', '--target', SINK, '--rate', str(FS), '--channels', '6', *m.pw_raw(6), str(self.play)],
                       check=True)
        time.sleep(0.4); rec.terminate(); rec.wait()
        x, _ = m.read_wav(rf)
        ref = x[:, REF_CH]
        if np.abs(ref).max() < 1e-4:
            raise RuntimeError('loopback channel 10 is silent: set Scarlett capture 10 to PCM 4 (amixer cset numid=47 20)')
        want, got = 20 * np.log10(np.abs(self.di).max()), 20 * np.log10(np.abs(ref).max())
        if abs(got - want) > 1.0:
            raise RuntimeError(f'out 4 plays {got:.1f} dBFS instead of {want:.1f}: someone changed the Scarlett volume '
                               '(desktop slider)? Set channels 1-4 of the Scarlett sink back to 100%.')
        a = self.di[:4 * FS]; b = ref[:len(a) + 4 * FS]          # locate the excerpt in the loopback
        nf = 1 << int(np.ceil(np.log2(len(a) + len(b))))
        k = int(np.argmax(np.fft.irfft(np.fft.rfft(b, nf) * np.conj(np.fft.rfft(a, nf)), nf)[:len(b) - len(a)]))
        if self.room_ch is not None:
            self.room = x[k:k + len(self.di), self.room_ch]
        return x[k:k + len(self.di), self.mic_ch]

    def geq(self, gains):
        """EQ 1 as graphic EQ (after the amp) with these dB per band, 0.5 dB steps."""
        raw = [int(np.clip(round(g * 2), -24, 24)) + 24 for g in gains]
        self.set(eq1sel=1)
        K.send(K.dt1(K.tmp_addr(GEQ_ADDR), raw + [24]), self.port); time.sleep(0.05)
        self.set(eq1=1)
        self.state['geq'] = [(r - 24) / 2 for r in raw]


def label(st):
    s = f"{str(AMP.get(st['type'], st['type'])):16s} g{st['gain']:3d} b{st['bass']} m{st['middle']} t{st['treble']} p{st['presence']}"
    if any(st.get('geq') or []):
        s += ' geq[' + ' '.join(f'{v:+g}' for v in st['geq']) + ']'
    if st.get('boost'):
        s += f" +{ {1: 'CleanBoost', 12: 'TS', 0: 'MidBoost'}.get(st['btype'], st['btype'])} d{st['bdrive']}"
    return s


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--nam', required=True); ap.add_argument('--ir', help='cab IR, used if the profile has no cab')
    ap.add_argument('--force-ir', action='store_true', help='apply --ir even if the profile seems to contain a cab')
    ap.add_argument('--name', required=True, help='patch name (max 16 characters)')
    ap.add_argument('--slot', choices=list(SLOTS), help='also store to this channel (old one is backed up)')
    ap.add_argument('--set', choices=list(SETS), default='high', help='amp types to try')
    ap.add_argument('--types', help='amp type numbers to try instead of --set, e.g. 20,21,23')
    ap.add_argument('--eq', help='start values bass,middle,treble,presence (0-100), e.g. from the profile notes')
    ap.add_argument('--gain', type=int, default=70, help='start gain for the amp type scan')
    ap.add_argument('--ns-threshold', type=int, default=15, help='noise suppressor threshold for the final patch')
    ap.add_argument('--ts', help='tube screamer in front from the start: drive,tone,level (tone -50..50)')
    ap.add_argument('--di', default=str(ROOT / 'reamp/di_take2.wav'))
    ap.add_argument('--start', type=float, default=3.0); ap.add_argument('--len', type=float, default=15.0)
    ap.add_argument('--boost', type=float, default=10.0, help='DI playback gain in dB')
    ap.add_argument('--volume', type=int, default=30); ap.add_argument('--out')
    ap.add_argument('--mic-ch', type=int, default=2, help='Scarlett input with the cab mic (1-based)')
    ap.add_argument('--room-ch', type=int, help='Scarlett input with a room mic at the listening position (recorded, not matched)')
    ap.add_argument('--refine-only', action='store_true',
                    help='keep the amp settings now in the temp patch, only fit the graphic EQ')
    a = ap.parse_args()
    out = Path(a.out or ROOT / 'reamp' / ('match_' + re.sub(r'[^A-Za-z0-9]+', '_', a.name).strip('_').lower()))
    out.mkdir(parents=True, exist_ok=True)

    # 1) target: DI -> NAM (+ IR for amp-only profiles)
    raw = out / 'target_raw.wav'
    info = json.loads(subprocess.run([NAM_PYTHON, str(HERE / 'nam_render.py'), '--nam', a.nam, '--di', a.di, '--out', str(raw)],
                                     capture_output=True, text=True, check=True).stdout.strip().splitlines()[-1])
    tgt, _ = m.read_wav(raw); tgt = tgt[:, 0]
    cab = has_cab(tgt)
    use_ir = a.ir and (a.force_ir or not cab)
    if use_ir:
        subprocess.run([NAM_PYTHON, str(HERE / 'nam_render.py'), '--nam', a.nam, '--di', a.di, '--ir', a.ir, '--out', str(raw)],
                       capture_output=True, text=True, check=True)
        tgt, _ = m.read_wav(raw); tgt = tgt[:, 0]
    print(f"profile {info.get('name')} ({info.get('gear_type')}), cab in profile: {cab}, IR applied: {bool(use_ir)}", flush=True)

    di, _ = m.read_wav(a.di); di = di[:, 0]
    s0, s1 = int(a.start * FS), int((a.start + a.len) * FS)
    tgt, di = tgt[s0:s1], di[s0:s1] * 10 ** (a.boost / 20)
    T = features(tgt)
    rig = Rig(di, out, a.mic_ch - 1, a.room_ch - 1 if a.room_ch else None)
    if not a.refine_only:
        for lin, v in OFF.items():                            # neutral surroundings: effects, loop, NS off
            K.send(K.dt1(K.tmp_addr(lin), [v]), rig.port); time.sleep(0.03)
        for lin, v in ((0x14, 50), (0x18, 0)):              # booster tone flat, no direct mix
            K.send(K.dt1(K.tmp_addr(lin), [v]), rig.port); time.sleep(0.03)
        rig.state.update(ns=0, eq1=0)
    log = []

    def trial(**kv):
        rig.set(**kv)
        mic = rig.run()
        F = features(mic); d = distance(F, T)
        pk = 20 * np.log10(np.abs(mic).max() + 1e-12)
        log.append(dict(rig.state, dist=round(d, 2), dyn=round(F[1], 2), peak=round(pk, 1),
                        bands=[round(v, 1) for v in (F[0] - T[0])]))
        print(f"#{rig.n:2d} {label(rig.state)} v{rig.state['volume']}  dist {d:5.2f}  dyn {F[1]:.1f}/{T[1]:.1f}  "
              f"peak {pk:.1f}", flush=True)
        if pk > -3 and rig.state['volume'] > 5:               # keep the mic out of clipping
            rig.set(volume=rig.state['volume'] - 8)
        json.dump(log, open(out / 'log.json', 'w'), indent=1)
        return d, mic

    if a.refine_only:                                                        # start from the temp patch as it is
        tm = K.read_patch(DATA['blocks'])
        cur = {k: tm[PRM[k]] for k in PRM}
        rig.state.update(cur)
        cur.pop('eq1', None); cur.pop('eq1sel', None)
        best = (trial()[0], dict(cur))
    else:
        base = dict(gain=a.gain, bass=50, middle=50, treble=50, presence=50, volume=a.volume,
                    boost=0, btype=12, bdrive=10, btone=50, blevel=80)
        if a.eq:
            base.update(zip(('bass', 'middle', 'treble', 'presence'), map(int, a.eq.split(','))))
        if a.ts:
            d_, t_, l_ = map(int, a.ts.split(','))
            base.update(boost=1, btype=12, bdrive=d_, btone=t_ + 50, blevel=l_)
        types = [int(t) for t in a.types.split(',')] if a.types else SETS[a.set]
        res = {t: trial(**dict(base, type=t))[0] for t in types}                 # amp type
        top = sorted(res, key=res.get)[:2]
        best = (min(res.values()), dict(base, type=top[0]))
        for t in top:                                                            # gain
            for g in sorted({max(20, a.gain - 25), max(20, a.gain - 12), min(85, a.gain + 12), 85} - {a.gain}):  # >85 muddy
                d, _ = trial(**dict(base, type=t, gain=g))
                if d < best[0]:
                    best = (d, dict(base, type=t, gain=g))
        if a.set == 'high' or best[1]['gain'] >= 85:    # tube screamer in front: tighter lows (as most high-gain captures)
            for bt, bd in (((12, 0), (12, 20)) if a.ts else ((12, 10), (12, 30), (1, 60))):
                for g in (60, 75, 85):
                    cand = dict(best[1], boost=1, btype=bt, bdrive=bd, gain=g)
                    d, _ = trial(**cand)
                    if d < best[0]:
                        best = (d, cand)
        cur = dict(best[1])
        for k in ('bass', 'middle', 'treble', 'presence'):                       # EQ, one control at a time
            for step in (25, 12, 6):
                for v in (cur[k] - step, cur[k] + step):
                    if 0 <= v <= 100:
                        d, _ = trial(**dict(cur, **{k: v}))
                        if d < best[0]:
                            best = (d, dict(cur, **{k: v}))
                cur = dict(best[1])
    # graphic EQ: undo what is left over, octave by octave (twice, measured each time)
    rig.set(**cur)
    fit = np.zeros(len(GEQ))
    rest = np.array(min(log, key=lambda l: l['dist'])['bands'])           # what the best take still misses
    for _ in range(2):
        for i, c in enumerate(GEQ):
            sel = [j for j, b in enumerate(CENTERS) if c / 2 ** 0.5 <= b < c * 2 ** 0.5]
            if sel and c <= 4000:                              # mic + cab carry little above ~5 kHz
                fit[i] -= 0.8 * np.mean(rest[sel])
        fit = np.clip(np.round(fit * 2) / 2, -12, 12)
        rig.geq(fit)
        d, _ = trial()
        if d < best[0]:
            best = (d, dict(cur, geq=[float(v) for v in fit]))
        rest = np.array(log[-1]['bands'])
    if not best[1].get('geq'):
        rig.set(eq1=0); rig.state['geq'] = []
    cur = dict(best[1])
    if cur.get('geq'):
        rig.geq(cur['geq'])
    for lin, v in ((5 * 128 + 0x67, a.ns_threshold), (5 * 128 + 0x68, 30)):   # noise suppressor: gentle threshold
        K.send(K.dt1(K.tmp_addr(lin), [v]), rig.port); time.sleep(0.03)
    cur['ns'] = 1                                                            # final: noise suppressor on
    d, mic = trial(**cur)
    if d > best[0] + 0.3:                                                    # it eats the playing: leave it off
        print(f'noise suppressor changes the sound (dist {d:.2f} vs {best[0]:.2f}): left off', flush=True)
        cur['ns'] = 0
        d, mic = trial(**cur)
    m.write_wav(out / 'katana_best.wav', (mic / np.abs(mic).max() * 0.5)[:, None], FS)
    m.write_wav(out / 'target.wav', (tgt / np.abs(tgt).max() * 0.5)[:, None], FS)
    if rig.room is not None:
        m.write_wav(out / 'katana_best_room.wav', (rig.room / np.abs(rig.room).max() * 0.5)[:, None], FS)

    # 2) save: whole temp patch -> .tsl (and optionally a user channel)
    mem = K.read_patch(DATA['blocks'])
    for i, c in enumerate(a.name[:16].ljust(16)):
        mem[i] = ord(c) if 32 <= ord(c) < 127 else 32
    memo = (f"{label(cur).strip()} - matched to NAM '{info.get('name')}' by {info.get('modeled_by')}"
            + (f" + IR {Path(a.ir).name}" if use_ir else '') + ' by reamping (katana_match.py)')
    ps = {'UserPatch%' + b['name']: ['%02X' % mem[b['off'] + k] for k in range(b['size'])] for b in DATA['blocks']}
    tsl = out / (re.sub(r'[^A-Za-z0-9]+', '_', a.name).strip('_') + '.tsl')
    json.dump({'name': 'KatanaWeb Reamp', 'formatRev': '0002', 'device': 'KATANA MkII',
               'data': [[{'memo': {'memo': memo, 'isToneCentralPatch': False}, 'paramSet': ps}]]},
              open(tsl, 'w'), ensure_ascii=False)
    result = {'best': cur, 'dist': round(d, 2), 'amp': AMP.get(cur['type']), 'tsl': str(tsl), 'ir': bool(use_ir)}
    if a.slot:
        n = SLOTS[a.slot]
        old = K.read_patch(DATA['blocks'], (0x10, n))
        bak = ROOT / 'data' / f"patch_backup_{a.slot}_{datetime.date.today()}_{''.join(chr(old[i]) for i in range(16)).strip().replace(' ', '_')}.json"
        json.dump({str(k): v for k, v in old.items()}, open(bak, 'w'))
        K.write_patch(DATA['blocks'], mem, (0x10, n)); time.sleep(0.8)
        chk = K.read_patch(DATA['blocks'], (0x10, n))
        bad = [k for k in mem if chk.get(k) != mem[k]]
        if bad:
            raise RuntimeError(f'slot {a.slot}: {len(bad)} bytes differ after writing; backup in {bak}')
        result.update(slot=a.slot, backup=str(bak))
    json.dump(result, open(out / 'best.json', 'w'), indent=1)
    print('BEST', json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
