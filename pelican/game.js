import { newGame, step, birdX, H, SEA, AIR } from './sim.js';
import { drawBack, drawFront, drawThing, drawBird, drawBits } from './art.js';

const $ = id => document.getElementById(id);
const canvas = $('view'), g = canvas.getContext('2d');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const store = {
  get(k) { try { return localStorage.getItem('pelican.' + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('pelican.' + k, v); } catch { /* private mode: play without saving */ } },
};

let W = 340, scale = 1, mode = 'start', hold = false, clock = 0, flap = 0, tilt = 0, shake = 0, deadFor = 0;
let best = Number(store.get('best')) || 0, soundOn = store.get('sound') !== 'off', bits = [];
let s = newGame(W); s.dist = 420;

function resize() {
  const box = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2.5);
  if (!box.height) return;
  canvas.width = Math.round(box.width * dpr); canvas.height = Math.round(box.height * dpr);
  scale = canvas.height / H; W = canvas.width / scale; s.W = W;
}
const sizer = new ResizeObserver(resize); sizer.observe(canvas);

// ---------- Sound: small synthesised blips, started by the first touch ----------
let audio;
function wake() {
  if (!soundOn) return;
  try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); if (audio.state !== 'running') audio.resume().catch(() => {}); } catch { /* no sound available */ }
}
function tone(from, to, secs, type = 'sine', vol = 0.12, wait = 0) {
  if (!soundOn || audio?.state !== 'running') return;
  const o = audio.createOscillator(), v = audio.createGain(), t = audio.currentTime + wait;
  o.type = type; o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(to, t + secs);
  v.gain.setValueAtTime(vol, t); v.gain.exponentialRampToValueAtTime(0.001, t + secs);
  o.connect(v).connect(audio.destination); o.start(t); o.stop(t + secs);
}
function hiss(secs, freq, vol) {
  if (!soundOn || audio?.state !== 'running') return;
  const n = audio.sampleRate * secs | 0, buf = audio.createBuffer(1, n, audio.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2;
  const src = audio.createBufferSource(), f = audio.createBiquadFilter(), v = audio.createGain();
  src.buffer = buf; f.type = 'lowpass'; f.frequency.value = freq; v.gain.value = vol;
  src.connect(f).connect(v).connect(audio.destination); src.start();
}
const buzz = ms => { try { navigator.vibrate?.(ms); } catch { /* not supported */ } };

// ---------- Effects ----------
function puff(x, y, n, color, power, extra = {}) {
  for (let i = 0; i < n; i++) {
    const a = extra.up ? -Math.PI * (0.15 + Math.random() * 0.7) : Math.random() * 6.28, v = power * (0.4 + Math.random() * 0.6), life = 0.4 + Math.random() * 0.4;
    bits.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, fall: 500, size: 2 + Math.random() * 4, color, life, max: life, ...extra });
  }
}
const say = (text, x, y, size, color) => bits.push({ text, x, y, vx: 0, vy: -55, fall: 0, size, color, life: 1, max: 1 });

const WHY = { boat: 'Hit the sailboat', buoy: 'Tangled in the buoy', cloud: 'Zapped by the storm', shark: 'Shark got you', jelly: 'Stung by a jelly' };

function react(e) {
  const x = birdX(s);
  if (e.type === 'fish' || e.type === 'gold') {
    const f = 420 * 2 ** (Math.min(e.n, 16) / 12); tone(f, f * 1.5, 0.12, 'triangle', 0.16);
    puff(e.x, e.y, 5, '#fff3b0', 110, { fall: 0 }); buzz(8);
    if (e.n > 1) say('x' + e.n, x + 30, s.y - 34, 20 + Math.min(e.n, 10), '#ffd35c');
  } else if (e.type === 'splash' || e.type === 'surface') {
    puff(x, SEA, e.type === 'splash' ? 16 : 9, '#e9fbff', 260, { up: true }); hiss(0.35, e.type === 'splash' ? 1300 : 2200, 0.25);
  } else if (e.type === 'bank') {
    say('+' + e.pts, x + 44, SEA - 60, Math.min(54, 26 + e.n * 2.5), '#ffffff');
    [0, 4, 7, 12].slice(0, 1 + Math.min(3, e.n >> 1)).forEach((k, i) => tone(523 * 2 ** (k / 12), 523 * 2 ** (k / 12), 0.16, 'triangle', 0.14, i * 0.06));
    $('score').textContent = s.score;
  } else if (e.type === 'gasp') { say('Out of air!', x + 40, s.y - 50, 24, '#ff8a7a'); tone(300, 140, 0.3, 'square', 0.05); buzz(30); }
  else if (e.type === 'ring') { say('Safe from one hit', W / 2, 150, 24, '#ffffff'); tone(392, 784, 0.3, 'triangle', 0.16); }
  else if (e.type === 'saved') { puff(x, s.y, 14, '#ff5a4a', 240); shake = 0.25; hiss(0.2, 900, 0.4); buzz(40); }
  else if (e.type === 'dead') {
    puff(x, s.y, 18, '#fff6e6', 260); shake = 0.45; hiss(0.4, 700, 0.6); tone(360, 70, 0.5, 'sawtooth', 0.1); buzz([60, 40, 90]);
    mode = 'dying'; deadFor = 0; hold = false; s.vy = -260;
    $('why').textContent = WHY[e.by];
  }
}

