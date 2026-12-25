// All drawing. Everything is made from canvas paths; there are no image files to load.
import { H, SEA, BED, AIR } from './sim.js';

const TAU = Math.PI * 2;
// One palette per time of day: sky top, sky low, sun, far shore, water top, water deep, seabed.
const HOURS = [
  ['#ff8f70', '#ffe0a3', '#fff3c9', '#c9727c', '#2fa7a0', '#0f5a6b', '#d9a878'],
  ['#35a7dd', '#c4efe9', '#fff7cf', '#4fa08d', '#1fb5b0', '#0c6a83', '#ecd09a'],
  ['#e0527a', '#ffb45e', '#ffe08a', '#8c3f6b', '#cf6a72', '#5a2f63', '#c98a72'],
  ['#101b45', '#3b5490', '#eef2ff', '#1b2a5a', '#1c4f80', '#0a1d45', '#54628c'],
].map(p => p.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))));
const HOUR = 24;

function palette(t) {
  const a = Math.floor(t / HOUR) % 4, f = Math.max(0, (t / HOUR % 1 - 0.6) / 0.4), b = (a + 1) % 4;
  const c = HOURS[a].map((x, i) => `rgb(${x.map((v, j) => Math.round(v + (HOURS[b][i][j] - v) * f))})`);
  return { c, night: a === 3 ? 1 - f : a === 2 ? f : 0 };
}

export const wave = (x, t) => SEA + Math.sin(x * 0.030 + t * 2) * 3.5 + Math.sin(x * 0.071 - t * 1.3) * 2;

function disc(g, x, y, r, fill) { g.fillStyle = fill; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); }
function oval(g, x, y, rx, ry, fill, rot = 0) { g.fillStyle = fill; g.beginPath(); g.ellipse(x, y, rx, ry, rot, 0, TAU); g.fill(); }
function shape(g, d, fill, line, w = 2) {
  const p = paths[d] ||= new Path2D(d);
  if (fill) { g.fillStyle = fill; g.fill(p); }
  if (line) { g.strokeStyle = line; g.lineWidth = w; g.lineCap = g.lineJoin = 'round'; g.stroke(p); }
}
const paths = {};
function grad(g, y0, y1, a, b) { const l = g.createLinearGradient(0, y0, 0, y1); l.addColorStop(0, a); l.addColorStop(1, b); return l; }
const mod = (a, n) => ((a % n) + n) % n;
const hash = i => { const x = Math.sin(i * 127.1) * 43758.5; return x - Math.floor(x); };

function palm(g, x, y, s, fill) {
  g.save(); g.translate(x, y); g.scale(s, s);
  shape(g, 'M-3 0Q2-34 8-62L12-61Q8-32 5 0Z', fill);
  shape(g, 'M10-62Q-10-82-26-58Q-8-68 10-60Q-14-58-18-38Q-4-54 11-59Q14-46 26-36Q26-52 12-61Q30-66 42-50Q34-76 12-64Q18-80 4-88Q4-74 10-62Z', fill);
  g.restore();
}

