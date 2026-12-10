"""VYBE soundtracks for three tones, 20 s each. Usage: python3 -I music2.py <polished|cinematic|chaotic> <out.wav>
Every part is placed on the tone's beat grid counted from frame 0, and the scene cuts land on beats:
  polished  96 BPM (beat 0.625 s, bar 2.5 s)   cuts 2.5 7.5 12.5 17.5          D major: Dmaj7 Bm7 Gmaj7 A6
  cinematic 120 BPM half-time (bar 2 s)        cuts 3 7 11, impact 15            A minor: drone, taiko, strings
  chaotic   150 BPM (beat 0.4 s, bar 1.6 s)    cut every 1.6 s from 2.4          A minor: Am F C G, four-on-floor
Effects (swells, impacts, crashes, stabs) are pitched to the key and sent through the same reverb as the music."""
import sys, wave
import numpy as np

SR = 48000; DUR = 20.0; N = int(SR * DUR)
rng = np.random.default_rng(11)
TONE, OUT = sys.argv[1], sys.argv[2]

def note(m): return 440.0 * 2 ** ((m - 69) / 12)
def T(n): return np.arange(n) / SR
def add(buf, start, sig, gain=1.0):
    i = int(round(start * SR))
    if i >= len(buf) or i + len(sig) <= 0: return
    if i < 0: sig = sig[-i:]; i = 0
    sig = sig[: len(buf) - i]; buf[i:i + len(sig)] += sig * gain
def lowpass(x, cutoff):
    a = np.exp(-2 * np.pi * np.broadcast_to(np.asarray(cutoff, float), x.shape) / SR)
    y = np.empty_like(x); prev = 0.0
    for i in range(len(x)):
        prev = (1 - a[i]) * x[i] + a[i] * prev; y[i] = prev
    return y
def highpass(x, cutoff): return x - lowpass(x, cutoff)
def adsr(n, a, d, s, r):
    e = np.full(n, s, float); A, D, R = int(a * SR), int(d * SR), int(r * SR)
    A = min(A, n); e[:A] = np.linspace(0, 1, A, endpoint=False) if A else e[:A]
    D2 = min(D, n - A); e[A:A + D2] = np.linspace(1, s, D2) if D2 else e[A:A + D2]
    if R and R < n: e[-R:] *= np.linspace(1, 0, R)
    return e
def saw(f, n, ph=0.0): return 2 * ((T(n) * f + ph) % 1) - 1
def sine(f, n): return np.sin(2 * np.pi * f * T(n))
def noise(n): return rng.standard_normal(n)
def reverb(x, secs=2.2, mix=0.25, damp=5000):
    n = int(secs * SR); ir = noise(n) * np.exp(-T(n) * (6.9 / secs)); ir = lowpass(ir, damp); ir /= np.sqrt(np.sum(ir ** 2))
    L = len(x) + n; F = 1 << (L - 1).bit_length()
    wet = np.fft.irfft(np.fft.rfft(x, F) * np.fft.rfft(ir, F), F)[: len(x)]
    return x * (1 - mix) + wet * mix * 0.6

# --- instruments
def kick(n_s=0.45, f0=50, sweep=95, dec=7.0):
    n = int(n_s * SR); t = T(n); ph = 2 * np.pi * np.cumsum(f0 + sweep * np.exp(-t * 28)) / SR
    return np.sin(ph) * np.exp(-t * dec) + 0.12 * np.sin(2 * ph) * np.exp(-t * 30)
def hat(open_=False):
    n = int((0.2 if open_ else 0.045) * SR); return highpass(noise(n), 7000) * np.exp(-T(n) * (16 if open_ else 75))
def clap():
    n = int(0.22 * SR); t = T(n); x = highpass(lowpass(noise(n), 3800), 900)
    return x * (np.exp(-t * 20) + 0.5 * np.exp(-((t - 0.012) * 300) ** 2))
