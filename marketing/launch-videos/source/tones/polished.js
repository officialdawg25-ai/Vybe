// POLISHED: 96 BPM (bar 2.5 s). Cuts at 2.5, 7.5, 12.5, 17.5. Long holds, soft dips through the background.
mk('div', 'abs', stage, 'inset:0;background:#09080e');
const glow = mk('div', 'abs', stage, 'inset:-200px');
mk('div', 'abs', stage, 'inset:0;background:radial-gradient(ellipse at 50% 50%,transparent 55%,rgba(0,0,0,.55))');

const K = 'font-size:22px;font-weight:600;letter-spacing:.32em;text-transform:uppercase;color:#a99cf0';
const T = `font-size:${V ? 84 : 86}px;font-weight:600;letter-spacing:-.035em;line-height:1.06;margin-top:26px`;
const S = `font-size:${V ? 32 : 30}px;font-weight:400;color:rgba(255,255,255,.62);margin-top:28px;line-height:1.4;letter-spacing:-.005em`;

// --- scene 1: hook 0-2.5
const s1 = mk('div', 'layer');
const mark = img('vybe-mark.svg', s1, `position:absolute;left:50%;top:${H / 2 - 210}px;width:120px;margin-left:-60px`);
const hook = mk('div', 'abs', s1, `left:0;right:0;top:${H / 2 - 40}px;text-align:center;font-size:${V ? 92 : 104}px;font-weight:600;letter-spacing:-.04em;line-height:1.05`);
const hookW = words(hook, V ? 'Life is better\ntogether.' : 'Life is better together.');

// --- scenes 2-3: one phone, two chapters 2.5-12.5
const s23 = mk('div', 'layer');
const capBox = V ? `left:80px;right:80px;top:250px;text-align:center` : `left:170px;width:900px;top:330px`;
const chapters = [
  { t0: 2.5, t1: 7.5, k: '01&nbsp;&nbsp;Discover', ti: 'Discover what<br>moves you.', su: 'Concerts, events, artists and<br>communities near you.' },
  { t0: 7.5, t1: 12.5, k: '02&nbsp;&nbsp;Tickets', ti: 'Make it<br>happen.', su: "Pay on PayFast or Ozow's<br>secure page." },
].map(c => { const e = mk('div', 'abs', s23, capBox); c.parts = [mk('div', null, e, K, c.k), mk('div', null, e, T, c.ti), mk('div', null, e, S, c.su)]; c.el = e; return c; });
const ph = Phone(s23, [at(2.5, 'discover'), at(5.0, 'category'), at(7.5, 'tiers'), at(10.0, 'checkout')],
  [tapAt(4.55, 'explore'), tapAt(9.5, 'vip'), tapAt(11.9, 'pay')]);
ph.el.style.left = (V ? 324 : 1230) + 'px'; ph.el.style.top = (V ? 760 : 91) + 'px';

// --- scene 4: two phones 12.5-17.5
const s4 = mk('div', 'layer');
const c4 = mk('div', 'abs', s4, V ? capBox : `left:170px;width:860px;top:330px`);
const c4p = [mk('div', null, c4, K, '03&nbsp;&nbsp;Together'), mk('div', null, c4, T, 'Find your people,<br>share the moment.'), mk('div', null, c4, S, 'Memories, live stages and<br>encrypted chats.')];
const pA = Phone(s4, [at(12.5, 'memory')]), pB = Phone(s4, [at(12.5, 'chat')]);
const P4 = V ? [[345 - 216, 740], [735 - 216, 800]] : [[1050, 91], [1370, 141]];
[pA, pB].forEach((q, i) => { q.el.style.left = P4[i][0] + 'px'; q.el.style.top = P4[i][1] + 'px'; });