export function drawBack(g, W, t, dist) {
  const { c: [sky, low, sun, shore, water, deep, sand], night } = palette(t);
  g.fillStyle = grad(g, 0, SEA, sky, low); g.fillRect(0, 0, W, SEA + 10);

  if (night) {
    g.fillStyle = `rgba(255,255,255,${night * 0.85})`;
    for (let i = 0; i < 34; i++) g.fillRect(hash(i) * W, hash(i + 50) * 230, 1.5 + hash(i + 9), 1.5 + hash(i + 9));
  }
  const sx = W * 0.7, sy = night > 0.5 ? 120 : 215 - Math.sin((t / HOUR % 4) / 3 * Math.PI) * 95;
  g.globalAlpha = 0.22; disc(g, sx, sy, 66, sun); g.globalAlpha = 1; disc(g, sx, sy, 42, sun);
  if (night > 0.5) { g.globalAlpha = 0.12; disc(g, sx - 12, sy - 8, 9, '#33406b'); disc(g, sx + 14, sy + 12, 6, '#33406b'); g.globalAlpha = 1; }

  // High thin clouds: scenery, clearly paler and flatter than the storm clouds that can hit you.
  g.globalAlpha = 0.45;
  for (let i = 0; i < 4; i++) {
    const x = mod(i * 190 - dist * 0.05, W + 260) - 130, y = 165 + hash(i + 3) * 60;
    oval(g, x, y, 62, 6, low); oval(g, x + 22, y - 6, 34, 6, low);
  }
  g.globalAlpha = 1;

  // Barrier island: far dunes, then palms and a red lighthouse.
  g.globalAlpha = 0.5; g.fillStyle = shore; g.beginPath(); g.moveTo(0, SEA + 8);
  for (let x = 0; x <= W + 12; x += 12) { const u = x + dist * 0.08; g.lineTo(x, SEA - 26 - Math.sin(u * 0.013) * 11 - Math.sin(u * 0.041) * 4); }
  g.lineTo(W + 12, SEA + 8); g.fill(); g.globalAlpha = 1;
  g.fillStyle = shore; g.beginPath(); g.moveTo(0, SEA + 8);
  for (let x = 0; x <= W + 12; x += 12) { const u = x + dist * 0.2; g.lineTo(x, SEA - 11 - Math.sin(u * 0.02) * 6); }
  g.lineTo(W + 12, SEA + 8); g.fill();
  const u0 = dist * 0.2, step = 74;
  for (let i = Math.floor((u0 - 60) / step); i * step < u0 + W + 60; i++) {
    const x = i * step - u0 + hash(i) * 40;
    if (mod(i, 11) === 3) {
      shape2(g, x, SEA - 8, () => {
        shape(g, 'M-11 0L-7-78H7L11 0Z', '#d5412f'); shape(g, 'M2 0L2-78H7L11 0Z', '#a82a24');
        shape(g, 'M-10-78H10V-83H-10Z M-6-83V-95H6V-83Z', '#2b2f3a'); shape(g, 'M-8-95Q0-108 8-95Z', '#2b2f3a');
        shape(g, 'M-4-93H4V-85H-4Z', '#ffe9a0');
        if (night > 0.3) { g.globalAlpha = 0.2 * night; shape(g, 'M0-89L-190-122V-58Z', '#ffe9a0'); g.globalAlpha = 1; }
      });
    } else if (hash(i + 7) > 0.35) palm(g, x, SEA - 8, 0.55 + hash(i + 20) * 0.45, shore);
  }

  // Water
  g.fillStyle = grad(g, SEA, H, water, deep); g.beginPath(); g.moveTo(0, H);
  for (let x = 0; x <= W + 8; x += 8) g.lineTo(x, wave(x + dist, t));
  g.lineTo(W + 8, H); g.fill();
  g.fillStyle = grad(g, SEA, SEA + 270, 'rgba(255,255,255,.17)', 'rgba(255,255,255,0)');
  for (let i = 0; i < 4; i++) {
    const x = mod(i * 150 - dist * 0.12, W + 200) - 60, sway = Math.sin(t * 0.6 + i) * 14;
    g.beginPath(); g.moveTo(x, SEA + 6); g.lineTo(x + 34 + i * 6, SEA + 6); g.lineTo(x - 50 + sway, SEA + 270); g.lineTo(x - 110 + sway, SEA + 270); g.fill();
  }

  // Far reef, then the sand and seagrass
  g.globalAlpha = 0.55; g.fillStyle = deep; g.beginPath(); g.moveTo(0, H);
  for (let x = 0; x <= W + 10; x += 10) { const u = x + dist * 0.5; g.lineTo(x, BED - 34 - Math.sin(u * 0.02) * 16 - Math.sin(u * 0.057) * 8); }
  g.lineTo(W + 10, H); g.fill(); g.globalAlpha = 1;
  g.fillStyle = grad(g, BED, H, sand, deep); g.beginPath(); g.moveTo(0, H);
  for (let x = 0; x <= W + 10; x += 10) g.lineTo(x, BED + 8 - Math.sin((x + dist) * 0.025) * 4);
  g.lineTo(W + 10, H); g.fill();
  for (let i = Math.floor((dist - 60) / 58); i * 58 < dist + W + 60; i++) {
    const x = i * 58 - dist + hash(i) * 30, k = hash(i + 31), b = Math.sin(t * 1.6 + i) * 5;
    if (k < 0.45) {
      g.strokeStyle = '#1d7d5f'; g.lineWidth = 4; g.lineCap = 'round';
      for (const j of [-7, 0, 7]) { g.beginPath(); g.moveTo(x + j, BED + 14); g.quadraticCurveTo(x + j, BED - 6, x + j + b, BED - 14 - k * 34 + Math.abs(j)); g.stroke(); }
    } else if (k < 0.7) {
      shape2(g, x, BED + 14, () => shape(g, 'M0 0V-16M0-8Q-13-10-13-24M0-10Q12-12 12-26M0-14V-32', null, '#e8697a', 7));
    }
  }
}
function shape2(g, x, y, f) { g.save(); g.translate(x, y); f(); g.restore(); }

