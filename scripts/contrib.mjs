// Draws the contribution graph in the portfolio look: Bit, our robot, carries the commits and sets each one on its day.
// Runs in GitHub Actions: GITHUB_TOKEN=... node scripts/contrib.mjs dist/contrib.svg
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const USER = 'choicedev';
const OUT = process.argv[2] || 'dist/contrib.svg';
const token = process.env.GITHUB_TOKEN;
if (!token) throw new Error('GITHUB_TOKEN missing');

const C = { bg: '#07090D', empty: '#161B22', line: '#1B2530', text: '#F1F5F9', muted: '#94A3B8', dim: '#64748B', green: '#3DDC84', green2: '#86EFB4' };
const LEVEL = { NONE: C.empty, FIRST_QUARTILE: '#0E3B24', SECOND_QUARTILE: '#16653A', THIRD_QUARTILE: '#26A65B', FOURTH_QUARTILE: C.green };
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

const res = await fetch('https://api.github.com/graphql', {
  method: 'POST',
  headers: { Authorization: `bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-contrib' },
  body: JSON.stringify({ query: `query{user(login:"${USER}"){contributionsCollection{contributionCalendar{totalContributions weeks{contributionDays{date contributionCount contributionLevel}}}}}}` }),
});
const json = await res.json();
const cal = json?.data?.user?.contributionsCollection?.contributionCalendar;
if (!cal) throw new Error(`GraphQL failed: ${JSON.stringify(json).slice(0, 300)}`);

const weeks = cal.weeks;
const days = weeks.flatMap((w) => w.contributionDays);
// streaks: longest run of days with commits, and the run ending today (or yesterday, if today has none yet)
let longest = 0, run = 0;
for (const d of days) { run = d.contributionCount > 0 ? run + 1 : 0; longest = Math.max(longest, run); }
let current = 0;
for (let i = days.length - 1; i >= 0; i--) {
  if (days[i].contributionCount > 0) current++;
  else if (i === days.length - 1) continue;
  else break;
}
const activeDays = days.filter((d) => d.contributionCount > 0).length;


// ---- layout ----
const W = 840, H = 300, P = 14, CELL = 11, X0 = Math.round((W - weeks.length * P + (P - CELL)) / 2), Y0 = 140;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const used = { 'Inter:800': new Set(), 'Inter:400': new Set(), 'JetBrains Mono:400': new Set() };
const txt = (x, y, s, { size, font = 'Inter', wt = 400, fill, anchor = 'start', ls = 0, cls = '' }) => {
  for (const ch of String(s)) used[`${font}:${wt}`].add(ch);
  return `<text x="${x}" y="${y}"${cls ? ` class="${cls}"` : ''} font-family="'${font}',system-ui,monospace" font-size="${size}" font-weight="${wt}" fill="${fill}" text-anchor="${anchor}" letter-spacing="${ls}">${esc(s)}</text>`;
};

// grid; days with commits become targets, in date order
let grid = '', months = '', last = -1;
const targets = [];
weeks.forEach((w, c) => {
  const x = X0 + c * P;
  w.contributionDays.forEach((d) => {
    const r = new Date(`${d.date}T00:00:00Z`).getUTCDay(), y = Y0 + r * P;
    grid += `<rect x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2.5" fill="${C.empty}" stroke="#FFFFFF" stroke-opacity=".06"><title>${d.date}: ${d.contributionCount}</title></rect>`;
    if (d.contributionCount > 0) targets.push({ x, y, cx: x + CELL / 2, cy: y + CELL / 2, count: d.contributionCount, f: LEVEL[d.contributionLevel], date: d.date });
  });
  const m = new Date(`${w.contributionDays[0].date}T00:00:00Z`).getUTCMonth();
  if (m !== last && c < weeks.length - 2) { months += txt(x, Y0 + 7 * P + 16, MONTHS[m], { size: 10, font: 'JetBrains Mono', fill: C.dim }); last = m; }
});

