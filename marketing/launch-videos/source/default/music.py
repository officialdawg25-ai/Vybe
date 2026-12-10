"""VYBE launch soundtrack: 20 s at 120 BPM (beat 0.5 s, bar 2 s), A minor: Am F C G.
Every part sits on one grid counted from frame 0. Effects (whoosh, soft clicks, the final hit) are tuned to the key
and mixed under the music. Usage: python3 -I music.py <out.wav> <cue list: comma-separated seconds of scene cuts>"""
import sys, wave
import numpy as np

SR = 48000
BPM = 120
BEAT = 60 / BPM
DUR = 20.0
N = int(SR * DUR)
t_all = np.arange(N) / SR
rng = np.random.default_rng(7)

def env(n, a, d, s, r, sl=None):
    a, d, r = int(a * SR), int(d * SR), int(r * SR)
    sl = sl if sl is not None else n
    e = np.zeros(n)
    k = 0
    for seg in (np.linspace(0, 1, max(a, 1)), np.linspace(1, s, max(d, 1))):
        m = min(len(seg), n - k); e[k:k + m] = seg[:m]; k += m
    hold = max(0, min(sl, n) - k); e[k:k + hold] = s; k += hold
    m = min(r, n - k); e[k:k + m] = np.linspace(s, 0, max(m, 1))[:m] if m > 0 else []
    return e

def add(buf, start, sig, gain=1.0):
    i = int(round(start * SR))
    if i >= len(buf): return
    sig = sig[: len(buf) - i]
    buf[i:i + len(sig)] += sig * gain

def note(m): return 440.0 * 2 ** ((m - 69) / 12)

def lowpass(x, cutoff):
    # one-pole, cutoff may be an array (sweeps)
    y = np.zeros_like(x); a = np.exp(-2 * np.pi * np.broadcast_to(cutoff, x.shape) / SR); prev = 0.0
    for i in range(len(x)):
        prev = (1 - a[i]) * x[i] + a[i] * prev; y[i] = prev
    return y

def kick():
    n = int(0.4 * SR); t = np.arange(n) / SR
    f = 48 + 90 * np.exp(-t * 28)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t * 7.5) + 0.15 * np.sin(ph * 2) * np.exp(-t * 30)

def hat(open_=False):
    n = int((0.18 if open_ else 0.05) * SR); t = np.arange(n) / SR
    x = rng.standard_normal(n); x = x - lowpass(x, 7000)
    return x * np.exp(-t * (18 if open_ else 70))

def clap():
    n = int(0.25 * SR); t = np.arange(n) / SR
    x = rng.standard_normal(n); x = lowpass(x, 3500) - lowpass(x, 900)
    e = np.exp(-t * 22) * (1 + 0.6 * (np.sin(2 * np.pi * 90 * t) > 0) * (t < 0.03))
    return x * e

def saw(f, n):
    t = np.arange(n) / SR
    return 2 * ((t * f) % 1) - 1

def pad_chord(ms, n):
    x = np.zeros(n)
    for m in ms:
        for det in (-0.12, 0.0, 0.12):
            x += saw(note(m) * 2 ** (det / 12), n)
    x /= len(ms) * 3
    return lowpass(x, 1400) * env(n, 0.25, 0.4, 0.75, 0.5, n - int(0.5 * SR))

def pluck(m, n):
    t = np.arange(n) / SR
    f = note(m)
    x = 0.6 * np.sin(2 * np.pi * f * t) + 0.25 * np.sin(4 * np.pi * f * t) + 0.12 * np.sin(6 * np.pi * f * t)
    return x * np.exp(-t * 7)

def bass(m, n):
    t = np.arange(n) / SR
    f = note(m)
    x = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t)
    return x * env(n, 0.005, 0.1, 0.8, 0.05)

def whoosh(length, rising=True):
    n = int(length * SR); t = np.arange(n) / SR
    x = rng.standard_normal(n)
    c = np.linspace(400, 6000, n) if rising else np.linspace(6000, 500, n)
    y = lowpass(x, c) - lowpass(x, c * 0.35)
    shape = np.sin(np.pi * np.clip(t / length, 0, 1)) ** 2
    return y * shape

