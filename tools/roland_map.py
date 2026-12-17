#!/usr/bin/env python3
"""Reads Roland's address_map.js (from BOSS TONE STUDIO for KATANA MkII, as text only – nothing is executed).

Returns Python structures: patch[(page, off)] = param dict, system blocks etc.
"""
import re, sys

LINE = re.compile(r"\{\s*addr:\s*(0x[0-9A-Fa-f]+)\s*,\s*size:\s*(.+?)\s*,\s*ofs:\s*(-?\d+)\s*,\s*init:\s*('[^']*'|-?\d+)\s*,\s*min:\s*(-?\d+)\s*,\s*max:\s*(-?\d+)\s*,\s*name:\s*'([^']*)'")
VAR = re.compile(r"var\s+(\w+)\s*=\s*\[")
CHILD = re.compile(r"\{\s*addr:\s*(0x[0-9A-Fa-f]+),\s*size:\s*0,\s*child:\s*(\w+),\s*name:\s*'([^']+)'")

def parse(path):
    props, lists, cur = {}, {}, None
    for ln in open(path, encoding='utf-8', errors='replace'):
        m = VAR.search(ln)
        if m: cur = m.group(1); props.setdefault(cur, []); lists.setdefault(cur, []); continue
        m = LINE.search(ln)
        if m and cur:
            a, size, ofs, init, mn, mx, name = m.groups()
            size = size.strip()
            kind = size
            props[cur].append(dict(addr=int(a, 16), size=kind, ofs=int(ofs), init=init.strip("'") if init.startswith("'") else int(init), min=int(mn), max=int(mx), name=name))
            continue
        m = CHILD.search(ln)
        if m and cur: lists[cur].append((int(m.group(1), 16), m.group(2), m.group(3)))
    return props, lists

def patch_params(props, lists):
    out = {}   # (page, off) -> dict(+block)
    for base, prop, bname in lists['Patch']:
        for p in props[prop]:
            if 'PADDING' in p['size']: continue
            idx = lambda x: (x >> 8) * 128 + (x & 0x7F)
            lin = idx(base) + idx(p['addr'])
            out[(lin >> 7, lin & 0x7F)] = dict(p, block=bname)
    return out

if __name__ == '__main__':
    props, lists = parse(sys.argv[1])
    pp = patch_params(props, lists)
    print(len(pp), 'patch parameters;', sum(1 for v in pp.values() if v['size'] == 'INTEGER2x7'), 'of them 2x7')