def snare(dec=18):
    n = int(0.25 * SR); t = T(n); return 0.7 * highpass(noise(n), 1500) * np.exp(-t * dec) + 0.5 * sine(185, n) * np.exp(-t * 30)
def crash(dur=1.4):
    n = int(dur * SR); return highpass(noise(n), 5000) * np.exp(-T(n) * 3.2)
def pad(ms, n, cut=1200, det=0.1, a=0.4):
    x = sum(saw(note(m) * 2 ** (d / 12), n, ph=(m * .13 + d) % 1) for m in ms for d in (-det, 0, det)) / (3 * len(ms))
    return lowpass(x, cut) * adsr(n, a, 0.6, 0.8, min(0.8, n / SR * .4))
def ep(m, n):          # soft electric piano
    t = T(n); f = note(m)
    return (np.sin(2 * np.pi * f * t) + 0.25 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t * 6) + 0.08 * np.sin(2 * np.pi * 7 * f * t) * np.exp(-t * 18)) * np.exp(-t * 2.2) * adsr(n, .004, .1, 1, .05)
def bell(m, n):
    t = T(n); f = note(m)
    return (np.sin(2 * np.pi * f * t) + .4 * np.sin(2 * np.pi * 2.76 * f * t) * np.exp(-t * 3) + .2 * np.sin(2 * np.pi * 5.4 * f * t) * np.exp(-t * 6)) * np.exp(-t * 1.6) * adsr(n, .002, .05, 1, .05)
def pluck(m, n, bright=1.0, dec=7):
    t = T(n); f = note(m)
    return (0.6 * np.sin(2 * np.pi * f * t) + 0.25 * bright * np.sin(4 * np.pi * f * t) + 0.12 * bright * np.sin(6 * np.pi * f * t)) * np.exp(-t * dec)
def bass(m, n, kind='sine', cut=900):
    f = note(m)
    x = sine(f, n) + 0.3 * sine(2 * f, n) if kind == 'sine' else lowpass(saw(f, n) + 0.5 * saw(f * 1.005, n), cut)
    return x * adsr(n, .004, .08, .85, .03)
def swell(L, lo=300, hi=5000):         # filtered noise rising into a cut
    n = int(L * SR); x = noise(n); c = np.linspace(lo, hi, n)
    return (lowpass(x, c) - lowpass(x, c * .3)) * np.linspace(0, 1, n) ** 2
def sub_hit(m=33, dur=1.8, dec=2.0):
    n = int(dur * SR); t = T(n); f = note(m) * (1 + .9 * np.exp(-t * 18))
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * dec)
def tom(f0=95, dec=9):
    n = int(0.6 * SR); t = T(n); ph = 2 * np.pi * np.cumsum(f0 * (0.6 + 0.4 * np.exp(-t * 14))) / SR
    return np.sin(ph) * np.exp(-t * dec) + 0.25 * lowpass(noise(n), 900) * np.exp(-t * 25)
def impact(m=33, big=1.0):
    n = int(2.6 * SR); t = T(n)
    x = sub_hit(m, 2.6, 1.6) * 0.9 + 0.5 * lowpass(noise(n), 1600) * np.exp(-t * 3.5)
    x[:int(0.6 * SR)] += 0.6 * tom(70, 5)
    return x * big
def braam(ms, L, rise=True):
    n = int(L * SR); x = sum(saw(note(m) * 2 ** (d / 12), n) for m in ms for d in (-.15, 0, .15)) / (3 * len(ms))
    c = np.geomspace(180, 2600, n) if rise else np.full(n, 1400.0)
    return lowpass(x, c) * (np.linspace(0, 1, n) ** 1.5 if rise else adsr(n, .02, .3, .7, .5))

def master(mix, drive=1.1):
    mix = np.tanh(mix * drive) / np.tanh(drive); mix /= np.max(np.abs(mix)) / 0.89
    f = int(0.06 * SR); mix[-f:] *= np.linspace(1, 0, f); return mix

