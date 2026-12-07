// Shared helpers: format, easing, text, and a phone that shows real app screenshots.
// Every tone script defines window.render(t), a pure function of time in seconds.
const Q = new URLSearchParams(location.search);
const FMT = Q.get('fmt') || 'landscape', V = FMT === 'vertical';
const W = V ? 1080 : 1920, H = V ? 1920 : 1080;
const stage = document.getElementById('stage');
stage.style.width = W + 'px'; stage.style.height = H + 'px';
document.documentElement.style.cssText = document.body.style.cssText = `width:${W}px;height:${H}px`;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const p = (t, a, b) => clamp((t - a) / (b - a));
const eo = x => 1 - Math.pow(1 - x, 3);
const eio = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
const back = (x, c = 1.6) => 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2);
const lerp = (a, b, k) => a + (b - a) * k;

function mk(tag, cls, parent, css, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls; if (css) e.style.cssText = css; if (html != null) e.innerHTML = html;
  (parent || stage).appendChild(e); return e;
}
function img(src, parent, css) { const e = mk('img', null, parent, css); e.src = src; return e; }
// Lines split on \n; returns the word spans in reading order.
function words(e, text) {
  e.innerHTML = text.split('\n').map(l => l.split(' ').map(w => `<span class="word">${w}</span>`).join(' ')).join('<br>');
  return [...e.querySelectorAll('.word')];
}
// Shrink an element's font until it fits maxW (measured once, at build time).
function fit(e, maxW) {
  e.style.display = 'inline-block'; e.style.whiteSpace = 'nowrap';
  let fs = parseFloat(getComputedStyle(e).fontSize);
  while (e.offsetWidth > maxW && fs > 20) { fs -= 2; e.style.fontSize = fs + 'px'; }
  e.style.whiteSpace = '';
}
function show(e, on) { e.style.display = on ? 'block' : 'none'; }

// A phone frame (432x898, screen 404 wide). screens: [{t, f, y0, y1}] with y in screen px.
// mode: 'slide' (push), 'dip' (soft fade through), 'zoom' (punch-in cut).
function Phone(parent, screens, taps = []) {
  const el = mk('div', 'phone', parent);
  const scr = mk('div', 'screen', el); mk('div', 'notch', scr);
  const list = screens.map((s, i) => ({ ...s, img: img('shots/' + s.f, scr, `display:none;z-index:${i}`) }));
  const tp = taps.map(x => ({ ...x, el: mk('div', 'tap', scr, `left:${x.x}px;top:${x.y}px;display:none`) }));
  return {
    el,
    update(t, mode = 'slide', dur = 0.38, end = 99) {
      list.forEach((s, i) => {
        const nx = list[i + 1];
        const vis = (i === 0 || t >= s.t) && (!nx || t < nx.t + dur);
        s.img.style.display = vis ? 'block' : 'none'; if (!vis) return;
        const ent = i === 0 ? 1 : eio(p(t, s.t, s.t + dur));
        const lag = nx ? eio(p(t, nx.t, nx.t + dur)) : 0;
        const sc = eio(p(t, s.t + 0.4, (nx ? nx.t : end) - 0.1));
        const y = -(s.y0 + (s.y1 - s.y0) * sc);
        let tf = `translateY(${y}px)`, op = 1, fl = 'none';
        if (mode === 'slide') { tf = `translateX(${(1 - ent) * 404 - lag * 120}px) ` + tf; if (lag) fl = `brightness(${1 - lag * .4})`; }
        else if (mode === 'dip') { op = (i === 0 ? 1 : p(t, s.t + dur * .45, s.t + dur)) * (1 - (nx ? p(t, nx.t, nx.t + dur * .45) : 0)); }
        else if (mode === 'zoom') { op = i === 0 ? 1 : p(t, s.t, s.t + 0.07); tf = `translateY(${y}px) scale(${1 + (1 - ent) * 0.22})`; }
        s.img.style.transform = tf; s.img.style.opacity = op; s.img.style.filter = fl;
      });
      tp.forEach(x => { const k = p(t, x.t, x.t + 0.45); x.el.style.display = k > 0 && k < 1 ? 'block' : 'none';
        x.el.style.transform = `scale(${0.5 + k * 0.9})`; x.el.style.opacity = k < .25 ? k * 4 : (1 - k) / .75; });
    }
  };
}
// Shared screen timings (y offsets are in 404px-wide screen space, measured from the captures).
const SC = {
  discover: { f: 'discover-rail.png', y0: 0, y1: 0 },
  category: { f: 'category-screen.png', y0: 0, y1: 0 },
  tiers: { f: '20-event-tiers.png', y0: 1690, y1: 1790 },
  checkout: { f: '22-checkout.png', y0: 1958, y1: 1958 },
  memory: { f: '10-memory-viewer.png', y0: 0, y1: 0 },
  stickers: { f: '04-memory-stickers.png', y0: 0, y1: 0 },
  chat: { f: 'secure-chat.png', y0: 0, y1: 0 },
  stage: { f: 's01-stage-buy-phone.png', y0: 0, y1: 0 },
  home: { f: 'home.png', y0: 0, y1: 0 },
};
const TAP = { explore: { x: 85, y: 359 }, vip: { x: 323, y: 215 }, pay: { x: 202, y: 840 } };
const at = (t, k, extra = {}) => ({ t, ...SC[k], ...extra });
const tapAt = (t, k) => ({ t, ...TAP[k] });
