// CINEMATIC: 120 BPM grid, half-time feel. Cuts at 3, 7, 11 (light-sweep wipes) and 15 (impact flash).
const CUTS = [0, 3, 7, 11, 15, 20], WIPES = [3, 7, 11];
mk('div', 'abs', stage, 'inset:0;background:#050408');
const haze = mk('div', 'abs', stage, 'inset:-200px');
// deterministic dust
const dust = [...Array(46)].map((_, i) => { const r = (n) => { const x = Math.sin(i * 127.1 + n * 311.7) * 43758.5453; return x - Math.floor(x); };
  return { x: r(1) * W, y: r(2) * H, s: 1 + r(3) * 2.5, v: 8 + r(4) * 22, a: .15 + r(5) * .35, e: mk('div', 'abs', stage, `width:4px;height:4px;border-radius:50%;background:#cfc4ff`) }; });

const TT = `font-weight:800;text-transform:uppercase;letter-spacing:.06em;line-height:1.02`;
const SUB = `font-size:${V ? 28 : 24}px;font-weight:600;letter-spacing:.42em;text-transform:uppercase;color:rgba(255,255,255,.62)`;
const ALL_LINES = [];
let fitted = false;
function fitAll() {   // shrink each title until every line fits its box (runs once, after fonts load)
  ALL_LINES.forEach(({ box, ls }) => { const on = []; let n = box; while (n && n !== stage) { if (n.style.display === 'none' || n.classList.contains('layer')) { on.push([n, n.style.display]); n.style.display = 'block'; } n = n.parentNode; }
    ls.forEach(e => e.style.display = 'inline-block');
    let fs = parseFloat(getComputedStyle(box).fontSize);
    while (ls.some(e => e.offsetWidth > box.clientWidth * 0.95) && fs > 30) { fs -= 2; box.style.fontSize = fs + 'px'; }
    ls.forEach(e => e.style.display = 'block'); on.forEach(([n, d]) => n.style.display = d); });
  fitted = true;
}
function lines(parent, arr, css, align) {
  const box = mk('div', 'abs', parent, css);
  const ls = arr.map(l => { const wrap = mk('div', null, box, `overflow:hidden;white-space:nowrap;text-align:${align};padding:0 .02em`); return mk('div', null, wrap, 'display:block', l); });
  const L = { box, ls }; ALL_LINES.push(L); return L;
}
const reveal = (L, t, a, step = .22, d = .7) => L.ls.forEach((e, i) => { const k = eo(p(t, a + i * step, a + i * step + d)); e.style.transform = `translateY(${(1 - k) * 105}%)`; });
const fadeIn = (e, t, a, d = .6) => { const k = eo(p(t, a, a + d)); e.style.opacity = k; e.style.letterSpacing = (0.42 + (1 - k) * 0.2) + 'em'; };
const layer = () => mk('div', 'layer');

// scene 0: hook
const L0 = layer();
const hook = lines(L0, V ? ["WHERE'S", 'EVERYONE', 'GOING', 'TONIGHT?'] : ["WHERE'S EVERYONE", 'GOING TONIGHT?'],
  `left:0;right:0;top:${V ? 620 : 330}px;font-size:${V ? 128 : 124}px;${TT}`, 'center');
const rule = mk('div', 'abs', L0, `left:50%;top:${V ? 1200 : 680}px;height:2px;background:linear-gradient(90deg,transparent,#b9a8ff,transparent)`);

// scenes 1 & 2: big title + one 3D phone
function phoneScene(arr, sub, screens, taps, side) {
  const L = layer();
  const css = V ? `left:60px;right:60px;top:250px;font-size:96px;${TT}` : side === 'left'
    ? `left:130px;width:1040px;top:390px;font-size:104px;${TT}` : `left:860px;width:960px;top:390px;font-size:104px;${TT}`;
  const T = lines(L, arr, css, V ? 'center' : 'left');
  const s = mk('div', null, T.box, `${SUB};margin-top:34px;text-align:${V ? 'center' : 'left'};font-size:${V ? 26 : 24}px`, sub);
  const ph = Phone(L, screens, taps);
  ph.el.style.left = (V ? 324 : side === 'left' ? 1250 : 250) + 'px'; ph.el.style.top = (V ? 800 : 91) + 'px';
  return { L, T, s, ph, side };
}
const S1 = phoneScene(['DISCOVER', 'WHAT MOVES YOU'], 'Concerts · events · artists' + (V ? '<br>' : ' · ') + 'communities',
  [at(3, 'discover'), at(5.0, 'category')], [tapAt(4.5, 'explore')], 'left');