// the robot carries the commits stacked on its head. It walks the grid lines to the cell left of each commit day
// (right in profile, down facing us, up with its back to us), turns to face the day, crouches and tosses the top commit in
const start = { x: X0 - P + CELL / 2, y: Y0 + 3 * P + CELL / 2 };
// stops and turns get shorter on busy years so a lap stays watchable (~1 min at 60 commit days)
const PLANT = Math.max(0.45, Math.min(0.8, 18 / Math.max(1, targets.length))), TURN = targets.length > 20 ? 0.1 : 0.2;
const RELEASE = PLANT * 0.2, LAND = PLANT * 0.66; // seconds
const segs = []; let pos = { ...start };
for (const t of targets) {
  const ax = t.cx - P; // stand one cell to the left of the day, facing it
  if (ax !== pos.x) segs.push({ to: { x: ax, y: pos.y }, pose: 'side' });
  if (t.cy !== pos.y) segs.push({ to: { x: ax, y: t.cy }, pose: t.cy > pos.y ? 'front' : 'back' });
  segs.push({ to: { x: ax, y: t.cy }, pose: 'plant', hold: PLANT, target: t });
  pos = { x: ax, y: t.cy };
}
const exit = { x: X0 + weeks.length * P + P, y: pos.y };
segs.push({ to: exit, pose: 'side' });
let dist = 0; pos = { ...start };
for (const s of segs) { dist += Math.abs(s.to.x - pos.x) + Math.abs(s.to.y - pos.y); pos = s.to; }
const STEP = 0.3, HOP = 4; // one little hop per cell: seconds per step and hop height in px
const speed = Math.max(P / STEP, dist / 24); // px/s; only very long paths hop faster, keeping walking under ~24 s
const FACE = { side: 'side', front: 'front', back: 'back', plant: 'side' };
const keys = [{ t: 0, ...start, o: 0 }, { t: 0.3, ...start, o: 1 }], spans = [], turns = [], plants = [];
let tNow = 0.3, prev = 'side'; pos = { ...start };
for (const s of segs) {
  let switchAt = spans.length ? tNow : 0;
  if (FACE[s.pose] !== prev) { turns.push(tNow); switchAt = tNow + TURN / 2; tNow += TURN; keys.push({ t: tNow, ...pos, o: 1 }); }
  if (spans.length) spans[spans.length - 1].to = switchAt;
  const dur = s.hold ?? (Math.abs(s.to.x - pos.x) + Math.abs(s.to.y - pos.y)) / speed;
  spans.push({ pose: s.pose, from: switchAt, to: tNow + dur });
  if (s.target) { s.target.release = tNow + RELEASE; s.target.t = tNow + LAND; plants.push({ from: tNow, to: tNow + dur }); }
  if (s.hold) keys.push({ t: tNow + dur, ...s.to, o: 1 });
  else { // split the move into one hop per cell: rise at mid-step, land on the next cell
    const n = Math.max(1, Math.round((Math.abs(s.to.x - pos.x) + Math.abs(s.to.y - pos.y)) / P));
    for (let i = 1; i <= n; i++) {
      const at = (f) => ({ x: pos.x + (s.to.x - pos.x) * f, y: pos.y + (s.to.y - pos.y) * f });
      const mid = at((i - 0.5) / n);
      keys.push({ t: tNow + dur * (i - 0.5) / n, x: mid.x, y: mid.y - HOP, o: 1 }, { t: tNow + dur * i / n, ...at(i / n), o: 1 });
    }
  }
  tNow += dur; pos = s.to; prev = FACE[s.pose];
}
const WALK = tNow, RESTORE = WALK + 3.5, T = WALK + 4.5; // full graph stays on screen ~3 s before the next lap
const pct = (s) => ((Math.min(Math.max(s, 0), T) / T) * 100).toFixed(3);
const frames = keys.map((k) => `${pct(k.t)}%{transform:translate(${k.x}px,${k.y}px);opacity:${k.o}}`);
frames.push(`${pct(WALK + 0.3)}%,100%{transform:translate(${exit.x + 10}px,${exit.y}px);opacity:0}`);

