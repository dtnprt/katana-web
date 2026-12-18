#!/usr/bin/env python3
"""Render a DI WAV through a NAM profile (.nam), optionally followed by a cab IR. Needs torch + neural-amp-modeler.

  python tools/nam_render.py --nam profile.nam --di di.wav [--ir cab.wav] --out target.wav

SlimmableContainer files (several sizes in one file) use the largest submodel.
"""
import argparse, json, sys
from pathlib import Path
import numpy as np
import torch
from nam.models._from_nam import init_from_nam

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ir_measure as m


def load(path):
    d = json.load(open(path))
    meta = d.get('metadata') or {}
    if d.get('architecture') == 'SlimmableContainer':
        d = max(d['config']['submodels'], key=lambda s: s.get('max_value', 0))['model']
    net = init_from_nam(d); net.eval()
    return net, meta, d.get('sample_rate') or 48000


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--nam', required=True); ap.add_argument('--di', required=True)
    ap.add_argument('--ir'); ap.add_argument('--out', required=True)
    a = ap.parse_args()
    net, meta, sr = load(a.nam)
    di, fs = m.read_wav(a.di)
    if fs != sr:
        sys.exit(f'DI is {fs} Hz, profile expects {sr} Hz')
    with torch.no_grad():
        y = net(torch.from_numpy(di[:, 0].astype(np.float32))[None], pad_start=True)[0].numpy().astype(np.float64)
    if a.ir:
        ir, ifs = m.read_wav(a.ir)
        if ifs != fs:
            sys.exit(f'IR is {ifs} Hz, need {fs} Hz')
        h = ir[:, 0]
        n = 1 << int(np.ceil(np.log2(len(y) + len(h))))
        y = np.fft.irfft(np.fft.rfft(y, n) * np.fft.rfft(h, n), n)[:len(y)]
    y = y / (np.abs(y).max() + 1e-12) * 0.5
    m.write_wav(a.out, y[:, None], fs)
    print(json.dumps({'name': meta.get('name'), 'gear_type': meta.get('gear_type'), 'modeled_by': meta.get('modeled_by'),
                      'input_level_dbu': meta.get('input_level_dbu')}, ensure_ascii=False))


if __name__ == '__main__':
    main()
