#!/usr/bin/env python3
"""Measure a cabinet + mic impulse response with an exponential sine sweep (Farina method).

Plays a sweep through one PipeWire sink (e.g. the KATANA's USB input → power amp → speaker),
records the mic on another PipeWire source at the same time, and deconvolves the recording
into an impulse response (mono WAV, 24 bit). Needs pw-play, pw-record and numpy.

  python3 tools/ir_measure.py --list
  python3 tools/ir_measure.py --sink <node.name> --sink-ch 1,2 --sink-channels 4 \
      --source <node.name> --source-ch 1 --level -30 --out ir/my_cab.wav

Start quiet (--level -30 dBFS, amp volume low) and raise step by step. The sweep is loud.
Watch for monitor loops: the interface must not route the mic input to the output that feeds the amp.
"""
import argparse, json, os, subprocess, sys, tempfile, time, wave
import numpy as np


def nodes():
    out = json.loads(subprocess.run(['pw-dump'], capture_output=True, text=True, check=True).stdout)
    res = []
    for o in out:
        p = (o.get('info') or {}).get('props') or {}
        if p.get('media.class') in ('Audio/Sink', 'Audio/Source'):
            res.append((p['media.class'], p.get('node.name'), p.get('node.description'), p.get('audio.channels'), p.get('audio.rate')))
    # PipeWire often has no audio.rate in the props: take the rate pactl reports (e.g. KATANA: 44100)
    rates = {}
    for kind in ('sinks', 'sources'):
        for line in subprocess.run(['pactl', 'list', 'short', kind], capture_output=True, text=True).stdout.splitlines():
            f = line.split('\t')
            if len(f) > 3 and f[3].split()[-1].endswith('Hz'): rates[f[1]] = int(f[3].split()[-1][:-2])
    return [(c, n, d, ch, r or rates.get(n)) for c, n, d, ch, r in res]


def pw_raw(n):
    """Fixed AUX channel map and no remixing: otherwise PipeWire treats e.g. 6 channels as 5.1 and
    downmixes 'center' (channel 3) onto channels 1/2 of a pro-audio device."""
    return ['--channel-map', ','.join('AUX%d' % i for i in range(n)), '-P', '{ stream.dont-remix = true }']


def sweep(fs, dur, f1, f2, level_db):
    t = np.arange(int(dur * fs)) / fs
    L = dur / np.log(f2 / f1)
    s = np.sin(2 * np.pi * f1 * L * (np.exp(t / L) - 1))
    fade = int(0.02 * fs)                                   # short fades against clicks
    s[:fade] *= np.linspace(0, 1, fade); s[-fade:] *= np.linspace(1, 0, fade)
    inv = s[::-1] * np.exp(-t / L)                          # inverse filter: time reversal + 6 dB/oct compensation
    return s * 10 ** (level_db / 20), inv, L


