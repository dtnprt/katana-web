#!/usr/bin/env python3
"""Generates web/data/katana_mk2.json from Katana FxFloorBoard MK2 only (Colin Willcocks, GPL v3) –
no Roland data involved, so the result can be distributed under the GPL.

  midi.xml     → addresses, raw ranges (incl. 2-byte values), selection lists, names, units, assign targets
  default.syx  → initial values of the patch parameters (temp buffer dump of an INIT patch)
  system.syx   → initial values of the system parameters

Block layout (names = .tsl keys, offsets, lengths) is the amp's memory layout as documented in docs/PROTOCOL.md
(cross-checked against Katatone `mk2_blocks` and FxFloorBoard `sysxWriter.cpp`).

Usage: python3 -I tools/extract_params_gpl.py <FxFloorBoard source dir> web/data/katana_mk2.json
The files are only read as data, nothing is executed.
"""
import json, os, re, sys
import xml.etree.ElementTree as ET

# (name, linear offset, length) – linear offset = page·128 + offset within the page
BLOCKS = [
    ('PatchName', 0x000, 16), ('Patch_0', 0x010, 72), ('Eq(2)', 0x060, 24),
    ('Fx(1)', 0x080, 225), ('Fx(2)', 0x180, 225), ('Delay(1)', 0x280, 26), ('Delay(2)', 0x2A0, 26),
    ('Patch_1', 0x2C0, 91), ('Patch_2', 0x320, 36), ('Status', 0x350, 18), ('KnobAsgn', 0x380, 34),
    ('ExpPedalAsgn', 0x400, 34), ('ExpPedalAsgnMinMax', 0x430, 78),
    ('GafcExp1Asgn', 0x480, 34), ('GafcExp1AsgnMinMax', 0x4B0, 78),
    ('GafcExp2Asgn', 0x500, 34), ('GafcExp2AsgnMinMax', 0x530, 78),
    ('GafcExp3Asgn', 0x580, 34), ('GafcExp3AsgnMinMax', 0x5B0, 78),
    ('GafcExExp1Asgn', 0x600, 34), ('GafcExExp1AsgnMinMax', 0x630, 78),
    ('GafcExExp2Asgn', 0x680, 34), ('GafcExExp2AsgnMinMax', 0x6B0, 78),
    ('GafcExExp3Asgn', 0x700, 34), ('GafcExExp3AsgnMinMax', 0x730, 78),
    ('CtrlAsgn', 0x780, 8), ('FsAsgn', 0x788, 2), ('Patch_Mk2V2', 0x790, 22),
    ('Contour(1)', 0x7B0, 2), ('Contour(2)', 0x7B8, 2), ('Contour(3)', 0x7C0, 2),
]
# System areas (address bytes 2–4 of 00 xx xx xx); the names only group the SYSTEM page
SYS_BLOCKS = [
    ((0, 0x00), 46, 'System'), ((0, 0x2E), 1, 'SysEqSel'), ((0, 0x2F), 1, 'SysPwrAdj'),
    ((0, 0x30), 24, 'SysEq(1)'), ((0, 0x50), 24, 'SysEq(2)'), ((0, 0x70), 24, 'SysEq(3)'),
    ((0, 0x90), 2, 'LineoutCustom'), ((0, 0x92), 3, 'LineoutCustomSetting(1)'),
    ((0, 0x98), 3, 'LineoutCustomSetting(2)'), ((0, 0xA0), 5, 'GafcSetting'),
    ((1, 0x00), 1, 'Info'), ((2, 0x00), 29, 'Midi'),
]

# Corrections to midi.xml (checked against the amp's own INIT dump default.syx and the protocol notes):
# bytes the MK2 firmware does not use – constant value (taken from default.syx), not shown in the editor
UNUSED = {(0, 0x20), (0, 0x23), (0, 0x2A), (0, 0x2D), (2, 0x0F), (2, 0x17), (2, 0x1A), (2, 0x1B), (2, 0x28), (2, 0x29),
          (4, 0x0F), (4, 0x17), (4, 0x1A), (4, 0x1B), (4, 0x28), (4, 0x29), (6, 0x18)}
UNUSED_SYS = {(0, 0, 0x00), (0, 0, 0x04), (0, 0, 0x05)}       # USB mode/monitor: fixed on the MK2
CHAIN_ARRAY = range(0x300, 0x314)                             # 06:00–06:13, handled by chain.js
# assign min/max of 2-byte targets: midi.xml has a generic 1–1000 ms, the amp uses the target's own range
RANGE_FIX = {(0, 0x36): (0, 10), (0, 0x37): (0, 10)}         # PreAmp Custom Bass/Treble Freq: 11 steps, not 0–100
MINMAX_2B = {'Delay': 2000, 'Reverb': 500, 'Pitch Shifter': 300, 'Harmonist': 300, 'DC-30': 600}

hx = lambda s: int(s, 16)