// --- scene 5: outro 17.5-20
const s5 = mk('div', 'layer');
const wm = img('vybe-wordmark-white.svg', s5, `position:absolute;left:50%;top:${H / 2 - 150}px;height:${V ? 100 : 110}px;transform:translateX(-50%)`);
const tag = mk('div', 'abs', s5, `left:0;right:0;top:${H / 2 + 0}px;text-align:center;font-size:${V ? 50 : 48}px;font-weight:500;letter-spacing:-.02em;color:rgba(255,255,255,.85)`, 'Life is better together.');
const cta = mk('div', 'abs', s5, `left:0;right:0;top:${H / 2 + 110}px;text-align:center`,
  `<span style="display:inline-block;padding:20px 48px;border-radius:999px;border:1.5px solid rgba(255,255,255,.35);font-size:30px;font-weight:600;letter-spacing:.02em">Get the app</span><div style="margin-top:20px;font-size:24px;letter-spacing:.3em;text-transform:uppercase;color:rgba(255,255,255,.5);font-weight:600">Android · Web</div>`);

function fadeUp(e, k, dist = 24, blur = 6) { e.style.opacity = k; e.style.transform = `translateY(${(1 - k) * dist}px)`; e.style.filter = `blur(${(1 - k) * blur}px)`; }
function phoneIn(q, t, a, b, dx = 0) { const k = eio(p(t, a, a + 0.9)), o = p(t, b - 0.45, b - 0.05);
  q.el.style.opacity = k * (1 - o); q.el.style.transform = `translate(${dx}px,${(1 - k) * 120 - (t - a) * 6}px)`; }

window.render = function (t) {
  glow.style.background = `radial-gradient(${V ? '1100px 1300px' : '1300px 900px'} at ${V ? 50 + 6 * Math.sin(t * .2) : 70 + 5 * Math.sin(t * .2)}% ${V ? 62 : 50}%,rgba(106,76,255,.22),transparent 65%)`;
  // 1
  show(s1, t < 2.5);
  if (t < 2.5) {
    const out = p(t, 2.1, 2.45);
    fadeUp(mark, eo(p(t, 0, .7)) * (1 - out), 10, 0);
    hookW.forEach((w, i) => fadeUp(w, eo(p(t, .1 + i * .1, .6 + i * .1)) * (1 - out), 22, 8));
  }
  // 2-3
  show(s23, t >= 2.5 && t < 12.5);
  if (t >= 2.5 && t < 12.5) {
    phoneIn(ph, t, 2.55, 12.5); ph.update(t, 'slide', 0.6, 12.5);
    chapters.forEach(c => { const vis = t >= c.t0 && t < c.t1; show(c.el, vis); if (!vis) return;
      c.parts.forEach((e, j) => fadeUp(e, eo(p(t, c.t0 + .15 + j * .15, c.t0 + .85 + j * .15)) * (1 - p(t, c.t1 - .45, c.t1 - .1)))); });
  }
  // 4
  show(s4, t >= 12.5 && t < 17.5);
  if (t >= 12.5 && t < 17.5) {
    phoneIn(pA, t, 12.6, 17.5); phoneIn(pB, t, 12.8, 17.5); pA.update(t); pB.update(t);
    pA.el.style.transform += ` scale(${V ? .84 : .9}) rotate(-3deg)`; pB.el.style.transform += ` scale(${V ? .84 : .9}) rotate(3deg)`;
    c4p.forEach((e, j) => fadeUp(e, eo(p(t, 12.65 + j * .15, 13.35 + j * .15)) * (1 - p(t, 17.05, 17.45))));
  }
  // 5
  show(s5, t >= 17.5);
  if (t >= 17.5) { fadeUp(wm, eo(p(t, 17.55, 18.3)), 0, 10); wm.style.transform = `translateX(-50%) scale(${1.03 - .03 * eo(p(t, 17.55, 19.5))})`;
    fadeUp(tag, eo(p(t, 17.8, 18.5))); fadeUp(cta, eo(p(t, 18.1, 18.8))); }
};
