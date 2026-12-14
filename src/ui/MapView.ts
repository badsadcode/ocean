// Nautical chart (M). Rendered once from the terrain function, then overlaid
// with ports, the fleet, your gear and your waypoint. Click to set a course.

import type { Game } from '../core/Game';
import { WORLD_HALF } from '../world/WorldData';
import { smoothstep } from '../core/math';

const RES = 520; // chart texels per side (~92 m each)

export class MapView {
  private el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private base: HTMLCanvasElement | null = null;
  private zoom = 1;
  private center = { x: 0, z: 0 };
  private follow = true;

  constructor(private g: Game) {
    this.el = document.createElement('div');
    this.el.id = 'map';
    this.el.className = 'hidden';
    this.el.innerHTML = `<canvas></canvas><div class="maphint">Click: set waypoint · Wheel: zoom · <kbd>Z</kbd> autopilot · <kbd>M</kbd> close</div>`;
    document.body.appendChild(this.el);
    this.canvas = this.el.querySelector('canvas')!;
    this.canvas.addEventListener('click', (e) => {
      const w = this.toWorld(e.offsetX, e.offsetY);
      if (this.g.world.heightAt(w.x, w.z) > -2) { this.g.hud.toast('That\'s land, skipper.', 'warn'); return; }
      this.g.waypoint = w;
      this.g.hud.toast(`Waypoint set ${(Math.hypot(w.x - g.boat.body.position.x, w.z - g.boat.body.position.z) / 1000).toFixed(1)} km away. Press Z for autopilot.`);
    });
    this.canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); this.g.waypoint = null; this.g.autopilot = false; });
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = Math.min(8, Math.max(1, this.zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
    }, { passive: false });
  }

  get isOpen() {
    return !this.el.classList.contains('hidden');
  }

  toggle() {
    this.el.classList.toggle('hidden');
    if (this.isOpen) {
      if (!this.base) this.base = this.renderBase();
      this.follow = true;
    }
  }

  private renderBase() {
    const c = document.createElement('canvas');
    c.width = c.height = RES;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(RES, RES);
    const w = this.g.world;
    for (let j = 0; j < RES; j++) {
      for (let i = 0; i < RES; i++) {
        const x = ((i + 0.5) / RES) * 2 * WORLD_HALF - WORLD_HALF;
        const z = ((j + 0.5) / RES) * 2 * WORLD_HALF - WORLD_HALF;
        const h = w.heightAt(x, z);
        let r: number, gg: number, b: number;
        if (h > 0) {
          // Land: parchment → olive with height.
          const t = smoothstep(0, 150, h);
          r = 222 - t * 70; gg = 205 - t * 50; b = 160 - t * 60;
        } else {
          // Sea: classic chart blues, pale over shallows.
          const t = smoothstep(0, 1, Math.log10(1 - h) / 3.2);
          r = 205 - t * 150; gg = 228 - t * 130; b = 240 - t * 90;
          if (h > -12) { r += 15; gg += 10; }
        }
        const o = (j * RES + i) * 4;
        img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = b; img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  private view() {
    const W = this.canvas.width, H = this.canvas.height;
    const size = Math.min(W, H) * 0.95 * this.zoom;
    return { W, H, size, scale: size / (WORLD_HALF * 2) };
  }

  private toScreen(x: number, z: number) {
    const { W, H, scale } = this.view();
    return { x: W / 2 + (x - this.center.x) * scale, y: H / 2 + (z - this.center.z) * scale };
  }

  private toWorld(sx: number, sy: number) {
    const { W, H, scale } = this.view();
    const dpr = this.canvas.width / this.canvas.clientWidth;
    return { x: (sx * dpr - W / 2) / scale + this.center.x, z: (sy * dpr - H / 2) / scale + this.center.z };
  }

  draw() {
    const g = this.g;
    const dpr = Math.min(window.devicePixelRatio, 2);
    const cw = Math.round(this.canvas.clientWidth * dpr), ch = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; }
    const bp = g.boat.body.position;
    if (this.follow) this.center = this.zoom > 1 ? { x: bp.x, z: bp.z } : { x: 0, z: 0 };
    const c = this.canvas.getContext('2d')!;
    const { size } = this.view();
    c.fillStyle = '#0b1b2a';
    c.fillRect(0, 0, cw, ch);
    const tl = this.toScreen(-WORLD_HALF, -WORLD_HALF);
    c.imageSmoothingEnabled = true;
    c.drawImage(this.base!, tl.x, tl.y, size, size);

    // Grid every 5 km.
    c.strokeStyle = 'rgba(40,70,100,0.25)';
    c.lineWidth = 1;
    for (let k = -WORLD_HALF; k <= WORLD_HALF; k += 5000) {
      const a = this.toScreen(k, -WORLD_HALF), b = this.toScreen(k, WORLD_HALF);
      c.beginPath(); c.moveTo(a.x, a.y); c.lineTo(b.x, b.y); c.stroke();
      const d = this.toScreen(-WORLD_HALF, k), e = this.toScreen(WORLD_HALF, k);
      c.beginPath(); c.moveTo(d.x, d.y); c.lineTo(e.x, e.y); c.stroke();
    }

    const fs = Math.round(13 * dpr);
    c.font = `${fs}px Georgia, serif`;
    c.textAlign = 'center';
    // Wild islands (named, italic).
    c.fillStyle = 'rgba(70,60,40,0.85)';
    c.font = `italic ${Math.round(11 * dpr)}px Georgia, serif`;
    for (const isl of g.world.islands.slice(g.world.ports.length)) {
      if (isl.radius < 400 && this.zoom < 2) continue;
      const p = this.toScreen(isl.x, isl.z);
      c.fillText(isl.name, p.x, p.y + 3);
    }
    // Ports.
    c.font = `bold ${fs}px Georgia, serif`;
    for (const port of g.world.ports) {
      const p = this.toScreen(port.dockX, port.dockZ);
      c.fillStyle = port.id === g.player.homePort ? '#b3261e' : '#1b2b3a';
      c.beginPath(); c.arc(p.x, p.y, 5 * dpr, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#1b2b3a';
      c.fillText(port.name, p.x, p.y - 9 * dpr);
      const intel = g.player.intel[port.id];
      if (!intel) { c.font = `${Math.round(10 * dpr)}px system-ui`; c.fillText('unvisited', p.x, p.y + 16 * dpr); c.font = `bold ${fs}px Georgia, serif`; }
    }
    // Fleet.
    for (const n of g.fleet.npcs) {
      const p = this.toScreen(n.x, n.z);
      c.fillStyle = n.state === 'fishing' ? '#2c7a3a' : '#555';
      c.beginPath(); c.arc(p.x, p.y, 3 * dpr, 0, Math.PI * 2); c.fill();
      if (this.zoom >= 3) { c.font = `${Math.round(10 * dpr)}px system-ui`; c.fillText(n.name, p.x, p.y - 6 * dpr); }
    }
    // Your gear.
    for (const gear of g.player.gear) {
      const p = this.toScreen(gear.x, gear.z);
      c.fillStyle = gear.kind === 'pots' ? '#ff6a1a' : '#e0b000';
      c.fillRect(p.x - 3 * dpr, p.y - 3 * dpr, 6 * dpr, 6 * dpr);
    }
    // Waypoint + course line.
    const me = this.toScreen(bp.x, bp.z);
    if (g.waypoint) {
      const w = this.toScreen(g.waypoint.x, g.waypoint.z);
      c.strokeStyle = '#d4a000';
      c.setLineDash([8 * dpr, 6 * dpr]);
      c.lineWidth = 2 * dpr;
      c.beginPath(); c.moveTo(me.x, me.y); c.lineTo(w.x, w.y); c.stroke();
      c.setLineDash([]);
      c.fillStyle = '#ffd34d';
      c.beginPath(); c.arc(w.x, w.y, 6 * dpr, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#000'; c.lineWidth = 1; c.stroke();
    }
    // You.
    const h = g.boat.heading;
    c.save();
    c.translate(me.x, me.y);
    c.rotate(Math.atan2(Math.sin(h), -Math.cos(h)));
    c.fillStyle = '#ff3b2f';
    c.strokeStyle = '#fff';
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, -11 * dpr); c.lineTo(7 * dpr, 8 * dpr); c.lineTo(0, 4 * dpr); c.lineTo(-7 * dpr, 8 * dpr); c.closePath();
    c.fill(); c.stroke();
    c.restore();
    // Compass rose + scale.
    c.fillStyle = '#e8eef3';
    c.font = `bold ${fs}px Georgia, serif`;
    c.fillText('N ↑', cw - 40 * dpr, 30 * dpr);
  }
}