def polished():
    BEAT = 60 / 96; BAR = 4 * BEAT
    CH = [[50, 54, 57, 61], [47, 50, 54, 57], [43, 47, 50, 54], [45, 49, 52, 54]]; RT = [38, 35, 31, 33]
    mus = np.zeros(N); drm = np.zeros(N); low = np.zeros(N); fx = np.zeros(N)
    for b in range(8):
        t0 = b * BAR; ci = b % 4; nb = int(BAR * SR)
        if b == 7:
            add(mus, t0, pad([50, 54, 57, 61, 64], int(2.5 * SR), 1000, a=.05), .26); add(low, t0, sub_hit(38, 2.5, 1.4), .45)
            add(mus, t0, bell(86, int(2.4 * SR)), .10); add(mus, t0 + BEAT, bell(81, int(1.8 * SR)), .06); continue
        add(mus, t0, pad(CH[ci], nb + int(.3 * SR), 900), .24)
        if b == 0:
            for k, m in enumerate([81, 78, 74, 78]): add(mus, t0 + k * BEAT, bell(m, int(1.2 * SR)), .16)
            add(mus, t0, pad(CH[ci], nb, 1800, a=.15), .30); add(low, t0, bass(RT[ci], nb), .22)
            continue
        for off in (0, 1.5 * BEAT):
            for m in CH[ci]: add(mus, t0 + off, ep(m + 12, int(1.0 * SR)), .045)
        for k in range(4):
            if k in (0, 2): add(drm, t0 + k * BEAT, lowpass(kick(.5, 46, 70, 8), 1800), .55); add(low, t0 + k * BEAT, bass(RT[ci], int(BEAT * 1.6 * SR)), .32)
            if k in (1, 3): add(drm, t0 + k * BEAT, highpass(noise(int(.03 * SR)), 2500) * np.exp(-T(int(.03 * SR)) * 120), .06)
        for k in range(8): add(drm, t0 + k * BEAT / 2, hat(), .022)
        if b >= 3:
            for k, m in enumerate([74, 76, 78, 81]): add(mus, t0 + 2 * BEAT + k * BEAT / 2, bell(m, int(.9 * SR)), .035)
    for c in (2.5, 7.5, 12.5, 17.5): add(fx, c - 1.2, swell(1.2, 200, 3000), .035); add(fx, c, bell(86, int(1.6 * SR)), .06)
    return master(reverb(mus + fx, 2.8, .32) + drm + low, 1.0)

def cinematic():
    mus = np.zeros(N); drm = np.zeros(N); low = np.zeros(N); fx = np.zeros(N)
    drone = sum(saw(note(m), N, ph=m * .07) for m in (33, 45, 52)) / 3
    drone = lowpass(drone, np.interp(T(N), [0, 15, 20], [220, 700, 300])) * np.interp(T(N), [0, 1, 14.5, 15, 19, 20], [0, .8, 1, .6, .7, 0])
    mus += drone * .22
    for s in (0, 1, 2): add(low, s, sub_hit(28, .5, 9), .5); add(low, s + .3, sub_hit(28, .5, 9), .35)   # heartbeat
    add(mus, 1.5, braam([33, 45, 52], 1.5), .32); add(fx, 1.8, swell(1.2, 300, 6000), .06)
    for c in (3, 7, 11): add(low, c, impact(33), .55); add(fx, c - .5, swell(.5, 600, 7000), .05)
    pat = [0, .75, 1.0, 1.5, 1.75]
    for bar in range(6):
        t0 = 3 + bar * 2
        for k, o in enumerate(pat + ([.25, 1.25] if bar >= 2 else [])):
            add(drm, t0 + o, tom(95 if k % 2 else 75, 8), .28 + .03 * bar)
    STR = [[57, 60, 64, 60], [53, 57, 60, 57], [55, 59, 62, 59], [52, 56, 59, 56]]
    for bar in range(4):
        t0 = 7 + bar * 2; ch = STR[bar]
        for k in range(16): add(mus, t0 + k * .125, lowpass(saw(note(ch[k % 4]), int(.16 * SR)) * np.exp(-T(int(.16 * SR)) * 14), 3000), .07)
        add(mus, t0, pad([m - 12 for m in ch[:3]], int(2.1 * SR), 1500, a=.3), .14)
    add(mus, 13.0, braam([33, 45, 52, 57], 2.0), .36); add(fx, 13.2, swell(1.8, 200, 8000), .08)
    add(low, 15, impact(33, 1.3), .7); add(fx, 15, crash(2.5), .08)
    add(mus, 15, pad([45, 52, 57, 59, 64], int(5 * SR), 1400, .12, a=.6), .25); add(mus, 17.2, bell(88, int(2.8 * SR)), .07); add(mus, 15, bell(81, int(3 * SR)), .06)
    return master(reverb(mus + fx + drm * .6, 3.5, .35) + drm * .5 + low, 1.2)