// the grid starts empty; each commit pops into place when the robot reaches its day, then all fade for the next lap
let pickups = '', css = '';
targets.forEach((t, i) => {
  pickups += `<rect class="k${i}" x="${t.x}" y="${t.y}" width="${CELL}" height="${CELL}" rx="2.5" fill="${t.f}"><title>${t.date}: ${t.count}</title></rect>`;
  css += `.k${i}{transform-box:fill-box;transform-origin:center;animation:k${i} ${T}s linear infinite}@keyframes k${i}{0%,${pct(t.t - 0.02)}%{transform:scale(.2);opacity:0}${pct(t.t + 0.08)}%{fill:${C.green2};transform:scale(1.7);opacity:1}${pct(t.t + 0.35)}%,${pct(RESTORE)}%{fill:${t.f};transform:scale(1);opacity:1}${pct(RESTORE + 0.6)}%,100%{transform:scale(.2);opacity:0}}\n`;
});

// "commits" counter: one number per placed day, each shown until the next one
let sum = 0;
const counts = [{ n: 0, from: 0, to: targets[0]?.t ?? RESTORE }];
targets.forEach((t, i) => { sum += t.count; counts.push({ n: sum, from: t.t, to: targets[i + 1]?.t ?? RESTORE }); });
let counter = '';
counts.forEach((c, i) => {
  counter += txt(W - 36 - 2 * 112, 70, c.n, { size: 22, wt: 800, fill: C.green, anchor: 'end', cls: `n${i}` });
  const wrap = i === 0 ? `${pct(RESTORE)}%,100%{opacity:1}` : '';
  css += `.n${i}{animation:n${i} ${T}s steps(1) infinite}@keyframes n${i}{0%{opacity:${i === 0 ? 1 : 0}}${pct(c.from)}%{opacity:1}${pct(c.to)}%{opacity:0}${wrap}}\n`;
});

// "Bit", the profile's own robot mascot (original design): light slate body, dark visor, green eyes and antenna light.
// Drawn chubby (x scale above y scale); it carries the commits as a stack of cubes in its hands.
const SX = 0.95, SY = 0.8, LIFT = -4; // inner robot units -> panel px
const BODY = '#E2E8F0', SHADE = '#B8C4D3', LIMB = '#94A3B8', LIMB_FAR = '#6B7A8F', VISOR = '#0B1016';
const defs = `<defs><pattern id="bgGrid" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" fill="none" stroke="#FFFFFF" stroke-opacity=".035"/></pattern>
  <radialGradient id="bgGlow" cx=".8" cy=".5" r=".5"><stop offset="0" stop-color="${C.green}" stop-opacity=".13"/><stop offset="1" stop-color="${C.green}" stop-opacity="0"/></radialGradient><linearGradient id="fadeV" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".15" stop-color="#fff"/><stop offset=".85" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><mask id="fade" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="url(#fadeV)"/></mask><radialGradient id="shadow"><stop offset="0" stop-color="#000" stop-opacity=".6"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs>`;
const N = targets.length, SLOTS = Math.min(3, N), CUBE = 7, FEET = 24;
const cube = (fill) => `<rect width="${CUBE}" height="${CUBE}" rx="1.6" fill="${fill}"/><rect x=".7" y=".7" width="${CUBE - 1.4}" height="2.1" rx="1" fill="#fff" fill-opacity=".4"/><rect y="${CUBE - 2}" width="${CUBE}" height="2" rx="1" fill="#000" fill-opacity=".22"/>`;
const SHADES = [C.green, '#26A65B'];
// the carried stack, slot 0 at the bottom, held with its bottom edge at `bottom`
const stackAt = ({ x, bottom }) => Array.from({ length: SLOTS }, (_, i) => `<g class="s${i}" transform="translate(${x} ${bottom - CUBE * (i + 1)})">${cube(SHADES[i % 2])}</g>`).join('');
const SIDE_STACK = { x: 8, bottom: 10 }, FRONT_STACK = { x: -CUBE / 2, bottom: 15 }, PLANT_STACK = { x: 10, bottom: 13 };

