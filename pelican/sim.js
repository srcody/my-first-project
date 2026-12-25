// Pelican Plunge rules: no drawing, sound or input in here, so tests can run it in Node.
// Units: the world is always 720 tall; its width follows the phone's shape.
export const H = 720, SEA = 320, BED = 668, TOP = 70, AIR = 3.5, BIRD = 12;

// Hazard shapes as circles [dx, dy, r] around the thing's position.
export const SHAPES = {
  boat: [[-34, 0, 15], [0, 2, 17], [34, 0, 15], [2, -36, 18], [-2, -68, 9]],
  buoy: [[0, -12, 15]],
  cloud: [[-34, 2, 21], [0, -6, 29], [34, 2, 21]],
  shark: [[-32, 0, 9], [0, 0, 16], [28, 0, 10]],
  jelly: [[0, 0, 17]],
};
const GRAB = { fish: 13, gold: 15, ring: 19 };

export function newGame(W, rng = Math.random) {
  return {
    W, rng, t: 0, dist: 0, speed: 165, y: 150, vy: 0, under: false, air: AIR, gasp: false,
    pouch: 0, score: 0, haul: 0, fish: 0, ring: false, safe: 0, dead: false,
    things: [], nextAt: 0, last: '', events: [],
  };
}

export const birdX = s => s.W * 0.27;
export const pouchWorth = n => n * (n + 1) / 2;

const PATTERNS = {
  school: { from: 0, w: 3, make(s, add) {
    const n = 5 + (s.rng() * 3 | 0), deep = 70 + s.rng() * 150;
    for (let i = 0; i < n; i++) add('fish', i * 38, SEA + 35 + Math.sin(i / (n - 1) * Math.PI) * deep);
    return n * 38;
  } },
  boat: { from: 6, w: 3, make(s, add) {
    add('boat', 40, SEA);
    for (let i = 0; i < 4; i++) add('fish', -20 + i * 38, SEA + 85 + (i % 2) * 14);
    return 130;
  } },
  cloud: { from: 10, w: 3, make(s, add) {
    add('cloud', 40, 80 + s.rng() * 60);
    if (s.rng() < 0.6) for (let i = 0; i < 3; i++) add('fish', 10 + i * 36, SEA + 45 + s.rng() * 60);
    return 110;
  } },
  buoy: { from: 15, w: 2, make(s, add) {
    for (let i = 0; i < 3; i++) add('fish', i * 34, SEA + 110 - i * 34);
    add('buoy', 190, SEA);
    return 200;
  } },
  shark: { from: 20, w: 3, make(s, add) {
    const y = SEA + 90 + s.rng() * 190;
    add('shark', 60, y);
    const fy = y > SEA + 170 ? y - 85 : y + 85;
    for (let i = 0; i < 4; i++) add('fish', i * 36, fy);
    return 140;
  } },
  jellies: { from: 30, w: 2, make(s, add) {
    add('jelly', 10, SEA + 90 + s.rng() * 40);
    add('jelly', 130, SEA + 230 + s.rng() * 40);
    add('gold', 130, SEA + 110);
    return 150;
  } },
  treasure: { from: 12, w: 1.4, make(s, add) {
    add('gold', 60, BED - 40); add('fish', 10, BED - 70); add('fish', 110, BED - 70);
    return 120;
  } },
  squeeze: { from: 50, w: 2.5, make(s, add) {
    add('cloud', 40, 90); add('boat', 60, SEA); add('shark', 150, BED - 70);
    for (let i = 0; i < 4; i++) add('fish', i * 38, SEA + 90);
    return 190;
  } },
};

function spawn(s) {
  const open = Object.entries(PATTERNS).filter(([k, p]) => s.t >= p.from && k !== s.last);
  const list = open.length ? open : [['school', PATTERNS.school]];
  let pick = s.rng() * list.reduce((a, [, p]) => a + p.w, 0), i = 0;
  while (i < list.length - 1 && (pick -= list[i][1].w) > 0) i++;
  const [name, p] = list[i], x0 = s.W + 70;
  const add = (kind, dx, y) => s.things.push({ kind, x: x0 + dx, y, y0: y, ph: s.rng() * 6.28 });
  let len = p.make(s, add);
  if (!s.ring && s.t > 25 && s.rng() < 0.09) { add('ring', len + 60, 170); len += 60; }
  s.last = name;
  // The gap is measured in seconds, so there is always time to react.
  s.nextAt = s.dist + len + s.speed * Math.max(0.8, 1.25 - s.t * 0.005);
}

const near = (dx, dy, r) => dx * dx + dy * dy < r * r;

function hits(s, o, bx) {
  if (o.kind === 'buoy' && s.y > SEA && Math.abs(o.x - bx) < 4 + BIRD * 0.7) return true;
  return SHAPES[o.kind].some(([dx, dy, r]) => near(o.x + dx - bx, o.y + dy - s.y, r + BIRD));
}

export function step(s, dt, hold) {
  if (s.dead) return;
  s.t += dt;
  s.speed = Math.min(320, 165 + s.t * 1.5);
  s.dist += s.speed * dt;
  s.safe = Math.max(0, s.safe - dt);

  const dive = hold && !s.gasp;
  const [target, pull] = s.under
    ? [dive ? 240 : -280, 1200]
    : [dive ? 430 : -300, dive ? 1900 : 1300];
  const dv = target - s.vy;
  s.vy += Math.sign(dv) * Math.min(Math.abs(dv), pull * dt);
  s.y += s.vy * dt;
  if (s.y < TOP) { s.y = TOP; s.vy = Math.max(0, s.vy); }
  if (s.y > BED - 16) { s.y = BED - 16; s.vy = Math.min(0, s.vy); }

  if (!s.under && s.y > SEA + 4) { s.under = true; s.events.push({ type: 'splash' }); }
  else if (s.under && s.y < SEA - 4) {
    s.under = false; s.gasp = false;
    s.events.push({ type: 'surface' });
    if (s.pouch) {
      const pts = pouchWorth(s.pouch);
      s.score += pts; s.haul = Math.max(s.haul, pts);
      s.events.push({ type: 'bank', n: s.pouch, pts });
      s.pouch = 0;
    }
  }
  s.air = s.under ? Math.max(0, s.air - dt) : Math.min(AIR, s.air + dt * 3);
  if (s.air === 0 && !s.gasp) { s.gasp = true; s.events.push({ type: 'gasp' }); }

  const bx = birdX(s);
  for (const o of s.things) {
    o.x -= (s.speed + (o.kind === 'shark' ? 40 : 0)) * dt;
    if (o.kind === 'jelly') o.y = o.y0 + Math.sin(s.t * 1.8 + o.ph) * 24;
    if (o.kind in GRAB) {
      if (!near(o.x - bx, o.y - s.y, GRAB[o.kind] + BIRD + 5)) continue;
      o.gone = true;
      if (o.kind === 'ring') s.ring = true;
      else { s.fish++; s.pouch += o.kind === 'gold' ? 3 : 1; }
      s.events.push({ type: o.kind, x: o.x, y: o.y, n: s.pouch });
    } else if (!s.safe && hits(s, o, bx)) {
      if (s.ring) { s.ring = false; s.safe = 1.6; s.events.push({ type: 'saved' }); }
      else { s.dead = true; s.events.push({ type: 'dead', by: o.kind }); return; }
    }
  }
  s.things = s.things.filter(o => !o.gone && o.x > -90);
  if (s.dist >= s.nextAt) spawn(s);
}