// ---------- Screens ----------
function show(id) { for (const k of ['start', 'over', 'paused']) $(k).hidden = k !== id; $('hud').hidden = id !== null; }
function play() {
  wake(); s = newGame(W); bits = []; tilt = 0; hold = false; mode = 'play'; $('score').textContent = '0'; show(null);
}
function finish() {
  mode = 'over';
  const record = s.score > best;
  if (record) { best = s.score; store.set('best', best); }
  $('total').textContent = s.score; $('fish').textContent = s.fish; $('haul').textContent = s.haul; $('best').textContent = best;
  $('record').textContent = record ? 'New best score!' : '';
  show('over');
}
function pause() { if (mode === 'play') { mode = 'paused'; hold = false; show('paused'); } }
function resume() { if (mode === 'paused') { wake(); mode = 'play'; show(null); } }
function paintSound() { $('sound').setAttribute('aria-pressed', soundOn); }

$('play').onclick = play; $('again').onclick = play; $('pause').onclick = pause; $('resume').onclick = resume;
$('sound').onclick = () => { soundOn = !soundOn; store.set('sound', soundOn ? 'on' : 'off'); paintSound(); wake(); tone(520, 780, 0.12, 'triangle'); };
if (best) $('startBest').textContent = `Best score ${best}`;
paintSound();

// ---------- Input: one finger anywhere, or space / down arrow ----------
const fingers = new Set(), stage = $('stage');
stage.addEventListener('pointerdown', e => {
  if (e.target.closest('button') || e.button) return;
  wake(); fingers.add(e.pointerId); if (mode === 'play') hold = true;
});
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, e => { fingers.delete(e.pointerId); if (!fingers.size) hold = false; });
// Stops the iPhone magnifier, text selection and double-tap zoom while holding.
stage.addEventListener('touchstart', e => { if (!e.target.closest('button')) e.preventDefault(); }, { passive: false });
stage.addEventListener('contextmenu', e => e.preventDefault());
addEventListener('keydown', e => {
  if (e.code === 'Escape' || e.code === 'KeyP') return mode === 'paused' ? resume() : pause();
  if (e.code !== 'Space' && e.code !== 'ArrowDown') return;
  if (e.target.closest?.('button') && mode !== 'play') return;
  e.preventDefault(); if (e.repeat) return;
  wake();
  if (mode === 'play') hold = true; else if (mode === 'start' || mode === 'over') play(); else resume();
});
addEventListener('keyup', e => { if (e.code === 'Space' || e.code === 'ArrowDown') hold = false; });
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
addEventListener('blur', () => { fingers.clear(); pause(); });

// ---------- Loop: rules run at a fixed 120 steps a second on any screen ----------
const DT = 1 / 120;
let before = performance.now(), owed = 0;

function tick(dt) {
  if (mode === 'play') {
    step(s, dt, hold);
    for (const e of s.events.splice(0)) react(e);
    if (s.under && Math.random() < dt * 9) bits.push({ x: birdX(s) + 20, y: s.y - 8, vx: -60, vy: -90, fall: 0, size: 2 + Math.random() * 3, color: '#dffaff', hollow: true, life: 0.8, max: 0.8 });
  } else if (mode === 'dying') {
    deadFor += dt; s.vy += 900 * dt; s.y = Math.min(s.y + s.vy * dt, 650); tilt += dt * 7;
    if (deadFor > 1) finish();
  } else if (mode === 'start') { s.t += dt; s.dist += 90 * dt; s.y = 318 + Math.sin(s.t * 1.6) * 12; }
  shake = Math.max(0, shake - dt);
  if (mode !== 'dying') tilt += ((mode === 'start' ? 0 : Math.max(-0.5, Math.min(1.05, s.vy / 420))) - tilt) * Math.min(1, dt * 11);
  flap += dt * (mode === 'start' ? 7 : s.vy < 0 ? 17 : 5);
  for (const p of bits) { p.life -= dt; p.vy += p.fall * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
  bits = bits.filter(p => p.life > 0);
}

function draw() {
  g.setTransform(scale, 0, 0, scale, 0, 0);
  if (shake && !calm.matches) g.translate((Math.random() - 0.5) * shake * 26, (Math.random() - 0.5) * shake * 26);
  drawBack(g, W, s.t, s.dist);
  for (const o of s.things) drawThing(g, s.t, s.dist, o);
  const end = mode === 'dying' || mode === 'over';
  if (mode !== 'over') drawBird(g, clock, {
    x: mode === 'start' ? W * 0.44 : birdX(s), y: s.y, size: mode === 'start' ? 2 : 1, tilt, flap, pouch: s.pouch, under: s.under, air: end ? AIR : s.air, ring: s.ring, blink: s.safe > 0, dizzy: end,
  });
  drawFront(g, W, s.t, s.dist);
  drawBits(g, bits);
}

function frame(now) {
  requestAnimationFrame(frame);
  owed += Math.min(0.1, (now - before) / 1000); before = now;
  while (owed >= DT) { owed -= DT; if (mode !== 'paused' && mode !== 'over') { clock += DT; tick(DT); } }
  draw();
}
resize(); requestAnimationFrame(frame);

if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
// For automated checks: read the live state from the console or a test.
window.pelican = { get state() { return s; }, get mode() { return mode; } };