const antenna = (x = 0) => `<path d="M${x} -18v-4.5" stroke="${LIMB}" stroke-width="1.8" stroke-linecap="round"/><circle cx="${x}" cy="-23.5" r="2.2" fill="${C.green}"/>`;
const frontHead = `${antenna()}<rect x="-12" y="-18" width="24" height="17" rx="7" fill="${BODY}"/>
  <rect x="-8.5" y="-14" width="17" height="9" rx="4" fill="${VISOR}"/><rect x="-5.5" y="-11.5" width="3" height="4" rx="1.5" fill="${C.green}"/><rect x="2.5" y="-11.5" width="3" height="4" rx="1.5" fill="${C.green}"/>`;
const backHead = `${antenna()}<rect x="-12" y="-18" width="24" height="17" rx="7" fill="${BODY}"/><path d="M-5 -10h10M-5 -7h10" stroke="${SHADE}" stroke-width="1.4" stroke-linecap="round"/>`;
const frontBody = `<rect x="-11" y="0" width="22" height="16" rx="6" fill="${BODY}"/><rect x="-11" y="11" width="22" height="5" rx="2.5" fill="${SHADE}"/>`;
const stepLegs = `<rect x="-8" y="15" width="6" height="9" rx="3" fill="${LIMB_FAR}" class="stA"/><rect x="2" y="15" width="6" height="9" rx="3" fill="${LIMB}" class="stB"/>`;
// profile facing right: visor on the right edge, one eye
const sideHead = `${antenna(-1)}<rect x="-10" y="-18" width="20" height="17" rx="7" fill="${BODY}"/><rect x="3" y="-14" width="7.5" height="9" rx="3.5" fill="${VISOR}"/><rect x="6.2" y="-11.5" width="3" height="4" rx="1.5" fill="${C.green}"/>`;
const sideBody = `<rect x="-9" y="0" width="18" height="16" rx="6" fill="${BODY}"/><rect x="-9" y="11" width="18" height="5" rx="2.5" fill="${SHADE}"/>`;
const sideLegs = (a, b) => [`<rect x="-4.5" y="15" width="6" height="9" rx="3" fill="${LIMB_FAR}" class="${b}"/>`, `<rect x="-1" y="15" width="6" height="9" rx="3" fill="${LIMB}" class="${a}"/>`];
const [farLeg, nearLeg] = sideLegs('swA', 'swB'), [farLegStill, nearLegStill] = sideLegs('', '');

const poses = {
  // walking right, in profile: arms straight ahead under the stack, legs swing
  pSide: `<rect x="0" y="6.5" width="13" height="5" rx="2.5" fill="${LIMB_FAR}"/>${farLeg}${sideBody}${nearLeg}${sideHead}${stackAt(SIDE_STACK)}<rect x="-1" y="7.5" width="14" height="5" rx="2.5" fill="${LIMB}"/>`,
  // walking down, facing us: the stack held against the belly, legs step
  pFront: `${stepLegs}${frontBody}${frontHead}${stackAt(FRONT_STACK)}<rect x="-12" y="10" width="10" height="5" rx="2.5" fill="${LIMB_FAR}"/><rect x="2" y="10" width="10" height="5" rx="2.5" fill="${LIMB}"/>`,
  // walking up, back to us: the stack is in front of it, out of sight; elbows show at the sides
  pBack: `${stepLegs}<rect x="-15" y="3" width="5" height="9" rx="2.5" fill="${LIMB_FAR}"/><rect x="10" y="3" width="5" height="9" rx="2.5" fill="${LIMB_FAR}"/>${frontBody}${backHead}`,
  // crouched in profile facing the day, arms reaching down and forward to set the top commit in the cell
  pPlant: `<rect x="1" y="9" width="13" height="5" rx="2.5" fill="${LIMB_FAR}" transform="rotate(18 1 11)"/>${farLegStill}${sideBody}${nearLegStill}${sideHead}${stackAt(PLANT_STACK)}<rect x="0" y="10" width="14" height="5" rx="2.5" fill="${LIMB}" transform="rotate(18 0 12)"/>`,
};
const robot = `<g class="walker"><g transform="translate(0 ${LIFT}) scale(${SX} ${SY})">
  <ellipse cx="0" cy="${FEET}" rx="14" ry="3.6" fill="url(#shadow)"/>
  <g class="turn"><g class="crouch">${Object.entries(poses).map(([k, g]) => `<g class="${k}">${g}</g>`).join('')}</g></g>
  <g class="drop">${cube(C.green2)}</g>
</g></g>`;