def sub_hit(m=33):
    n = int(1.6 * SR); t = np.arange(n) / SR
    f = note(m) * (1 + 0.8 * np.exp(-t * 20))
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 2.2)

def tick(m=81):
    n = int(0.06 * SR); t = np.arange(n) / SR
    return np.sin(2 * np.pi * note(m) * t) * np.exp(-t * 90)

drums = np.zeros(N); music = np.zeros(N); low = np.zeros(N); fx = np.zeros(N)
CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]   # Am F C G
ROOTS = [33, 29, 36, 31]
MEL = [76, 72, 69, 72, 74, 72, 69, 67]                             # eighth-note pluck figure per bar (on the grid)

bars = int(DUR / (4 * BEAT))
for b in range(bars):
    t0 = b * 4 * BEAT
    ci = b % 4
    intro = b == 0            # 0-2 s: filtered pad + ticks only (the hook)
    outro = b >= bars - 1     # last bar: the final hit rings out
    music_n = int(4 * BEAT * SR)
    add(music, t0, pad_chord(CHORDS[ci], music_n), 0.32 if not intro else 0.22)
    if intro:
        for k in range(4): add(fx, t0 + k * BEAT, tick(81 if k % 2 == 0 else 76), 0.10)
        continue
    if outro:
        add(low, t0, sub_hit(33), 0.75); add(drums, t0, kick(), 0.9)
        add(music, t0, pluck(69, int(1.8 * SR)), 0.30); add(music, t0, pluck(76, int(1.8 * SR)), 0.20)
        continue
    for k in range(4):
        add(drums, t0 + k * BEAT, kick(), 0.85)
        add(drums, t0 + k * BEAT + BEAT / 2, hat(open_=(k == 3)), 0.16)
        if k in (1, 3): add(drums, t0 + k * BEAT, clap(), 0.32)
    for k in range(8):
        add(drums, t0 + k * BEAT / 2 + BEAT / 4, hat(), 0.05)
        add(low, t0 + k * BEAT / 2, bass(ROOTS[ci] + (12 if k % 4 == 3 else 0), int(BEAT / 2 * SR * 0.9)), 0.42)
        if b >= 3: add(music, t0 + k * BEAT / 2, pluck(MEL[k] - (0 if ci in (0, 2) else 2), int(0.45 * SR)), 0.17)

# Sidechain-style ducking of pad and bass on every kick (pumping, keeps the low end clean).
duck = np.ones(N)
for b in range(1, bars - 1):
    for k in range(4):
        i = int((b * 4 + k) * BEAT * SR); n = int(0.22 * SR)
        duck[i:i + n] = np.minimum(duck[i:i + n], 0.45 + 0.55 * np.linspace(0, 1, n) ** 1.5)
music *= duck; low *= duck

# Transitions: a short whoosh ending exactly on each cut, a key-tuned tick on the cut.
cuts = [float(x) for x in sys.argv[2].split(',')] if len(sys.argv) > 2 else []
for c in cuts:
    L = 0.5
    add(fx, max(0, c - L), whoosh(L), 0.10)
    add(fx, c, tick(81), 0.07)
add(fx, 1.0, whoosh(1.0), 0.14)                      # build into the drop at 2.0 s

mix = drums * 0.9 + music + low + fx
# gentle master: soft clip then normalise to -1 dBFS peak (ffmpeg loudnorm follows)
mix = np.tanh(mix * 1.1) / np.tanh(1.1)
mix /= np.max(np.abs(mix)) / 0.89
fade = int(0.08 * SR); mix[-fade:] *= np.linspace(1, 0, fade)
stereo = np.stack([mix, mix], axis=1)
with wave.open(sys.argv[1], 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
    w.writeframes((stereo * 32767).astype(np.int16).tobytes())
print('wrote', sys.argv[1], DUR, 's')
