// CHAOTIC: 150 BPM (beat 0.4 s, bar 1.6 s). A cut every bar or so; flash + zoom-punch cuts, shake on every beat.
const BEAT = 0.4;
const SC2 = [
  { a: 0, b: 2.4, lines: V ? ["WHERE'S", 'EVERYONE', 'GOING', 'TONIGHT?'] : ["WHERE'S EVERYONE", 'GOING TONIGHT?'], bg: '#0b0a14', fg: '#fff', center: true, step: .2 },
  { a: 2.4, b: 4.0, logo: true, bg: '#6a4cff', fg: '#fff' },
  { a: 4.0, b: 5.6, lines: ['PLANS.'], scr: [at(4.0, 'discover')], bg: '#0b0a14', fg: '#fff', tilt: -6 },
  { a: 5.6, b: 7.2, lines: ['COMMU-', 'NITIES.'], scr: [at(5.6, 'category')], bg: '#9366a9', fg: '#fff', tilt: 6 },
  { a: 7.2, b: 8.8, lines: ['TICKETS.'], scr: [at(7.2, 'tiers')], taps: [tapAt(8.1, 'vip')], bg: '#f2efff', fg: '#0b0a14', tilt: -6 },
  { a: 8.8, b: 10.4, lines: ['PAYFAST.', 'OZOW.', 'DONE.'], scr: [at(8.8, 'checkout')], taps: [tapAt(9.85, 'pay')], bg: '#6a4cff', fg: '#fff', tilt: 6, step: .2 },
  { a: 10.4, b: 12.0, lines: ['MEMORIES.'], scr: [at(10.4, 'memory')], bg: '#0b0a14', fg: '#fff', tilt: -6 },
  { a: 12.0, b: 13.6, lines: ['LIVE', 'STAGES.'], scr: [at(12.0, 'stage')], bg: '#f2efff', fg: '#0b0a14', tilt: 6, step: .2 },
  { a: 13.6, b: 15.2, lines: ['ENCRYPTED', 'CHATS.'], scr: [at(13.6, 'chat')], bg: '#9366a9', fg: '#fff', tilt: -6, step: .2 },
  { a: 15.2, b: 17.6, lines: V ? ['LIFE IS', 'BETTER', 'TOGETHER.'] : ['LIFE IS BETTER', 'TOGETHER.'], bg: '#6a4cff', fg: '#fff', center: true, step: .2 },
  { a: 17.6, b: 20, outro: true, bg: '#0b0a14', fg: '#fff' },
];
const cam = mk('div', 'abs', stage, 'inset:0');
const flash = mk('div', 'abs', stage, 'inset:0;background:#fff;opacity:0;z-index:90');
const TXT = 'font-weight:900;text-transform:uppercase;letter-spacing:-.045em;line-height:.9';
const FITS = [];
SC2.forEach(s => {
  s.L = mk('div', 'layer', cam, `background:${s.bg};color:${s.fg};overflow:hidden`);
  // background marquee texture
  s.mq = mk('div', 'abs', s.L, `left:0;top:${V ? 1560 : 820}px;white-space:nowrap;font-size:${V ? 260 : 300}px;${TXT};color:transparent;-webkit-text-stroke:3px ${s.fg};opacity:.09`, 'VYBE VYBE VYBE VYBE VYBE VYBE');
  s.mq2 = mk('div', 'abs', s.L, `left:0;top:${V ? 40 : -60}px;white-space:nowrap;font-size:${V ? 260 : 300}px;${TXT};color:transparent;-webkit-text-stroke:3px ${s.fg};opacity:.09`, 'VYBE VYBE VYBE VYBE VYBE VYBE');
  const boxCss = s.center ? `left:70px;right:70px;top:0;bottom:0;display:flex;flex-direction:column;justify-content:center;text-align:center`
    : V ? `left:60px;right:60px;top:250px;height:480px;display:flex;flex-direction:column;justify-content:center;text-align:center`
      : `left:110px;width:1080px;top:0;bottom:0;display:flex;flex-direction:column;justify-content:center;text-align:left`;
  if (s.lines) {
    const mkText = (css) => { const box = mk('div', 'abs', s.L, boxCss + ';' + css); const ls = s.lines.map(l => mk('div', null, box, 'white-space:nowrap')); return { box, ls }; };
    s.echo = [mkText(`font-size:${V ? 210 : 230}px;${TXT};color:transparent;-webkit-text-stroke:2px ${s.fg};opacity:.28`), mkText(`font-size:${V ? 210 : 230}px;${TXT};color:transparent;-webkit-text-stroke:2px ${s.fg};opacity:.14`)];
    s.main = mkText(`font-size:${V ? 210 : 230}px;${TXT}`);
    s.words = [];
    [s.main, ...s.echo].forEach((T, k) => T.ls.forEach((e, i) => { const ws = words(e, s.lines[i]); if (k === 0) s.words.push(...ws); }));
    FITS.push(s);
  }
  if (s.scr) { s.ph = Phone(s.L, s.scr, s.taps || []); s.ph.el.style.left = (V ? 324 : 1330) + 'px'; s.ph.el.style.top = (V ? 800 : 91) + 'px'; }
  if (s.logo) s.wm = img('vybe-wordmark-white.svg', s.L, `position:absolute;left:50%;top:50%;${V ? 'width:900px' : 'height:280px'}`);
  if (s.outro) {
    s.wm = img('vybe-wordmark-white.svg', s.L, `position:absolute;left:50%;top:${V ? 640 : 250}px;${V ? 'width:760px' : 'height:200px'}`);
    s.cta = mk('div', 'abs', s.L, `left:0;right:0;top:${V ? 930 : 560}px;text-align:center`, `<span style="display:inline-block;padding:28px 70px;border-radius:999px;background:#fff;color:#0b0a14;font-size:${V ? 64 : 60}px;${TXT};letter-spacing:-.02em">GET THE APP</span>`);
    s.sub = mk('div', 'abs', s.L, `left:0;right:0;top:${V ? 1110 : 730}px;text-align:center;font-size:${V ? 44 : 40}px;${TXT};letter-spacing:.12em;color:#b9a8ff`, 'ANDROID · WEB');
  }
});
let fitted = false;
function fitAll() {   // one font size per scene so every line fits (after fonts load)
  FITS.forEach(s => { s.L.style.display = 'block'; const maxW = s.main.box.clientWidth;
    let fs = parseFloat(getComputedStyle(s.main.box).fontSize);
    const tooWide = () => s.main.ls.some(e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().width > maxW * .96; });
    const tooTall = () => { const r = document.createRange(); r.selectNodeContents(s.main.box); return r.getBoundingClientRect().height > s.main.box.clientHeight * .95; };
    while ((tooWide() || tooTall()) && fs > 40) { fs -= 4; [s.main, ...s.echo].forEach(T => T.box.style.fontSize = fs + 'px'); }
    s.L.style.display = 'none'; });
  fitted = true;
}
const slam = (e, k, from = 2.4) => { e.style.opacity = clamp(k * 8); e.style.transform = `scale(${lerp(from, 1, back(k, 2.2))})`; e.style.filter = `blur(${(1 - clamp(k * 3)) * 10}px)`; };

