#!/usr/bin/env python3
"""Compares two parameter databases field by field (e.g. BTS-derived vs. FxFloorBoard-derived).
Usage: python3 -I tools/compare_params.py <a.json> <b.json>"""
import json, sys, collections
R = json.load(open(sys.argv[1])); G = json.load(open(sys.argv[2]))
def cmp(kind, rl, gl, key):
    r = {key(p): p for p in rl}; g = {key(p): p for p in gl}
    print(f'== {kind}: roland {len(r)}, gpl {len(g)}, both {len(r.keys() & g.keys())}')
    only_r = sorted(r.keys() - g.keys()); only_g = sorted(g.keys() - r.keys())
    print('  only roland:', len(only_r), [(k, r[k].get('b'), r[k].get('rn')) for k in only_r][:40])
    print('  only gpl:', len(only_g), [(k, g[k].get('b'), g[k].get('n')) for k in only_g][:20])
    diff = collections.defaultdict(list)
    for k in sorted(r.keys() & g.keys()):
        a, b = r[k], g[k]
        if a.get('b') != b.get('b'): diff['block'].append((k, a.get('b'), b.get('b')))
        if a.get('s', 1) != b.get('s', 1): diff['size'].append((k, a.get('rn'), a.get('s'), b.get('s')))
        if a.get('s') == 16: continue
        ra = (a['lo'] + a['ofs'], a['hi'] + a['ofs']); rb = (b['lo'] + b['ofs'], b['hi'] + b['ofs'])
        if ra != rb: diff['raw range'].append((k, a.get('rn'), ra, rb, b.get('n')))
        elif a['ofs'] != b['ofs'] and 'x' not in b: diff['display ofs'].append((k, a.get('rn'), a['ofs'], b['ofs'], b.get('u')))
        elif 'x' in b and a['ofs'] != b['ofs']: diff['scaled'].append((k, a.get('rn'), (a['lo'], a['hi']), b['x'], b.get('u')))
        if a['init'] + a['ofs'] != b['init'] + b['ofs']: diff['init'].append((k, a.get('rn'), a['init'] + a['ofs'], b['init'] + b['ofs']))
        if bool(a.get('fixed')) != bool(b.get('fixed')): diff['fixed'].append((k, a.get('rn'), a.get('fixed'), b.get('fixed')))
        ea = {v: l for v, l in a.get('e', []) if l}; eb = {v: l for v, l in b.get('e', []) if l}
        if ea != eb: diff['enum labels'].append((k, a.get('rn'), len(ea), len(eb)))
    for t, l in diff.items():
        print(f'  {t}: {len(l)}')
        for x in l[:12]: print('     ', x)
cmp('patch', R['params'], G['params'], lambda p: (p['p'], p['o']))
cmp('system', R['system'], G['system'], lambda p: tuple(p['a']))
print('blocks equal:', R['blocks'] == G['blocks'], '| targets equal:', R['targets'] == G['targets'])
