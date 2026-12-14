// Heads-up display: plain DOM, updated ~10×/s (cheap) except the rod
// mini-game bars, which update every frame.

import type { Game } from '../core/Game';
import { PATTERNS } from '../env/Weather';
import { speciesById } from '../fishing/Species';
import { HAUL_RANGE } from '../fishing/Fishing';

const KN = 1.94384;
const $ = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;

export const fmtMoney = (n: number) => `$${Math.round(n).toLocaleString()}`;
export const fmtTime = (h: number) => {
  const hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
};

const HELP = `
<h2>Skipper's card</h2>
<table>
<tr><td><kbd>W</kbd>/<kbd>S</kbd></td><td>Throttle up / down (it stays where you leave it)</td></tr>
<tr><td><kbd>A</kbd>/<kbd>D</kbd></td><td>Rudder port / starboard</td></tr>
<tr><td><kbd>X</kbd></td><td>All stop</td></tr>
<tr><td><kbd>E</kbd> / <kbd>G</kbd></td><td>At the helm: <kbd>E</kbd> ties up at a harbour, or <b>stands up to walk the deck</b> when no harbour is near; <kbd>G</kbd> always goes on deck</td></tr>
<tr><td colspan="2" class="dim">On deck: <kbd>WASD</kbd> walk · <kbd>Shift</kbd> run · <kbd>E</kbd> use winch, hauler, gutting table, bilge pump, searchlight, helm · <kbd>V</kbd> first person. Hold on in heavy seas!</td></tr>
<tr><td><kbd>Q</kbd></td><td>Sound the horn (at the helm)</td></tr>
<tr><td><kbd>F</kbd></td><td>Cast / reel in handline (boat stopped)</td></tr>
<tr><td><kbd>Space</kbd></td><td>Strike on a bite, hold to reel. Let go when the line strains!</td></tr>
<tr><td><kbd>N</kbd></td><td>Shoot / haul trawl net (Cutter+). Tow at 2.5–8 kn</td></tr>
<tr><td><kbd>P</kbd></td><td>Drop a crab pot, or haul one you're next to</td></tr>
<tr><td><kbd>L</kbd></td><td>Set / haul longline (Trawler+), deep water, big fish</td></tr>
<tr><td><kbd>M</kbd></td><td>Chart. Click to set a waypoint</td></tr>
<tr><td><kbd>Z</kbd></td><td>Autopilot to waypoint</td></tr>
<tr><td><kbd>T</kbd></td><td>Time warp ×1/×2/×4/×8</td></tr>
<tr><td><kbd>R</kbd></td><td>Radio for a tow (when out of fuel / badly damaged)</td></tr>
<tr><td><kbd>K</kbd></td><td>Sound on / off</td></tr>
<tr><td>Mouse</td><td>Drag to look around, wheel to zoom</td></tr>
</table>
<p>Fish rots. Ice slows that down a lot. Every port pays differently, and prices
drop when you (or the rival fleet) flood a market. Buy goods where they're made,
sell where they're wanted. Gales are worth reading the forecast for. Gutted fish sells for 30% more.
Hull damage lets water in: pump the bilge or she'll settle and sink.</p>
<p class="dim">Press H to close.</p>`;

export class Hud {
  readonly root: HTMLElement;
  private toasts: HTMLElement;
  private help: HTMLElement;
  private rodPanel: HTMLElement;
  private timer = 0;
  private shakeAmt = 0;
  iced = false;
  private compass: HTMLCanvasElement;