window.render = function (t) {
  if (!fitted) fitAll();
  const n = Math.floor(t / BEAT), u = t - n * BEAT;
  const amp = (t < 17.6 ? 16 : 22) * Math.exp(-u * 22) * (t > 0.05 ? 1 : 0);
  cam.style.transform = `translate(${amp * Math.sin(n * 12.9898)}px,${amp * Math.cos(n * 78.233)}px)`;
  const cut = SC2.find(s => s.a > 0 && t >= s.a && t < s.a + .1);
  flash.style.opacity = cut ? .9 * (1 - p(t, cut.a, cut.a + .1)) : 0;
  SC2.forEach((s, si) => {
    const on = t >= s.a && t < s.b; show(s.L, on); if (!on) return;
    const z = eo(p(t, s.a, s.a + .2)); s.L.style.transform = si ? `scale(${lerp(1.25, 1, z)}) rotate(${(1 - z) * (si % 2 ? 2 : -2)}deg)` : 'none';
    s.mq.style.transform = `translateX(${-((t * 380) % 1200)}px)`; s.mq2.style.transform = `translateX(${-1200 + ((t * 300) % 1200)}px)`;
    if (s.words) {
      const step = s.step || .2;
      s.words.forEach((w, i) => slam(w, p(t, s.a - .04 + i * step, s.a + .14 + i * step)));
      const pulse = 1 + .05 * Math.exp(-u * 14);
      s.echo.forEach((T, k) => { T.box.style.transform = `scale(${(1.03 + k * .04) * pulse}) translate(${(k + 1) * 8 * Math.sin(t * 9)}px,0)`;
        T.box.style.opacity = clamp(p(t, s.a + (s.words.length - 1) * step, s.a + (s.words.length - 1) * step + .2)); });
    }
    if (s.ph) { const k = eo(p(t, s.a + .05, s.a + .35)); const bob = 1 + .035 * Math.exp(-u * 18);
      s.ph.el.style.transform = `translateY(${(1 - k) * 500}px) rotate(${s.tilt * (1 - .3 * k) + (1 - k) * s.tilt * 2}deg) scale(${bob * (V ? .98 : 1)})`;
      s.ph.el.style.opacity = clamp(p(t, s.a + .05, s.a + .12)); s.ph.update(t, 'zoom', .2, s.b); }
    if (s.logo) { const k = p(t, s.a, s.a + .18); s.wm.style.opacity = clamp(k * 6); s.wm.style.transform = `translate(-50%,-50%) scale(${lerp(3, 1, back(k, 2.2)) * (1 + .06 * Math.exp(-u * 14))})`;
      s.L.style.background = (n % 2 && t < s.a + .8) ? '#0b0a14' : s.bg; }
    if (s.outro) { slam(s.wm, p(t, 17.6, 17.8), 2.6); s.wm.style.transform = `translateX(-50%) ` + s.wm.style.transform;
      slam(s.cta, p(t, 18.0, 18.2)); slam(s.sub, p(t, 18.4, 18.6)); }
  });
};
