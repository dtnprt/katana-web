"""Amp-to-amp comparison take: play a mono WAV on Scarlett out 4 at a given peak level, record all inputs, align via loopback (In 10), save aligned 1/2/5."""

Usage: python3 tools/ab_take.py <mono.wav> <peak dBFS> <out dir>
A = NAM (amp only) rendered with nam_render.py, played into POWER AMP IN (TS plug, INPUT empty);
B = the DI played through the reamp box into the KATANA patch (Global EQ off for a fair comparison).
Writes room_mb7.wav, e906.wav, lineout.wav aligned to the played signal.
import sys, json, numpy as np
sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parent))
import katana_match as km, ir_measure as m
from pathlib import Path
src, peak_db, out = sys.argv[1], float(sys.argv[2]), Path(sys.argv[3])
out.mkdir(parents=True, exist_ok=True)
x, _ = m.read_wav(src); x = x[:, 0]; x = x / np.abs(x).max() * 10 ** (peak_db / 20)
rig = km.Rig(x, out, 1, 0)
rig.run()
rec, _ = m.read_wav(out / 'rec.wav'); ref = rec[:, 9]
a = x[:4 * 48000]; b = ref[:len(a) + 4 * 48000]
nf = 1 << int(np.ceil(np.log2(len(a) + len(b))))
k = int(np.argmax(np.fft.irfft(np.fft.rfft(b, nf) * np.conj(np.fft.rfft(a, nf)), nf)[:len(b) - len(a)]))
res = {}
for c, n in ((0, 'room_mb7'), (1, 'e906'), (4, 'lineout'), (9, 'ref')):
    y = rec[k:k + len(x), c]
    res[n] = round(20 * np.log10(np.abs(y).max() + 1e-12), 1)
    if n != 'ref':
        m.write_wav(out / f'{n}.wav', y[:, None], 48000)
print(json.dumps(res))