  constructor(private g: Game) {
    this.root = document.createElement('div');
    this.root.id = 'hud';
    this.root.innerHTML = `
      <div class="panel tl">
        <div class="money"></div>
        <div class="clock"></div>
        <div class="wx"></div>
      </div>
      <div class="panel tr"><canvas class="compass" width="180" height="180"></canvas><div class="coords"></div></div>
      <div class="panel bl">
        <div class="speed"><span class="kn">0.0</span><small> kn</small></div>
        <div class="telegraph"><div class="tfill"></div><div class="tzero"></div></div>
        <div class="rudder"><div class="rfill"></div></div>
        <div class="bars">
          <label>Fuel</label><div class="bar"><div class="fill fuel"></div></div><span class="fuelt"></span>
          <label>Hold</label><div class="bar"><div class="fill hold"></div></div><span class="holdt"></span>
          <label>Ice</label><div class="bar"><div class="fill ice"></div></div><span class="icet"></span>
          <label>Hull</label><div class="bar"><div class="fill hull"></div></div><span class="hullt"></span>
          <label>Bilge</label><div class="bar"><div class="fill bilge"></div></div><span class="bilget"></span>
        </div>
        <div class="status"></div>
      </div>
      <div class="panel br sounder">
        <div class="title">Echo sounder</div>
        <div class="depth"></div>
        <div class="fishbar"><div class="fill"></div></div>
        <div class="species"></div>
        <div class="gear"></div>
      </div>
      <div class="prompt"></div>
      <div class="rod">
        <div class="rodlabel">Line tension</div><div class="bar big"><div class="fill tension"></div></div>
        <div class="rodlabel">Reeled in</div><div class="bar big"><div class="fill progress"></div></div>
      </div>
      <div class="toasts"></div>
      <div class="help hidden">${HELP}</div>
      <div class="fps"></div>`;
    document.body.appendChild(this.root);
    this.toasts = $(this.root, '.toasts');
    this.help = $(this.root, '.help');
    this.rodPanel = $(this.root, '.rod');
    this.compass = $(this.root, '.compass');
  }

  toggleHelp(show?: boolean) {
    this.help.classList.toggle('hidden', show === undefined ? !this.help.classList.contains('hidden') : !show);
  }

  toast(text: string, kind: 'info' | 'warn' | 'bite' | 'news' | 'money' = 'info', seconds = 5) {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = text;
    this.toasts.prepend(el);
    while (this.toasts.children.length > 6) this.toasts.lastChild!.remove();
    setTimeout(() => el.classList.add('fade'), seconds * 1000);
    setTimeout(() => el.remove(), seconds * 1000 + 800);
  }

  shake(amount: number) {
    this.shakeAmt = Math.max(this.shakeAmt, amount);
  }