// pose visibility: each pose shows only during its spans (steps(1) holds a value until the next keyframe)
const poseKeys = (name) => {
  const on = spans.filter((s) => s.pose === name && s.to > s.from);
  return `0%{opacity:0}` + on.map((s) => `${pct(s.from)}%{opacity:1}${pct(s.to)}%{opacity:0}`).join('') + `100%{opacity:0}`;
};
// turning keeps the robot chubby: it narrows to 60% while the pose swaps, never to a stick
const turnKeys = `0%{transform:scaleX(1)}` + turns.map((t) => `${pct(t)}%{transform:scaleX(1)}${pct(t + TURN / 2)}%{transform:scaleX(.6) translateY(-1px)}${pct(t + TURN)}%{transform:scaleX(1)}`).join('') + `100%{transform:scaleX(1)}`;
const CR = 0.8, CRY = 2.5; // crouch squash and drop, around the feet
const crouchKeys = `0%{transform:none}` + plants.map((p) => `${pct(p.from)}%{transform:none}${pct(p.from + RELEASE)}%{transform:translateY(${CRY}px) scaleY(${CR})}${pct(p.to - PLANT * 0.23)}%{transform:translateY(${CRY}px) scaleY(${CR})}${pct(p.to)}%{transform:none}`).join('') + `100%{transform:none}`;
// stack slot i disappears when the commit on top of it is set down
const slotCss = Array.from({ length: SLOTS }, (_, i) => `.s${i}{animation:s${i} ${T}s steps(1) infinite}@keyframes s${i}{0%{opacity:1}${pct(targets[N - 1 - i].release)}%{opacity:0}100%{opacity:0}}`).join('\n');
// the commit being set down: leaves the top of the crouched stack, a short hop forward, lands in the day's cell
const landX = P / SX - CUBE / 2, landY = (0 - LIFT) / SY - CUBE / 2;
const dropKeys = `0%{opacity:0}` + targets.map((t, k) => {
  const y0 = FEET + (PLANT_STACK.bottom - CUBE * Math.min(N - k, SLOTS) - FEET) * CR + CRY, x0 = PLANT_STACK.x;
  const mid = (t.release + t.t) / 2;
  return `${pct(t.release - 0.002)}%{opacity:0;transform:translate(${x0}px,${y0}px)}${pct(t.release)}%{opacity:1;transform:translate(${x0}px,${y0}px)}`
    + `${pct(mid)}%{opacity:1;transform:translate(${((x0 + landX) / 2).toFixed(1)}px,${(Math.min(y0, landY) - 6).toFixed(1)}px)}`
    + `${pct(t.t)}%{opacity:1;transform:translate(${landX.toFixed(1)}px,${landY.toFixed(1)}px)}${pct(t.t + 0.002)}%{opacity:0;transform:translate(${landX.toFixed(1)}px,${landY.toFixed(1)}px)}`;
}).join('') + `100%{opacity:0}`;
css += `.walker{animation:walk ${T}s ease-in-out infinite;filter:drop-shadow(0 0 5px rgba(61,220,132,.25))}@keyframes walk{${frames.join('')}}
${['side', 'front', 'back', 'plant'].map((p) => { const c = `p${p[0].toUpperCase()}${p.slice(1)}`; return `.${c}{animation:${c} ${T}s steps(1) infinite}@keyframes ${c}{${poseKeys(p)}}`; }).join('\n')}
${slotCss}
.drop{animation:drop ${T}s ease-in-out infinite}@keyframes drop{${dropKeys}}
.turn{animation:turn ${T}s ease-in-out infinite}@keyframes turn{${turnKeys}}
.crouch{transform-box:fill-box;transform-origin:50% 100%;animation:crouch ${T}s ease-in-out infinite}@keyframes crouch{${crouchKeys}}
.swA,.swB{transform-box:fill-box;transform-origin:50% 12%}
.swA{animation:swing ${STEP}s ease-in-out infinite alternate}.swB{animation:swing ${STEP}s ease-in-out infinite alternate-reverse}
@keyframes swing{from{transform:rotate(35deg)}to{transform:rotate(-35deg)}}
.stA{animation:stp ${STEP}s ease-in-out infinite alternate}.stB{animation:stp ${STEP}s ease-in-out infinite alternate-reverse}
@keyframes stp{from{transform:translateY(0)}to{transform:translateY(-2.5px)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}.walker{display:none}[class^=n]{opacity:0}.n${counts.length - 1}{opacity:1}}`;