def load_xml(path):
    raw = open(path, 'rb').read().decode('utf-16').lstrip('\ufeff').replace('encoding="utf-16"', 'encoding="utf-8"', 1)
    return ET.fromstring(raw.encode('utf-8'))

def syx_mem(path, pages):
    """DT1 messages F0 41 00 00 00 00 33 12 a1 a2 a3 a4 data.. sum F7 → {(a2, linear)} memory"""
    d, mem, i = open(path, 'rb').read(), {}, 0
    while (s := d.find(b'\xf0', i)) >= 0:
        e = d.find(b'\xf7', s); m = d[s:e + 1]; i = e + 1
        a = m[8:12]; data = m[12:-2]
        base = a[2] * 128 + a[3]
        for k, b in enumerate(data): mem[(a[1], base + k)] = b
    return mem

def texts(el):
    rec = {}
    for k, key in (('name', 'g'), ('desc', 'd'), ('customdesc', 'n')):
        v = (el.get(k) or '').strip()
        if v and v != 'None': rec[key] = v
    return rec

def parse_range(s):
    rmin, rmax, dmin, dmax = s.split('/')
    num = lambda x: int(float(x)) if float(x) == int(float(x)) and '.' not in x else float(x)
    return hx(rmin), hx(rmax), num(dmin), num(dmax)

def describe(p):
    """Value description of one XML parameter → dict(s, rmin, rmax, r0, r1, dmin, dmax, e, u) or None.
    rmin..rmax = full raw range; r0..r1 ↔ dmin..dmax = the 'range' element (display mapping).
    Values outside the range element are listed as extra entries (e.g. '2000 ms' after 1920–1999)."""
    kids = list(p)
    if not kids: return None
    if all(k.tag == 'DATA' for k in kids):                  # 2-byte value: MSB groups, each with an LSB range
        vals, rngs, u = [], [], ''
        for k in kids:
            m = hx(k.get('value'))
            for c in k:
                if c.get('value') == 'range':
                    a, b, d0, d1 = parse_range(c.get('name')); rngs.append((m * 128 + a, m * 128 + b, d0, d1))
                    u = u or (c.get('desc') or '').strip()
                else:
                    try: vals.append(m * 128 + hx(c.get('value')))
                    except (TypeError, ValueError): pass
        if not rngs: return None
        r0, d0, r1, d1 = rngs[0][0], rngs[0][2], rngs[-1][1], rngs[-1][3]
        return dict(s=2, rmin=min([r0] + vals), rmax=max([r1] + vals), r0=r0, r1=r1, dmin=d0, dmax=d1, u=u)
    rng = [k for k in kids if k.get('value') == 'range']
    enum = {hx(k.get('value')): (k.get('name') or '').strip() for k in kids if k.get('value') != 'range'}
    if rng:
        r0, r1, d0, d1 = parse_range(rng[0].get('name'))
        return dict(s=1, rmin=min([r0] + list(enum)), rmax=max([r1] + list(enum)), r0=r0, r1=r1, dmin=d0, dmax=d1,
                    u=(rng[0].get('desc') or '').strip(), e=enum or None)
    lo, hi = min(enum), max(enum)
    return dict(s=1, rmin=lo, rmax=hi, r0=lo, r1=hi, dmin=lo, dmax=hi, e=enum)

def make(rec, v, init_raw):
    scaled = isinstance(v['dmin'], float) or isinstance(v['dmax'], float) or v['dmax'] - v['dmin'] != v['r1'] - v['r0']
    ofs = v['r0'] if scaled else v['r0'] - v['dmin']
    q = dict(rec); q['lo'], q['hi'], q['ofs'] = v['rmin'] - ofs, v['rmax'] - ofs, ofs
    if v['s'] == 2: q['s'] = 2
    if init_raw is not None and v['rmin'] <= init_raw <= v['rmax']: q['init'] = init_raw - ofs
    else: q['init'] = q['lo']
    if v.get('u') and v['u'] != 'raw': q['u'] = v['u']
    if v.get('e') and v['rmax'] > v['rmin']:
        q['e'] = [[r, v['e'].get(r, '')] for r in range(v['rmin'], v['rmax'] + 1)]
        if all(l == '' for _, l in q['e']): del q['e']
    if v['rmax'] == v['rmin']: q['fixed'] = True
    if scaled: q['x'] = [v['dmin'], v['dmax'], v['r1'] - v['r0']]   # display = x0 + (raw-ofs)·(x1-x0)/x2 (0.5 dB steps, ×2 % …)
    return q

def pretty(rec):
    """Readable name for NIU entries (e.g. PRM_PREAMP_A_MIC_TYPE (NIU) → Mic Type)."""
    t = re.sub(r'\(NIU\)', '', rec.get('d') or '').strip().rstrip(':')
    t = re.sub(r'^PRM_(PREAMP_A_|SPCUSTOM_A_)?', '', t).replace('_', ' ').strip()
    t = {'MIC DIS': 'MIC DISTANCE', 'MIC POS': 'MIC POSITION', 'SP TYPE': 'SPEAKER TYPE', 'SP NUM': 'SPEAKER NUMBER',
         'SIZE': 'CABINET SIZE', 'CABINET': 'CABINET TYPE'}.get(t, t)
    return t.title() if t.isupper() else t