export function drawFront(g, W, t, dist) {
  g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 3; g.lineCap = 'round'; g.beginPath();
  for (let x = -8; x <= W + 8; x += 8) g.lineTo(x, wave(x + dist, t));
  g.stroke();
}

const ART = {
  fish(g, t, o) {
    g.rotate(Math.sin(t * 5 + o.ph) * 0.12);
    shape(g, 'M8 0L18-8Q15 0 18 8Z', '#ffb52e');
    oval(g, 0, 0, 12, 7.5, '#ffd35c'); shape(g, 'M-11 2Q0 13 11 2Q0 6-11 2Z', '#f29a1f');
    disc(g, -6, -1.5, 2, '#10333b');
  },
  gold(g, t, o) {
    g.globalAlpha = 0.3 + Math.sin(t * 5) * 0.1; disc(g, 0, 0, 25, '#fff3b0'); g.globalAlpha = 1;
    g.scale(1.5, 1.5); g.rotate(Math.sin(t * 4 + o.ph) * 0.1);
    shape(g, 'M8 0L18-9Q15 0 18 9Z', '#ff5a4a'); oval(g, 0, 0, 12, 9, '#ff7a5c');
    shape(g, 'M-4-8Q2-16 8-6Z', '#ff5a4a'); shape(g, 'M-3-8Q-1 0-3 8M3-8Q5 0 3 8', null, '#fff6e6', 2.5);
    disc(g, -7, -1.5, 1.8, '#10333b');
  },
  ring(g, t) {
    g.rotate(t); g.lineWidth = 9; g.strokeStyle = '#fff6e6'; g.beginPath(); g.arc(0, 0, 14, 0, TAU); g.stroke();
    g.strokeStyle = '#ff5a4a';
    for (let i = 0; i < 4; i++) { g.beginPath(); g.arc(0, 0, 14, i * TAU / 4, i * TAU / 4 + 0.75); g.stroke(); }
  },
  boat(g, t, o) {
    g.rotate(Math.sin(t * 1.7 + o.ph) * 0.04);
    shape(g, 'M0-12V-80', null, '#6b3f2a', 4);
    shape(g, 'M4-76Q34-44 34-18H4Z', '#fff6e6'); shape(g, 'M4-34H30Q34-26 34-18H4Z', '#ffcf9f');
    shape(g, 'M-4-70Q-22-42-24-18H-4Z', '#ff5a4a'); shape(g, 'M0-84L-14-79L0-74Z', '#ffd35c');
    shape(g, 'M-52-14H52Q46 16 24 18H-28Q-44 14-52-14Z', '#8c4a2f'); shape(g, 'M-48-2H48Q42 17 24 18H-28Q-42 14-48-2Z', '#6b3322');
    shape(g, 'M-52-14H52', null, '#fff6e6', 5);
  },
  buoy(g, t, o) {
    g.setLineDash([7, 5]); shape(g, `M0 0V${BED - SEA + 8}`, null, '#26343c', 5); g.setLineDash([]);
    g.rotate(Math.sin(t * 2 + o.ph) * 0.1);
    shape(g, 'M-7-10L-3-34H3L7-10Z', '#fff6e6'); disc(g, 0, -36, 5, Math.sin(t * 6) > 0 ? '#ffe36e' : '#ff5a4a');
    shape(g, 'M-18-12H18L12 12H-12Z', '#ff5a4a'); shape(g, 'M3-12H18L12 12H3Z', '#c93a30'); shape(g, 'M-16-4H16', null, '#fff6e6', 5);
  },
  cloud(g, t, o) {
    const zap = mod(t * 1.3 + o.ph, 2) < 0.35;
    if (zap) shape(g, 'M2 14L-10 38H0L-7 60L16 30H5L13 14Z', '#ffe36e');
    for (const [x, y, r] of [[-36, 3, 21], [36, 3, 21], [0, 6, 24], [-14, -10, 24], [14, -9, 25]]) disc(g, x, y, r, '#3b4668');
    for (const [x, y, r] of [[-37, -3, 14], [-14, -16, 17], [15, -15, 18], [38, -3, 13]]) disc(g, x, y, r, '#5b6890');
    shape(g, 'M-14-2L-5 3M14-2L5 3', null, '#fff6e6', 4);
  },
  shark(g, t, o) {
    g.save(); g.translate(34, 0); g.scale(1 + Math.sin(t * 9 + o.ph) * 0.18, 1); shape(g, 'M-4 0L18-20Q10-2 16 15Z', '#4a6274'); g.restore();
    shape(g, 'M-6-12Q6-34 16-32Q10-18 16-8Z', '#4a6274');
    shape(g, 'M-46-2Q-24-20 6-16Q28-12 42 0Q22 14-4 16Q-34 14-46-2Z', '#5f7c90');
    shape(g, 'M-45 0Q-10 8 36 3Q18 14-4 16Q-34 14-45 0Z', '#e6eff0');
    shape(g, 'M-2 8L10 26L14 8Z', '#4a6274'); shape(g, 'M-40 4Q-32 9-24 6', null, '#10333b', 2.5);
    shape(g, 'M-8-6V4M-3-6V4', null, '#4a6274', 2); disc(g, -28, -5, 2.8, '#10333b');
    shape(g, 'M-33-11L-24-8', null, '#10333b', 2.5);
  },
  jelly(g, t, o) {
    const k = Math.sin(t * 3 + o.ph) * 2; g.lineCap = 'round';
    for (let i = -2; i <= 2; i++) { g.strokeStyle = i % 2 ? '#ff9ec7' : '#e05c9b'; g.lineWidth = 3; g.beginPath(); g.moveTo(i * 6, 2); g.quadraticCurveTo(i * 6 + k * 3, 16, i * 7 - k * 2, 32 - Math.abs(i) * 4); g.stroke(); }
    g.scale(1 + k * 0.03, 1 - k * 0.03);
    shape(g, 'M-20 4Q-20-20 0-20Q20-20 20 4Q15 9 10 4Q5 9 0 4Q-5 9-10 4Q-15 9-20 4Z', '#f27bb1');
    shape(g, 'M-13-4Q-12-14-2-15', null, '#ffd3e6', 4); disc(g, -5, -3, 2, '#10333b'); disc(g, 6, -3, 2, '#10333b');
  },
};