def write_wav(path, data, fs, bits=24):
    data = data[:, None] if data.ndim == 1 else data
    full = (1 << (bits - 1)) - 1
    q = np.clip(np.round(data * full), -full - 1, full).astype('<i4')
    raw = q.view(np.uint8).reshape(-1, 4)[:, :3].tobytes() if bits == 24 else q.astype('<i2').tobytes()
    with wave.open(str(path), "wb") as w:
        w.setnchannels(data.shape[1]); w.setsampwidth(bits // 8); w.setframerate(fs); w.writeframes(raw)


def _read_float_wav(path):
    """IEEE float WAV (format 3, e.g. many IRs), which the wave module refuses."""
    import struct
    d = open(path, 'rb').read(); i = 12; ch = fs = bits = None
    while i + 8 <= len(d):
        cid, size = d[i:i + 4], struct.unpack('<I', d[i + 4:i + 8])[0]
        if cid == b'fmt ':
            _, ch, fs, _, _, bits = struct.unpack('<HHIIHH', d[i + 8:i + 24])
        elif cid == b'data':
            x = np.frombuffer(d[i + 8:i + 8 + size], '<f4' if bits == 32 else '<f8').astype(np.float64)
            return x.reshape(-1, ch), fs
        i += 8 + size + (size & 1)
    raise ValueError('no data chunk')


def read_wav(path):
    try:
        w = wave.open(str(path), 'rb')
    except wave.Error as e:
        if 'format: 3' in str(e):
            return _read_float_wav(path)
        raise
    with w:
        n, ch, sw, fs = w.getnframes(), w.getnchannels(), w.getsampwidth(), w.getframerate()
        b = w.readframes(n)
    if sw == 4: x = np.frombuffer(b, '<i4').astype(np.float64) / 2 ** 31
    elif sw == 2: x = np.frombuffer(b, '<i2').astype(np.float64) / 2 ** 15
    elif sw == 3:
        a = np.frombuffer(b, np.uint8).reshape(-1, 3)
        x = (a[:, 0].astype(np.int32) | (a[:, 1].astype(np.int32) << 8) | (a[:, 2].astype(np.int32) << 16))
        x = np.where(x >= 1 << 23, x - (1 << 24), x).astype(np.float64) / 2 ** 23
    else: raise ValueError('unsupported sample width')
    return x.reshape(-1, ch), fs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--list', action='store_true', help='list PipeWire sinks/sources and exit')
    ap.add_argument('--sink'); ap.add_argument('--source')
    ap.add_argument('--sink-channels', type=int, default=2, help='channel count of the sink (KATANA Pro: 4)')
    ap.add_argument('--sink-ch', default='1,2', help='1-based sink channels that get the sweep')
    ap.add_argument('--source-channels', type=int, default=0, help='channel count of the source (0 = from pw-dump)')
    ap.add_argument('--source-ch', type=int, default=1, help='1-based source channel with the mic')
    ap.add_argument('--rate', type=int, default=0, help='sample rate (0 = sink rate from pw-dump, else 48000)')
    ap.add_argument('--level', type=float, default=-30.0, help='sweep level in dBFS (start low!)')
    ap.add_argument('--dur', type=float, default=8.0); ap.add_argument('--f1', type=float, default=20.0); ap.add_argument('--f2', type=float, default=20000.0)
    ap.add_argument('--ir-len', type=float, default=0.2, help='IR length in seconds (cab IRs: 0.1–0.5)')
    ap.add_argument('--repeat', type=int, default=1, help='average several sweeps (less noise)')
    ap.add_argument('--out', default='ir/cab.wav')
    a = ap.parse_args()

    if a.list:
        for c, n, d, ch, r in nodes(): print(f'{c:13} {n}  ({d}, {ch} ch, {r} Hz)')
        return
    if not a.sink or not a.source: ap.error('--sink and --source are required (see --list)')
    info = {n: (ch, r) for _, n, _, ch, r in nodes()}
    fs = a.rate or int((info.get(a.sink) or (0, 48000))[1] or 48000)
    src_ch = a.source_channels or int((info.get(a.source) or (1, 0))[0] or 1)
    s, inv, L = sweep(fs, a.dur, a.f1, a.f2, a.level)
    play = np.zeros((len(s) + int(1.5 * fs), a.sink_channels))   # sweep + 1.5 s tail for the decay
    for c in a.sink_ch.split(','): play[:len(s), int(c) - 1] = s

    tmp = tempfile.mkdtemp(prefix='irm-')
    pf, irs = os.path.join(tmp, 'sweep.wav'), []
    write_wav(pf, play, fs)
    for k in range(a.repeat):
        rf = os.path.join(tmp, f'rec{k}.wav')
        rec = subprocess.Popen(['pw-record', '--target', a.source, '--rate', str(fs), '--channels', str(src_ch), *pw_raw(src_ch), '--format', 's32', rf])
        time.sleep(0.8)                                            # let the recorder settle
        subprocess.run(['pw-play', '--target', a.sink, '--rate', str(fs), '--channels', str(a.sink_channels), *pw_raw(a.sink_channels), pf], check=True)
        time.sleep(0.3); rec.terminate(); rec.wait()
        x, rfs = read_wav(rf)
        if rfs != fs: sys.exit(f'recording rate {rfs} ≠ {fs}')
        y = x[:, a.source_ch - 1]
        peak = np.max(np.abs(y)); print(f'sweep {k + 1}: recorded peak {20 * np.log10(peak + 1e-12):.1f} dBFS')
        if peak > 0.89: print('  WARNING: recording close to clipping – lower --level or the input gain')
        if peak < 0.003: print('  WARNING: almost no signal – check routing/levels')
        n = 1 << int(np.ceil(np.log2(len(y) + len(inv))))
        h = np.fft.irfft(np.fft.rfft(y, n) * np.fft.rfft(inv, n), n)
        irs.append(h)
    h = np.mean(irs, axis=0)
    i0 = int(np.argmax(np.abs(h)))                              # linear IR peak (harmonics land before it)
    start = max(0, i0 - int(0.001 * fs))                          # keep 1 ms pre-delay
    seg = h[start:start + int(a.ir_len * fs)].copy()
    fo = int(0.25 * len(seg)); seg[-fo:] *= 0.5 * (1 + np.cos(np.linspace(0, np.pi, fo)))   # half-Hann fade-out
    seg /= np.max(np.abs(seg))
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    write_wav(a.out, seg * 0.891, fs)                             # −1 dBFS peak
    write_wav(os.path.splitext(a.out)[0] + '_raw.wav', h[start:start + 2 * fs] / np.max(np.abs(h)) * 0.891, fs)
    # quick look at the magnitude response (1/3 octave)
    H = np.abs(np.fft.rfft(seg, 1 << 16)); f = np.fft.rfftfreq(1 << 16, 1 / fs)
    print('response (dB, 1/3 oct):', ' '.join(f'{int(c)}:{20 * np.log10(np.mean(H[(f > c / 1.12) & (f < c * 1.12)]) + 1e-12):.0f}'
                                              for c in [63, 125, 250, 500, 1000, 2000, 4000, 8000, 12500]))
    print('IR written:', os.path.abspath(a.out), f'({fs} Hz, {len(seg)} samples)')


if __name__ == '__main__':
    main()