  update(dt: number) {
    const g = this.g;
    // Rod mini-game: every frame for responsiveness.
    const rod = g.fishing.rod;
    this.rodPanel.classList.toggle('show', rod.state === 'reeling');
    if (rod.state === 'reeling') {
      $(this.rodPanel, '.tension').style.width = `${Math.min(100, rod.tension * 100)}%`;
      $(this.rodPanel, '.tension').classList.toggle('danger', rod.tension > 0.75);
      $(this.rodPanel, '.progress').style.width = `${Math.max(0, rod.progress * 100)}%`;
    }
    if (this.shakeAmt > 0.01) {
      this.shakeAmt *= Math.exp(-dt * 4);
      this.root.style.transform = `translate(${(Math.random() - 0.5) * 14 * this.shakeAmt}px, ${(Math.random() - 0.5) * 14 * this.shakeAmt}px)`;
    } else this.root.style.transform = '';

    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.1;

    const p = g.player, b = g.boat, t = p.boat;
    const pos = b.body.position;
    $(this.root, '.money').textContent = fmtMoney(p.money);
    const night = g.sky.night > 0.5;
    $(this.root, '.clock').textContent = `Day ${g.day} · ${fmtTime(g.hourOfDay)} ${night ? '☾' : '☀'}${g.timeScale > 1 ? ` · ⏩ ×${g.timeScale}` : ''}`;
    const w = g.weather;
    $(this.root, '.wx').innerHTML = `${PATTERNS[w.current].label}, Force ${w.beaufort()} · seas ${g.waves.significantHeight.toFixed(1)} m`;

    const kn = b.speed * KN;
    $(this.root, '.kn').textContent = kn.toFixed(1);
    const tf = $(this.root, '.tfill');
    tf.style.left = b.throttle >= 0 ? '28.6%' : `${28.6 + b.throttle * 71.4}%`;
    tf.style.width = `${Math.abs(b.throttle) * 71.4}%`;
    tf.classList.toggle('astern', b.throttle < 0);
    const rf = $(this.root, '.rfill');
    rf.style.left = `${50 + Math.min(0, b.rudder) * 50}%`;
    rf.style.width = `${Math.abs(b.rudder) * 50}%`;

    const setBar = (sel: string, frac: number, text: string) => {
      ($(this.root, `.fill.${sel}`)).style.width = `${Math.max(0, Math.min(1, frac)) * 100}%`;
      $(this.root, `.${sel}t`).textContent = text;
    };
    setBar('fuel', p.fuel / t.fuelTank, `${p.fuel.toFixed(0)} L`);
    setBar('hold', p.holdUsed() / t.hold, `${p.fishKg().toFixed(0)} kg fish / ${t.hold}`);
    setBar('ice', Math.min(1, p.ice / Math.max(40, t.hold * 0.2)), `${p.ice.toFixed(0)} kg${p.fishKg() > 0 ? (this.iced ? ' ❄' : ' ⚠ warm') : ''}`);
    setBar('hull', 1 - p.damage / 100, `${(100 - p.damage).toFixed(0)}%`);
    const bilgeFrac = p.bilge / Math.max(1, g.boat.maxDisplacement - g.boat.totalMass + p.bilge);
    setBar('bilge', bilgeFrac, p.bilge < 1 ? 'dry' : `${p.bilge.toFixed(0)} kg`);
    $(this.root, '.fill.bilge').classList.toggle('low', bilgeFrac > 0.3);
    $(this.root, '.fill.fuel').classList.toggle('low', p.fuel / t.fuelTank < 0.2);
    $(this.root, '.fill.hull').classList.toggle('low', p.damage > 50);

    const status: string[] = [];
    if (g.autopilot) status.push('AUTOPILOT');
    if (g.fishing.trawl.deployed) status.push(`NET ${g.fishing.netKg.toFixed(0)}/${g.fishing.netCapacity} kg`);
    if (rod.state === 'cast') status.push('LINE OUT');
    if (rod.state === 'bite') status.push('BITE! — SPACE');
    if (g.crew.mode === 'walk') status.push(g.crew.firstPerson ? 'ON DECK (1st person)' : 'ON DECK');
    if (g.crew.mode === 'overboard') status.push('MAN OVERBOARD');
    if (g.cat.lucky) status.push(`${g.cat.name.toUpperCase()}'S LUCK`);
    if (g.fishing.trawl.state === 'shooting' || g.fishing.trawl.state === 'hauling') status.push(`WINCH ${Math.round(g.fishing.trawl.progress * 100)}%`);
    if (p.bilge > g.boat.maxDisplacement * 0.03) status.push(`FLOODING ${Math.round(p.bilge)} kg`);
    else if (p.damage > 25) status.push('LEAKING');
    if (p.fuel <= 0) status.push('NO FUEL — R for tow');
    $(this.root, '.status').textContent = status.join(' · ');

    // Sounder
    const ctx = g.ctx();
    const s = g.fishing.sounder(ctx);
    $(this.root, '.sounder .depth').textContent = ctx.depth > 0 ? `Depth ${ctx.depth < 1000 ? ctx.depth.toFixed(0) : (ctx.depth / 1000).toFixed(2) + 'k'} m` : 'Aground!';
    ($(this.root, '.fishbar .fill')).style.width = `${Math.min(100, s.total * 40)}%`;
    $(this.root, '.sounder .species').innerHTML = p.sonar
      ? s.top.map((e) => `<span style="color:${e.sp.color}">■</span> ${e.sp.name} ${'▮'.repeat(Math.max(1, Math.min(5, Math.round(e.d * 3))))}`).join('<br>') || '<i>nothing showing</i>'
      : s.total > 0.8 ? 'Strong marks!' : s.total > 0.3 ? 'Some marks' : 'Quiet';
    const near = g.fishing.nearestGear(ctx.x, ctx.z);
    $(this.root, '.sounder .gear').textContent = p.gear.length
      ? `${p.gear.length} gear out${near ? ` · nearest ${near.dist < 1000 ? near.dist.toFixed(0) + ' m' : (near.dist / 1000).toFixed(1) + ' km'}` : ''}`
      : '';

    // Contextual prompt
    let prompt = '';
    const port = g.dockable();
    const crewPrompt = g.crew.prompt();
    const atHelm = g.crew.mode === 'helm';
    if (crewPrompt) prompt = crewPrompt;
    else if (!atHelm && rod.state === 'bite') prompt = '<kbd>SPACE</kbd> STRIKE!';
    else if (!atHelm) prompt = '';
    else if (!g.docked && port) prompt = `<kbd>E</kbd> Tie up at ${port.name} · <kbd>G</kbd> Go on deck`;
    else if (near && near.dist < HAUL_RANGE) prompt = `<kbd>${near.gear.kind === 'pots' ? 'P' : 'L'}</kbd> Haul ${near.gear.kind === 'pots' ? 'pot' : 'longline'} (soaked ${near.gear.soak.toFixed(1)} h)`;
    else if (rod.state === 'bite') prompt = '<kbd>SPACE</kbd> STRIKE!';
    else if (rod.state === 'reeling') prompt = `Fighting a ${rod.species ? speciesById(rod.species.id).name : 'fish'} — hold <kbd>SPACE</kbd>, ease off when tension is high`;
    else if (g.docked) prompt = `Moored at ${g.docked.name} — <kbd>W</kbd> to cast off`;
    const pr = $(this.root, '.prompt');
    pr.innerHTML = prompt;
    pr.classList.toggle('show', !!prompt);
    pr.classList.toggle('urgent', rod.state === 'bite' || g.crew.mode === 'overboard');

    $(this.root, '.coords').textContent = `${(pos.z < 0 ? 'N' : 'S')} ${(Math.abs(pos.z) / 1000).toFixed(2)}  ${(pos.x < 0 ? 'W' : 'E')} ${(Math.abs(pos.x) / 1000).toFixed(2)} km`;
    $(this.root, '.fps').textContent = `${g.fps.toFixed(0)} fps`;
    this.drawCompass();
  }

