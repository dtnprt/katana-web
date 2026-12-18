"""Minimal KATANA MkII SysEx access over the ALSA sequencer (aseqsend/aseqdump), device ID 00.

The raw MIDI ports (amidi) are usually held by PipeWire, the sequencer works alongside. The KATANA's
client number changes when it is replugged, so it is looked up by name on every call.
"""
import re
import subprocess
import tempfile
import time

PATCH_BYTES = None          # filled lazily from the parameter data (sum of block sizes)


def port() -> str:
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
    subprocess.run(['aseqsend', '-p', p or port(), ''.join('%02X' % x for x in msg)], check=True)


def request(reqs, wait=1.5):
    """reqs: list of (addr, size). Returns {(addr0, addr1): {linear offset: byte}} for every DT1 reply."""
    p = port()
    with tempfile.NamedTemporaryFile('w+', suffix='.txt') as log:
        dump = subprocess.Popen(['aseqdump', '-p', p], stdout=log, stderr=subprocess.STDOUT)
        time.sleep(0.3)
        for a, n in reqs:
            send(rq1(a, n), p); time.sleep(0.06)
        time.sleep(wait); dump.terminate(); dump.wait()
        log.seek(0); txt = log.read()
    mem = {}
    for m in re.finditer(r'F0 41 00 00 00 00 33 12((?: [0-9A-F]{2})+) F7', txt):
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
    for i in range(0, len(reqs), 12):
        mem.update(request(reqs[i:i + 12], wait=1.2).get(area, {}))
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
