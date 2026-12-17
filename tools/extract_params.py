#!/usr/bin/env python3
"""Generates web/data/katana_mk2.json from two sources:

 1. Roland `address_map.js` (BOSS TONE STUDIO for KATANA MkII 2.1.0)  -> addresses, size, range, offset, initial value  (authoritative)
 2. FxFloorBoard `midi.xml` (Colin Willcocks, GPL)                    -> group/parameter names and labels of the selection lists

Usage: python3 -I tools/extract_params.py <address_map.js> <midi.xml> web/data/katana_mk2.json
The Roland file is only read as text, never executed.
"""
import json, sys, os
import xml.etree.ElementTree as ET
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import roland_map as rm

def bytes_of(size, name=''):
    if size == 'INTEGER2x7': return 2
    if size == 'INTEGER1x7': return 1
    if size.isdigit(): return int(size)
    if 'PADDING' in size: return int(size.split('|')[1].strip(' )'), 16)
    raise ValueError(size)

def idx(a):             # address (wire mask) -> linear index within a block (overflow at 0x80)
    return (a >> 8) * 128 + (a & 0x7F)

def load_xml(path):
    raw = open(path, 'rb').read().decode('utf-16').replace('encoding="utf-16"', 'encoding="utf-8"', 1).lstrip('\ufeff')
    return ET.fromstring(raw.encode('utf-8'))

def hx(s): return int(s, 16)

def xml_labels(root):
    out = {}
    for sec in root.find('Structure'):
        for sub in sec:
            for p in sub:
                if p.tag == 'LSB': continue
                a = p.attrib; rec = {}
                for k, key in (('name', 'g'), ('desc', 'd'), ('customdesc', 'n')):
                    v = (a.get(k) or '').strip()
                    if v and v != 'None': rec[key] = v
                kids = list(p)
                if kids and not (len(kids) == 1 and kids[0].get('value') == 'range'):
                    rec['e'] = {hx(k.get('value')): (k.get('name') or '').strip() for k in kids if k.get('value') != 'range'}
                elif kids:
                    rec['u'] = (kids[0].get('desc') or '').strip()
                out[(hx(sec.get('value')), hx(a['value']))] = rec
    return out

def xml_sys_labels(root):
    """System labels: <System>/<LSB byte1>/<LSB byte2>/<PARAM value=byte3>."""
    out = {}
    for sec in root.find('System'):
        for page in sec:
            for p in page:
                if p.tag != 'PARAM' or 'value' not in p.attrib: continue
                a = p.attrib; rec = {}
                for k, key in (('name', 'g'), ('desc', 'd'), ('customdesc', 'n')):
                    v = (a.get(k) or '').strip()
                    if v and v != 'None': rec[key] = v
                kids = [k for k in p if k.tag == 'PARAM']
                if kids and not (len(kids) == 1 and kids[0].get('value') == 'range'):
                    rec['e'] = {hx(k.get('value')): (k.get('name') or '').strip() for k in kids if k.get('value') != 'range'}
                elif kids:
                    rec['u'] = (kids[0].get('desc') or '').strip()
                try: out[(hx(sec.get('value')), hx(page.get('value')), hx(a['value']))] = rec
                except ValueError: pass
    return out

def main(js, xmlp, outp):
    props, lists = rm.parse(js)
    labels = xml_labels(load_xml(xmlp))
    out = {'source': 'Roland BTS for KATANA MkII 2.1.0 address_map.js + FxFloorBoard MK2 midi.xml v2.02',
           'blocks': [], 'params': [], 'system': [], 'targets': []}
    for base, prop, bname in lists['Patch']:
        ents = props[prop]
        size = max(idx(e['addr']) + bytes_of(e['size']) for e in ents)
        out['blocks'].append({'name': bname, 'off': idx(base) if base < 0x10000 else base, 'size': size})
    out['blocks'].sort(key=lambda b: b['off'])
    for base, prop, bname in lists['Patch']:
        for e in props[prop]:
            if e['size'] == 'pad' or 'PADDING' in e['size']: continue
            lin = idx(base) + idx(e['addr']); page, off = lin >> 7, lin & 0x7F      # linear 7-bit space (overflow into the next page)
            lab = labels.get((page, off), {})
            sz = bytes_of(e['size'])
            p = {'p': page, 'o': off, 'b': bname, 'rn': e['name']}
            if sz == 2: p['s'] = 2
            if sz == 16:
                p['s'] = 16; out['params'].append(p); continue
            p['lo'], p['hi'], p['ofs'], p['init'] = e['min'], e['max'], e['ofs'], e['init']
            for k in ('g', 'd', 'n', 'u'):
                if k in lab: p[k] = lab[k]
            if 'e' in lab and sz == 1 and e['max'] > e['min']:
                labs = lab['e']
                p['e'] = [[v - 0 if False else v, labs.get(v, '')] for v in range(e['min'] + e['ofs'], e['max'] + e['ofs'] + 1)]
                if all(l == '' for _, l in p['e']): del p['e']
            if e['max'] == e['min']: p['fixed'] = True
            out['params'].append(p)
    # System (Info/Midi usw.)
    root = load_xml(xmlp)
    slabels = xml_sys_labels(root)
    for base, prop, bname in lists['System']:
        for e in props[prop]:
            if 'PADDING' in e['size'] or e['size'] == 'pad': continue
            # 4-byte address in 7-bit space: upper two bytes from base, lower ones linear with overflow
            lin = idx(base & 0xFFFF) + idx(e['addr'])
            a = [0, (base >> 16) & 0x7F, lin >> 7, lin & 0x7F]
            q = {'a': a, 'b': bname, 'rn': e['name'], 's': bytes_of(e['size']),
                 'lo': e['min'], 'hi': e['max'], 'ofs': e['ofs'], 'init': e['init']}
            lab = slabels.get(tuple(a[1:]), {})
            for k in ('g', 'd', 'n', 'u'):
                if k in lab: q[k] = lab[k]
            if 'e' in lab and q['s'] == 1 and e['max'] > e['min']:
                q['e'] = [[v, lab['e'].get(v, '')] for v in range(e['min'] + e['ofs'], e['max'] + e['ofs'] + 1)]
                if all(l == '' for _, l in q['e']): del q['e']
            if e['max'] == e['min']: q['fixed'] = True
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
    main(*sys.argv[1:4])