const S2 = phoneScene(['MAKE IT', 'HAPPEN'], 'Tickets · PayFast · Ozow', [at(7, 'tiers'), at(9.0, 'checkout')], [tapAt(8.5, 'vip'), tapAt(10.35, 'pay')], 'right');

// scene 3: three phones
const L3 = layer();
const T3 = lines(L3, V ? ['FIND YOUR', 'PEOPLE'] : ['FIND YOUR PEOPLE'], `left:0;right:0;top:${V ? 250 : 120}px;font-size:${V ? 104 : 92}px;${TT}`, 'center');
const s3 = mk('div', null, T3.box, `${SUB};margin-top:24px;text-align:center`, 'Share the moment');
const trio = [at(11, 'stickers'), at(11, 'memory'), at(11, 'chat')].map(s => Phone(L3, [s]));

// scene 4: logo
const L4 = layer();
const wm = img('vybe-wordmark-white.svg', L4, `position:absolute;left:50%;top:${V ? 700 : 330}px;height:${V ? 160 : 190}px`);
const tag = mk('div', 'abs', L4, `left:0;right:0;top:${V ? 930 : 600}px;text-align:center;${SUB};font-size:${V ? 30 : 34}px;color:#fff;letter-spacing:.3em`, V ? 'Life is better<br>together.' : 'Life is better together.');
const cta = mk('div', 'abs', L4, `left:0;right:0;top:${V ? 1130 : 730}px;text-align:center`,
  `<span style="display:inline-block;padding:20px 52px;border:2px solid rgba(255,255,255,.8);font-size:28px;font-weight:700;letter-spacing:.3em;text-transform:uppercase">Get the app</span><div style="margin-top:22px;${SUB};font-size:20px">Android · Web</div>`);
const flare = mk('div', 'abs', L4, `width:900px;height:900px;margin:-450px 0 0 -450px;border-radius:50%;background:radial-gradient(circle,rgba(255,255,255,.55),rgba(185,168,255,.25) 25%,transparent 60%);mix-blend-mode:screen`);
const streak = mk('div', 'abs', L4, `left:0;right:0;height:3px;background:linear-gradient(90deg,transparent,#fff 50%,transparent);box-shadow:0 0 30px 6px rgba(185,168,255,.7)`);

const bars = V ? null : [mk('div', 'abs', stage, 'left:0;right:0;top:0;height:64px;background:#000;z-index:90'), mk('div', 'abs', stage, 'left:0;right:0;bottom:0;height:64px;background:#000;z-index:90')];
const lightbar = mk('div', 'abs', stage, `top:0;bottom:0;width:4px;margin-left:-2px;background:#fff;box-shadow:0 0 40px 14px rgba(185,168,255,.85),0 0 160px 60px rgba(106,76,255,.45);z-index:80;display:none`);
const flash = mk('div', 'abs', stage, 'inset:0;background:#fff;z-index:85;opacity:0');
const LAYERS = [L0, S1.L, S2.L, L3, L4];

function clipFor(i, t) {
  const a = CUTS[i], b = CUTS[i + 1], wa = WIPES.includes(a), wb = WIPES.includes(b);
  if (t < (wa ? a - .25 : a) || t >= (wb ? b + .25 : b)) return null;
  let l = 0, r = 0;
  if (wa && t < a + .25) r = W - W * eio(p(t, a - .25, a + .25));
  if (wb && t >= b - .25) l = W * eio(p(t, b - .25, b + .25));
  return `inset(0 ${r}px 0 ${l}px)`;
}
function phone3d(S, t, a, b) {
  const k = eo(p(t, a, a + 1.0)), dir = S.side === 'left' ? -1 : 1;
  const ry = dir * lerp(V ? 22 : 28, V ? 8 : 12, eio(p(t, a, b)));
  S.ph.el.style.transform = `perspective(1800px) translateZ(${(1 - k) * -700}px) translateY(${(1 - k) * 60}px) rotateY(${ry}deg) rotateX(4deg) scale(${lerp(.96, 1.02, p(t, a, b))})`;
  S.ph.el.style.opacity = clamp(p(t, a - .1, a + .3));
  S.ph.el.style.boxShadow = `0 0 0 2px rgba(255,255,255,.14),${-ry * 2}px 60px 140px rgba(0,0,0,.7),0 0 200px rgba(106,76,255,.3)`;
}