def chaotic():
    BEAT = 0.4; BAR = 1.6
    CH = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]; RT = [33, 29, 36, 31]
    mus = np.zeros(N); drm = np.zeros(N); low = np.zeros(N); fx = np.zeros(N)
    END = 17.6
    nbeats = int(END / BEAT)
    for k in range(nbeats):
        t = k * BEAT; bi = int(t / BAR) % 4
        add(drm, t, kick(.35, 52, 120, 9), .95)
        if k % 2 == 1: add(drm, t, clap(), .38); add(drm, t, snare(), .22)
        add(drm, t + BEAT / 2, hat(True), .10)
        for s in range(4): add(drm, t + s * BEAT / 4, hat(), .045)
        for h in (0, 1): add(low, t + h * BEAT / 2 + (BEAT / 4 if h == 0 else BEAT / 4), np.tanh(2.5 * bass(RT[bi] + (12 if h else 0), int(BEAT / 2 * .85 * SR), 'saw', 1100)), .32)
        if t >= 4.0:
            ch = CH[bi]
            for s in range(4): add(mus, t + s * BEAT / 4, pluck(ch[(k * 4 + s) % 3] + 12, int(.15 * SR), 1.2, 14), .07)
    for (a, b) in ((1.6, 2.4), (14.4, 15.2)):                # snare rolls into the drops
        n = 16
        for i in range(n): tt = a + (b - a) * (i / n) ** 0.85; add(drm, tt, snare(28), .12 + .25 * i / n)
        add(fx, a - .8, swell(b - a + .8, 400, 9000), .09)
    cuts = [2.4, 4.0, 5.6, 7.2, 8.8, 10.4, 12.0, 13.6, 15.2, 17.6]
    for c in cuts:
        ch = CH[int(c / BAR) % 4]
        add(mus, c, sum(lowpass(saw(note(m + 12), int(.35 * SR)), 4500) for m in ch) / 3 * np.exp(-T(int(.35 * SR)) * 7), .28)
        add(fx, c, crash(1.2), .10)
    add(low, 2.4, sub_hit(33, 1.2, 3), .55); add(low, 15.2, sub_hit(33, 1.2, 3), .5)
    add(low, END, sub_hit(33, 2.4, 1.6), .8); add(drm, END, kick(.5, 48, 140, 5), 1.0); add(fx, END, crash(2.4), .14)
    add(mus, END, pad([57, 60, 64, 69], int(2.4 * SR), 2500, a=.01), .3)
    return master(reverb(mus + fx, 1.6, .22) + drm + low, 1.7)

mix = {'polished': polished, 'cinematic': cinematic, 'chaotic': chaotic}[TONE]()
st = np.stack([mix, mix], axis=1)
with wave.open(OUT, 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((st * 32767).astype(np.int16).tobytes())
print('wrote', TONE, OUT)