  private drawCompass() {
    const g = this.g;
    const c = this.compass.getContext('2d')!;
    const W = this.compass.width, R = W / 2;
    c.clearRect(0, 0, W, W);
    c.save();
    c.translate(R, R);
    // North is −z in this world; heading h means direction (sin h, cos h).
    // Rotate the card so the boat's heading points up.
    const heading = g.boat.heading;
    const bearingNorthUp = (h: number) => Math.atan2(Math.sin(h), -Math.cos(h)); // compass bearing (0 = N, cw)
    const hdg = bearingNorthUp(heading);
    c.rotate(-hdg);
    c.strokeStyle = 'rgba(255,255,255,0.55)';
    c.lineWidth = 1;
    c.beginPath(); c.arc(0, 0, R - 6, 0, Math.PI * 2); c.stroke();
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const l = i % 9 === 0 ? 12 : i % 3 === 0 ? 7 : 4;
      c.beginPath();
      c.moveTo(Math.sin(a) * (R - 6), -Math.cos(a) * (R - 6));
      c.lineTo(Math.sin(a) * (R - 6 - l), -Math.cos(a) * (R - 6 - l));
      c.stroke();
    }
    c.font = 'bold 15px system-ui';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([l, d]) => {
      const a = ((d as number) * Math.PI) / 180;
      c.fillStyle = l === 'N' ? '#ff6b57' : '#fff';
      c.fillText(l as string, Math.sin(a) * (R - 30), -Math.cos(a) * (R - 30));
    });
    // Wind arrow (where it blows to).
    const wd = g.weather.windDir;
    const wb = Math.atan2(Math.cos(wd), -Math.sin(wd));
    c.save();
    c.rotate(wb);
    c.fillStyle = 'rgba(140,200,255,0.9)';
    c.beginPath(); c.moveTo(0, -R + 44); c.lineTo(6, -R + 58); c.lineTo(-6, -R + 58); c.fill();
    c.restore();
    // Waypoint marker.
    if (g.waypoint) {
      const p = g.boat.body.position;
      const wpb = Math.atan2(g.waypoint.x - p.x, -(g.waypoint.z - p.z));
      c.save(); c.rotate(wpb);
      c.fillStyle = '#ffd34d';
      c.beginPath(); c.arc(0, -R + 16, 5, 0, Math.PI * 2); c.fill();
      c.restore();
    }
    c.restore();
    // Lubber line + heading readout (fixed).
    c.fillStyle = '#ffd34d';
    c.beginPath(); c.moveTo(R, 4); c.lineTo(R + 6, 16); c.lineTo(R - 6, 16); c.fill();
    c.fillStyle = '#fff';
    c.font = 'bold 20px system-ui';
    c.textAlign = 'center';
    c.fillText(`${String(Math.round(((hdg * 180) / Math.PI + 360) % 360)).padStart(3, '0')}°`, R, R + 4);
  }
}