window.render = function (t) {
  if (!fitted) fitAll();
  haze.style.background = `radial-gradient(${V ? '1400px 1000px' : '1800px 700px'} at 50% ${V ? 92 : 105}%,rgba(106,76,255,${.28 + .06 * Math.sin(t * .8)}),transparent 70%),radial-gradient(900px 600px at ${30 + 10 * Math.sin(t * .15)}% 20%,rgba(147,102,169,.12),transparent 70%)`;
  dust.forEach(d => { const y = ((d.y - t * d.v) % H + H) % H; d.e.style.transform = `translate(${d.x + Math.sin(t * .5 + d.y) * 12}px,${y}px) scale(${d.s / 4})`; d.e.style.opacity = d.a * (0.6 + 0.4 * Math.sin(t * 1.3 + d.x)); });
  LAYERS.forEach((L, i) => { const c = clipFor(i, t); show(L, c !== null); if (c) L.style.clipPath = c; });
  // light bar on wipes
  const w = WIPES.find(c => t >= c - .25 && t < c + .25);
  show(lightbar, w !== undefined); if (w !== undefined) lightbar.style.left = W * eio(p(t, w - .25, w + .25)) + 'px';
  flash.style.opacity = t >= 15 ? .85 * Math.exp(-(t - 15) * 5) : 0;

  // 0 hook
  if (t < 3.25) { reveal(hook, t, .15); hook.box.style.transform = `scale(${1 + .06 * eio(p(t, 0, 3.2))})`; const k = eo(p(t, .9, 1.7)); rule.style.width = 700 * k + 'px'; rule.style.marginLeft = -350 * k + 'px'; }
  // 1 & 2
  [[S1, 3, 7], [S2, 7, 11]].forEach(([S, a, b]) => { if (t < a - .3 || t > b + .3) return;
    reveal(S.T, t, a + .1); fadeIn(S.s, t, a + .7); phone3d(S, t, a, b); S.ph.update(t, 'slide', .45, b); });
  // 3
  if (t >= 10.7 && t < 15) {
    reveal(T3, t, 11.1); fadeIn(s3, t, 11.7);
    trio.forEach((q, i) => { const k = i - 1, e = eo(p(t, 11 + i * .15, 12.1 + i * .15)), truck = lerp(-50, 50, p(t, 11, 15));
      const cx = (V ? 540 + k * 330 : 960 + k * 440) + truck * (1 + Math.abs(k) * .5);
      q.el.style.left = (cx - 216) + 'px'; q.el.style.top = (V ? 820 : 230) + 'px'; q.el.style.zIndex = k ? 1 : 2;
      q.el.style.transform = `perspective(1800px) translateZ(${(1 - e) * -800 + (k ? -120 : 0)}px) rotateY(${-k * 18}deg) scale(${V ? .66 : .7})`;
      q.el.style.opacity = clamp(p(t, 11 + i * .15, 11.4 + i * .15)); q.update(t); });
  }
  // 4 logo
  if (t >= 15) {
    const k = eo(p(t, 15, 17.2));
    wm.style.transform = `translateX(-50%) scale(${1.14 - .14 * k})`; wm.style.filter = `blur(${16 * (1 - eo(p(t, 15, 15.7)))}px) drop-shadow(0 0 ${30 + 40 * Math.exp(-(t - 15) * 2)}px rgba(185,168,255,.55))`;
    wm.style.opacity = eo(p(t, 15, 15.4));
    const fx = lerp(-200, W + 200, eio(p(t, 15, 16.6))); flare.style.left = fx + 'px'; flare.style.top = (V ? 780 : 425) + 'px'; flare.style.opacity = 1 - p(t, 16.2, 16.6);
    streak.style.top = (V ? 780 : 425) + 'px'; streak.style.opacity = Math.exp(-(t - 15) * 1.6); streak.style.transform = `scaleX(${.3 + .7 * eo(p(t, 15, 15.8))})`;
    tag.style.opacity = eo(p(t, 16.2, 16.9)); tag.style.letterSpacing = (.3 + .25 * (1 - eo(p(t, 16.2, 17.4)))) + 'em';
    cta.style.opacity = eo(p(t, 17.2, 17.8)); cta.style.transform = `translateY(${(1 - eo(p(t, 17.2, 17.8))) * 20}px)`;
  }
};