export function drawThing(g, t, dist, o) {
  g.save();
  g.translate(o.x, o.kind === 'boat' || o.kind === 'buoy' ? wave(o.x + dist, t) : o.y);
  ART[o.kind](g, t, o);
  g.restore();
}

// b: { x, y, tilt, flap, pouch, under, air, ring, blink, dizzy }
export function drawBird(g, t, b) {
  if (b.blink && Math.floor(t * 14) % 2) return;
  g.save(); g.translate(b.x, b.y); g.rotate(b.tilt); if (b.size) g.scale(b.size, b.size);
  if (b.ring) { g.strokeStyle = '#fff6e6'; g.lineWidth = 8; g.beginPath(); g.arc(-4, 2, 25, 0, TAU); g.stroke(); g.strokeStyle = '#ff5a4a'; for (let i = 0; i < 4; i++) { g.beginPath(); g.arc(-4, 2, 25, i * TAU / 4, i * TAU / 4 + 0.7); g.stroke(); } }
  const wing = b.under ? 1.05 : Math.sin(b.flap) * 0.75 - 0.1;
  const feather = (dark, light) => {
    g.save(); g.translate(-3, -3); g.rotate(b.under ? 0.12 : 0); g.scale(1, b.under ? 0.32 : -wing || 0.05);
    shape(g, 'M8 0Q4-34-18-46Q-34-44-40-34Q-30-32-30-24Q-24-16-14 0Z', dark); shape(g, 'M8 0Q2-24-12-33Q-22-20-14 0Z', light);
    g.restore();
  };
  feather('#54423c', '#6d574d');
  shape(g, 'M-20-4L-38-9L-34 1L-38 8L-18 7Z', '#54423c');
  shape(g, 'M-24 1Q-14-15 4-11Q16-8 14 3Q8 15-8 14Q-20 11-24 1Z', '#84695b');
  shape(g, 'M-20 6Q-4 11 13 5Q6 15-8 14Q-16 12-20 6Z', '#5f4a42');
  // Neck, head, then the bill with a pouch that fills up
  shape(g, 'M2-8Q8-24 18-22Q28-18 22-9Q15-4 13 7Q6 6 2-8Z', '#fff6e6');
  shape(g, 'M10-19Q18-27 25-17Q18-21 10-19Z', '#ffd35c');
  const p = Math.min(1, b.pouch / 9), bag = 5 + p * 21;
  g.fillStyle = '#ff9a5c'; g.beginPath(); g.moveTo(21, -12); g.quadraticCurveTo(28 + p * 4, -8 + bag * 1.5, 54, -9); g.closePath(); g.fill();
  g.save(); g.clip(); g.fillStyle = '#e8733a'; g.beginPath(); g.ellipse(34, -4 + bag * 0.95, 20, bag * 0.45, 0, 0, TAU); g.fill();
  if (b.pouch) { shape(g, 'M26-6Q32-1 38-6', null, '#ffd35c', 4); }
  g.restore();
  shape(g, 'M20-17Q38-16 56-10L55-6Q38-10 21-11Z', '#f6b13c');
  if (b.dizzy) shape(g, 'M15-20L20-15M20-20L15-15', null, '#10333b', 2.2);
  else { disc(g, 18, -17, 3.2, '#fff'); disc(g, 19, -17, 2, '#10333b'); }
  feather('#6d574d', '#9b7f6e');
  g.restore();

  if (b.air < AIR - 0.05) {
    const f = b.air / AIR, low = f < 0.35;
    g.lineCap = 'round'; g.lineWidth = 9; g.strokeStyle = 'rgba(6,43,51,.65)';
    g.beginPath(); g.moveTo(b.x - 26, b.y - 44); g.lineTo(b.x + 26, b.y - 44); g.stroke();
    if (f > 0.02) { g.lineWidth = 5; g.strokeStyle = low && Math.floor(t * 8) % 2 ? '#fff' : low ? '#ff5a4a' : '#bff6ff'; g.beginPath(); g.moveTo(b.x - 26, b.y - 44); g.lineTo(b.x - 26 + 52 * f, b.y - 44); g.stroke(); }
  }
}

export function drawBits(g, bits) {
  for (const p of bits) {
    const a = Math.min(1, p.life / p.max * 1.6);
    g.globalAlpha = a;
    if (p.text) {
      g.font = `400 ${p.size}px "Lilita One", system-ui, sans-serif`; g.textAlign = 'center'; g.lineJoin = 'round';
      g.lineWidth = 6; g.strokeStyle = '#10333b'; g.strokeText(p.text, p.x, p.y); g.fillStyle = p.color; g.fillText(p.text, p.x, p.y);
    } else if (p.hollow) { g.strokeStyle = p.color; g.lineWidth = 1.5; g.beginPath(); g.arc(p.x, p.y, p.size, 0, TAU); g.stroke(); }
    else disc(g, p.x, p.y, p.size * a, p.color);
  }
  g.globalAlpha = 1;
}