def with_exp(q, rec, full, raw):
    """Locked parameter q gets its midi.xml range as 'exp' (only offered in the editor's experimental mode)."""
    if full is None or full['rmax'] == full['rmin']: return q
    f = make(rec, full, raw)
    q['exp'] = {k: f[k] for k in ('lo', 'hi', 'ofs', 'e', 'u', 'x', 's') if k in f}
    if not q.get('n'):
        where = '%02X:%02X' % (rec['p'], rec['o']) if 'p' in rec else ' '.join('%02X' % x for x in rec['a'])
        q['exp']['n'] = pretty(rec) or 'Unknown ' + where
    return q

def block_of(lin):
    for name, off, size in BLOCKS:
        if off <= lin < off + size: return name

def main(src, outp):
    root = load_xml(os.path.join(src, 'midi.xml'))
    pmem = syx_mem(os.path.join(src, 'default.syx'), 16)
    smem = syx_mem(os.path.join(src, 'system.syx'), 3)
    out = {'source': 'Katana FxFloorBoard MK2 (Colin Willcocks, GPL v3): midi.xml v%s, default.syx, system.syx'
                     % root.get('version'),
           'blocks': [{'name': n, 'off': o, 'size': s} for n, o, s in BLOCKS], 'params': [], 'system': [], 'targets': []}

    out['params'].append({'p': 0, 'o': 0, 'b': 'PatchName', 'n': 'Patch Name', 's': 16})
    for sec in root.find('Structure'):
        page = hx(sec.get('value'))
        for sub in sec:
            for p in sub:
                off = hx(p.get('value')); lin = page * 128 + off
                b = block_of(lin)
                if b is None or b == 'PatchName': continue
                if lin in CHAIN_ARRAY: continue
                v = describe(p)
                if v is None: continue
                raw = pmem.get((0, lin))
                if v['s'] == 2 and raw is not None: raw = raw * 128 + pmem.get((0, lin + 1), 0)
                rec = texts(p); full = None
                if (page, off) in UNUSED or 'NIU' in rec.get('d', ''):
                    full = v; v = dict(s=v['s'], rmin=raw, rmax=raw, r0=raw, r1=raw, dmin=raw, dmax=raw)
                elif (page, off) in RANGE_FIX:
                    a, z = RANGE_FIX[(page, off)]; v = dict(v, rmin=a, rmax=z, r0=a, r1=z, dmin=a, dmax=z)
                elif v['s'] == 2 and 'MinMax' in b and rec.get('d') in MINMAX_2B:
                    v = dict(v, rmin=0, rmax=MINMAX_2B[rec['d']], r0=0, r1=MINMAX_2B[rec['d']], dmin=0, dmax=MINMAX_2B[rec['d']])
                rd = dict(p=page, o=off, b=b, **rec)
                out['params'].append(with_exp(make(rd, v, raw), rd, full, raw))

    for sec in root.find('System'):
        a1 = hx(sec.get('value'))
        for page in sec:
            try: a2 = hx(page.get('value'))
            except (TypeError, ValueError): continue
            for p in page:
                if p.tag != 'PARAM' or 'value' not in p.attrib: continue
                try: a3 = hx(p.get('value'))
                except ValueError: continue
                lin = a2 * 128 + a3
                b = next((n for (r, o), s, n in SYS_BLOCKS if r == a1 and o <= lin < o + s), None)
                if b is None: continue
                kids = [k for k in p if k.tag in ('PARAM', 'DATA')]
                fake = ET.Element('P'); fake.extend(kids)
                v = describe(fake)
                if v is None: continue
                raw = smem.get((a1, lin))
                if v['s'] == 2 and raw is not None: raw = raw * 128 + smem.get((a1, lin + 1), 0)
                full = None
                if (a1, a2, a3) in UNUSED_SYS and raw is not None:
                    full = v; v = dict(s=v['s'], rmin=raw, rmax=raw, r0=raw, r1=raw, dmin=raw, dmax=raw)
                rd = dict(a=[0, a1, a2, a3], b=b, **texts(p))
                q = with_exp(make(rd, v, raw), rd, full, raw)
                q.setdefault('s', 1)
                out['system'].append(q)

    def walk(e):
        for c in e:
            if c.tag == 'PARAM' and c.get('name') and c.get('customdesc'):
                out['targets'].append([hx(c.get('value')), c.get('name'), c.get('customdesc')])
            else: walk(c)
    walk(root.find('Tables'))
    json.dump(out, open(outp, 'w'), separators=(',', ':'), ensure_ascii=False)
    print({k: len(v) for k, v in out.items() if isinstance(v, list)})

if __name__ == '__main__':
    main(*sys.argv[1:3])
