"""Minimal KATANA MkII SysEx access, device ID 00.

Uses the raw MIDI port (amidi) when it can be opened, otherwise the ALSA sequencer (aseqsend/aseqdump).
Either way can stop answering after a replug while the other still works, so both are supported.
Card and client numbers change when the KATANA is replugged; they are looked up by name on every call.
"""
import re
import subprocess
import tempfile
import time

PATCH_BYTES = None          # filled lazily from the parameter data (sum of block sizes)


def port() -> str:
    """'hw:C,0,0' (raw MIDI, preferred) or 'client:0' (sequencer) of the KATANA, found by name."""
    out = subprocess.run(['amidi', '-l'], capture_output=True, text=True).stdout
    m = re.search(r'(hw:\d+,0,0)\s+KATANA MIDI 1', out)
    if m:
        probe = subprocess.run(['amidi', '-p', m.group(1), '-S', 'F07E7F0601F7', '-d', '-t', '0.5'],
                               capture_output=True, text=True)
        if 'F0 7E' in probe.stdout:
            return m.group(1)
    return seq_port()


def seq_port() -> str:
    """'client:0' of the KATANA, found by name in `aconnect -l`."""
    out = subprocess.run(['aconnect', '-l'], capture_output=True, text=True).stdout
    m = re.search(r"^client (\d+): 'KATANA'", out, re.M)
    if not m:
        raise RuntimeError('KATANA not found among ALSA sequencer clients (USB connected and powered?)')
    return f'{m.group(1)}:0'


def cs(b): return (128 - sum(b) % 128) % 128
def rq1(addr, size):
    d = list(addr) + [(size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127]
    return [0xF0, 0x41, 0, 0, 0, 0, 0x33, 0x11] + d + [cs(d), 0xF7]
def dt1(addr, data):
    d = list(addr) + list(data)
    return [0xF0, 0x41, 0, 0, 0, 0, 0x33, 0x12] + d + [cs(d), 0xF7]
def tmp_addr(lin): return [0x60, 0x00, lin >> 7, lin & 127]
def user_addr(slot, lin): return [0x10, slot, lin >> 7, lin & 127]   # slot 0 = Panel, 1..8 = A1..A4, B1..B4


def send(msg, p=None):
    p = p or port()
    hexs = ''.join('%02X' % x for x in msg)
    if p.startswith('hw:'):
        subprocess.run(['amidi', '-p', p, '-S', hexs], check=True, capture_output=True)
    else:
        subprocess.run(['aseqsend', '-p', p, hexs], check=True)


def request(reqs, wait=1.5):
    """reqs: list of (addr, size). Returns {(addr0, addr1): {linear offset: byte}} for every DT1 reply."""
    p = port()
    if p.startswith('hw:'):
        hexs = ''.join(''.join('%02X' % x for x in rq1(a, n)) for a, n in reqs)
        txt = subprocess.run(['amidi', '-p', p, '-i', '120', '-S', hexs, '-d', '-t', str(wait)],
                             capture_output=True, text=True).stdout
        txt = ' '.join(txt.split())
        return _parse(txt)
    with tempfile.NamedTemporaryFile('w+', suffix='.txt') as log:
        dump = subprocess.Popen(['aseqdump', '-p', p], stdout=log, stderr=subprocess.STDOUT)
        time.sleep(0.3)
        for a, n in reqs:
            send(rq1(a, n), p); time.sleep(0.06)
        time.sleep(wait); dump.terminate(); dump.wait()
        log.seek(0); txt = log.read()
    return _parse(txt)


def _parse(txt):
    """Collect DT1 replies from hex text (one or many messages, any line layout)."""
    mem = {}
    for m in re.finditer(r'F0 41 00 00 00 00 33 12((?: (?!F7)[0-9A-F]{2})+) F7', ' '.join(txt.split())):
        b = [int(x, 16) for x in m.group(1).split()]
        a, data = b[:4], b[4:-1]
        area = mem.setdefault((a[0], a[1]), {})
        for i, v in enumerate(data):
            area[a[2] * 128 + a[3] + i] = v
    return mem


def read_patch(blocks, area=(0x60, 0x00)):
    """Whole patch as {linear offset: byte} from the temp buffer (default) or a user slot (0x10, n)."""
    reqs = [([area[0], area[1], (b['off'] + o) >> 7, (b['off'] + o) & 127], min(128, b['size'] - o))
            for b in blocks for o in range(0, b['size'], 128)]
    mem = {}
    for attempt in range(4):                      # replies get lost now and then: ask again for what is missing
        for i in range(0, len(reqs), 6):
            mem.update(request(reqs[i:i + 6], wait=1.0).get(area, {}))
            time.sleep(0.2)
        reqs = [(a, n) for a, n in reqs if any((a[2] * 128 + a[3] + k) not in mem for k in range(n))]
        if not reqs:
            break
    need = {b['off'] + k for b in blocks for k in range(b['size'])}
    if not need <= set(mem):
        raise RuntimeError(f'incomplete read: {len(need - set(mem))} bytes missing')
    return mem


def write_patch(blocks, mem, area):
    p = port()
    for b in blocks:
        for o in range(0, b['size'], 64):
            lin = b['off'] + o
            send(dt1([area[0], area[1], lin >> 7, lin & 127], [mem[lin + k] for k in range(min(64, b['size'] - o))]), p)
            time.sleep(0.05)