let starSeed = 29; const rnd = () => (starSeed = (starSeed * 9301 + 49297) % 233280) / 233280;
const stars = Array.from({ length: 18 }, () => `<circle class="twinkle" style="animation-delay:${(rnd() * 3).toFixed(2)}s" cx="${(rnd() * W).toFixed(0)}" cy="${(rnd() * H).toFixed(0)}" r="${(0.7 + rnd()).toFixed(1)}" fill="${rnd() > .6 ? C.green : '#FFFFFF'}"/>`).join('');
css += `\n.twinkle{animation:twinkle 3.4s ease-in-out infinite}@keyframes twinkle{0%,100%{opacity:.08}50%{opacity:.85}}`;
let body = `<rect width="${W}" height="${H}" fill="#0D1117"/><g><rect width="${W}" height="${H}" fill="url(#bgGrid)"/><rect width="${W}" height="${H}" fill="url(#bgGlow)"/>${stars}</g>`;
body += txt(36, 44, '~/github $ git log --since="1 year"', { size: 12, font: 'JetBrains Mono', fill: C.green });
body += txt(36, 84, `${cal.totalContributions} contribuições no último ano`, { size: 28, wt: 800, fill: C.text, ls: -0.8 });
body += counter + txt(W - 36 - 2 * 112, 88, 'commits', { size: 10, fill: C.muted, anchor: 'end' });
[[current, 'sequência atual'], [longest, 'maior sequência']].forEach(([n, l], i) => {
  const x = W - 36 - (1 - i) * 112;
  body += txt(x, 70, n, { size: 22, wt: 800, fill: C.text, anchor: 'end' }) + txt(x, 88, l, { size: 10, fill: C.muted, anchor: 'end' });
});
body += `<g>${grid}</g><g>${pickups}</g>${months}${robot}`;
const lx = W - 36 - 5 * P - 64;
body += txt(lx, H - 22, 'menos', { size: 10, fill: C.dim }) + Object.values(LEVEL).map((f, i) => `<rect x="${lx + 38 + i * P}" y="${H - 31}" width="${CELL}" height="${CELL}" rx="2.5" fill="${f}"/>`).join('') + txt(lx + 38 + 5 * P + 4, H - 22, 'mais', { size: 10, fill: C.dim });
body += txt(36, H - 22, `atualizado em ${new Date().toISOString().slice(0, 10).split('-').reverse().join('/')}`, { size: 10, font: 'JetBrains Mono', fill: C.dim });

// embed only the glyphs used, from Google Fonts; on failure the text falls back to system fonts
let fonts = '';
for (const [k, set] of Object.entries(used)) {
  if (!set.size) continue;
  const [fam, wt] = k.split(':');
  try {
    const sheet = await (await fetch(`https://fonts.googleapis.com/css2?family=${fam.replace(/ /g, '+')}:wght@${wt}&text=${encodeURIComponent([...set].join(''))}`, { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/120' } })).text();
    const url = sheet.match(/url\((https:[^)]+)\)/)?.[1];
    if (url) fonts += `@font-face{font-family:'${fam}';font-weight:${wt};src:url(data:font/woff2;base64,${Buffer.from(await (await fetch(url)).arrayBuffer()).toString('base64')}) format('woff2')}`;
  } catch (e) { console.warn(`font ${k} skipped: ${e.message}`); }
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${cal.totalContributions} contribuições no último ano">
<style>${fonts}${css}</style>
${defs}
${body}</svg>`;
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, svg);
console.log(`ok: ${cal.totalContributions} contributions, ${weeks.length} weeks, streak ${current}/${longest}, ${Math.round(svg.length / 1024)} KB`);
