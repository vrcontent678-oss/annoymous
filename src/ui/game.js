'use strict';
// The blob game: jump over tracking cookies, duck under spying eyes. Runs only inside the browser's own page.

// ---- the rules, without any drawing. Units are drawing units, heights are measured from the ground. ----
const RUN = { width: 600, x: 70, half: 15, tall: 40, low: 20, jump: 640, gravity: 2150, start: 270, top: 620, step: 1 / 120 };
const THINGS = {
  cookie: { half: 9, from: 0, to: 22 },
  tower: { half: 9, from: 0, to: 44 },
  pair: { half: 21, from: 0, to: 22 },
  eye: { half: 11, from: 26, to: 46 },
};
class BlobRun {
  constructor(random = Math.random) {
    Object.assign(this, { random, time: 0, distance: 0, speed: RUN.start, y: 0, up: 0, duck: false, over: false, things: [], next: 420, hops: 0 });
  }
  get score() { return Math.floor(this.distance / 30); }
  jump() { if (this.y === 0 && !this.over) { this.up = RUN.jump; this.hops++; } }
  release() { if (this.up > 260) this.up = 260; } // a short press gives a small hop
  step() {
    const dt = RUN.step;
    this.time += dt;
    this.speed = Math.min(RUN.top, RUN.start + this.time * 6);
    const dx = this.speed * dt;
    this.distance += dx;
    if (this.y > 0 || this.up > 0) {
      this.up -= RUN.gravity * dt * (this.duck ? 2.2 : 1); // ducking in the air comes down faster
      this.y = Math.max(0, this.y + this.up * dt);
      if (this.y === 0) this.up = 0;
    }
    for (const o of this.things) o.x -= dx;
    this.things = this.things.filter((o) => o.x > -40);
    this.next -= dx;
    if (this.next <= 0) this.add();
    const low = this.y; const high = this.y + (this.duck && this.y === 0 ? RUN.low : RUN.tall);
    this.over = this.things.some((o) => { const t = THINGS[o.kind]; return Math.abs(o.x - RUN.x) < t.half + RUN.half && low < t.to && high > t.from; });
  }
  add(kind) {
    const kinds = this.distance < 1500 ? ['cookie', 'pair'] : this.distance < 4000 ? ['cookie', 'pair', 'tower'] : ['cookie', 'pair', 'tower', 'eye', 'eye'];
    this.things.push({ kind: kind || kinds[Math.floor(this.random() * kinds.length)], x: RUN.width + 40, id: this.made = (this.made || 0) + 1 });
    this.next = this.speed * (0.95 + this.random() * 0.95); // always time to land and react
  }
}

// ---- drawing and controls ------------------------------------------------------------------------------
const game = (() => {
  const GROUND = 170;
  let run; let state = 'off'; let frame; let last; let rest; let best = 0; let endedAt = 0; let color = 'mint'; let save = () => {}; let left = () => {};
  const drawn = new Map();
  const cookie = (x, y) => s('g', { transform: `translate(${x} ${y})` }, s('circle', { class: 'dough', r: 12 }), s('circle', { class: 'bite', cx: 10, cy: -9, r: 6 }),
    ...[[-5, -4], [3, 4], [-4, 6], [1, -6]].map(([cx, cy]) => s('circle', { class: 'crumb', cx, cy, r: 1.9 })));
  const LOOKS = {
    cookie: () => [cookie(0, -12)],
    tower: () => [cookie(0, -12), cookie(1, -35)],
    pair: () => [cookie(-12, -12), cookie(12, -12)],
    eye: () => [s('g', { transform: 'translate(0 -36)' }, s('path', { class: 'lid', d: 'M-17 0C-9-13 9-13 17 0 9 13-9 13-17 0Z' }), s('circle', { class: 'iris', cx: -3, r: 6 }), s('circle', { class: 'ink', cx: -4, r: 2.6 }))],
  };
  const ground = s('path', { class: 'ground', d: `M0 ${GROUND + 1}H${RUN.width}` });
  const dust = s('path', { class: 'dust', d: `M0 ${GROUND + 11}H1200M40 ${GROUND + 20}H1240` });
  const things = s('g', {});
  const runner = s('g', { class: 'runner' });
  const stage = s('svg', { class: 'stage', viewBox: `0 0 ${RUN.width} 200`, 'aria-hidden': 'true' }, ground, dust, things, runner);
  const points = h('b', {}, '0'); const record = h('b', {}, '0');
  const title = h('h1', {}); const text = h('p', { className: 'sub', role: 'status' });
  const again = h('button', { className: 'btn main', onclick: () => press() }); const quit = h('button', { className: 'btn', onclick: () => leave() }, 'Leave');
  const el = h('div', { id: 'blob-game', className: 'game', tabIndex: 0, role: 'application', 'aria-label': 'Blob game. Space jumps, down arrow ducks, Escape leaves.' },
    h('div', { className: 'score' }, h('span', {}, 'Score ', points), h('span', {}, 'Best ', record)), stage, title, text, h('div', { className: 'actions' }, again, quit));

  function say(name) {
    state = name;
    el.dataset.state = name;
    const [t, p, b] = { on: ['', 'Space jumps, ↓ ducks, Esc leaves', ''], paused: ['Paused', 'Press Space to go on', 'Continue'], over: ['Caught!', run.score > 0 && run.score === best ? 'New best. The trackers still got your mask.' : 'The trackers got your mask.', 'Play again'] }[name];
    title.textContent = t; text.textContent = p; again.textContent = b;
    title.hidden = !t; again.hidden = !b;
    runner.firstElementChild.dataset.mask = name === 'over' ? 'off' : 'on';
  }
  function draw() {
    const bob = run.y === 0 && state === 'on' ? Math.sin(run.distance / 14) : 0;
    const [wide, tall] = run.duck && run.y === 0 ? [1.22, 0.5] : run.y > 0 ? [0.94, 1.07] : [1 + bob * 0.03, 1 - bob * 0.05];
    runner.setAttribute('transform', `translate(${RUN.x} ${GROUND - run.y}) scale(${wide} ${tall}) translate(-26 -47)`);
    dust.setAttribute('transform', `translate(${-(run.distance % 200)} 0)`);
    for (const o of run.things) {
      let g = drawn.get(o.id);
      if (!g) { g = s('g', { class: o.kind }, ...LOOKS[o.kind]()); drawn.set(o.id, g); things.append(g); }
      g.setAttribute('transform', `translate(${o.x} ${GROUND})`);
    }
    for (const [id, g] of drawn) if (!run.things.some((o) => o.id === id)) { g.remove(); drawn.delete(id); }
    points.textContent = String(run.score); record.textContent = String(Math.max(best, run.score));
  }
  function tick(now) {
    frame = 0;
    if (state !== 'on') return;
    if (!el.isConnected) return say('paused'); // another tab is in front
    rest += Math.min(0.05, (now - last) / 1000); last = now;
    while (rest >= RUN.step && !run.over) { run.step(); rest -= RUN.step; }
    if (run.over) {
      endedAt = now;
      if (run.score > best) { best = run.score; save(best); }
      say('over');
    }
    draw();
    if (state === 'on') frame = requestAnimationFrame(tick);
  }
  function go() { last = performance.now(); rest = 0; say('on'); draw(); el.focus({ preventScroll: true }); if (!frame) frame = requestAnimationFrame(tick); }
  function fresh() { run = new BlobRun(); go(); }
  function press() { // space, click or button: whatever makes sense now
    if (state === 'on') run.jump(); else if (state === 'paused') go(); else if (performance.now() - endedAt > 350) fresh();
  }
  function leave() { if (state === 'off') return; state = 'off'; api.tab = null; left(); }

  const UP = ['Space', 'ArrowUp', 'KeyW']; const DOWN = ['ArrowDown', 'KeyS'];
  el.onkeydown = (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Escape') { e.stopPropagation(); return leave(); }
    if (e.target !== el) return; // the buttons handle their own keys
    if (UP.includes(e.code)) { if (!e.repeat) press(); } else if (DOWN.includes(e.code)) run.duck = true; else return;
    e.preventDefault();
  };
  el.onkeyup = (e) => { if (UP.includes(e.code)) run.release(); if (DOWN.includes(e.code)) run.duck = false; };
  stage.onpointerdown = (e) => { if (e.button === 0) { e.preventDefault(); el.focus({ preventScroll: true }); press(); } };
  stage.onpointerup = () => run.release();
  el.onblur = () => { run.duck = false; if (state === 'on') { say('paused'); draw(); } };

  const api = {
    tab: null, el,
    start(o) {
      ({ color, best, save, left } = o);
      api.tab = o.tab;
      const body = blob(color, 'on');
      body.setAttribute('width', 52); body.setAttribute('height', 52); // style sheets cannot size a drawing inside a drawing
      runner.replaceChildren(body);
      for (const g of drawn.values()) g.remove();
      drawn.clear();
      run = new BlobRun();
      left(); // shows the game
      go();
    },
    leave, press,
    get run() { return run; }, get state() { return state; },
  };
  return api;
})();
