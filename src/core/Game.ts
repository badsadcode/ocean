// Game: owns every system and runs the frame loop.
//
// Time has three clocks:
//   real dt        — wall-clock seconds this frame (rendering, UI)
//   sim dt         — real dt × time-warp (physics, waves, particles)
//   game hours     — sim dt × TIME_SCALE / 3600 (economy, weather, spoilage)

import * as THREE from 'three';
import { clamp, wrapAngle } from './math';
import { ChaseCamera, Input } from './Controls';
import { WaveModel } from '../ocean/WaveModel';
import { Ocean } from '../ocean/Ocean';
import { SkySystem } from '../env/SkySystem';
import { Weather, PATTERNS } from '../env/Weather';
import { World, type PortDef } from '../world/WorldData';
import { WorldView } from '../world/WorldView';
import { Boat } from '../boat/Boat';
import { BoatMesh } from '../boat/BoatMesh';
import { Effects } from '../boat/Effects';
import { NpcFleet, avoidTerrain } from '../boat/NpcFleet';
import { Player } from '../economy/Player';
import { Economy, COMMODITIES } from '../economy/Market';
import { FishPopulation } from '../fishing/FishPopulation';
import { Fishing, type FishingContext } from '../fishing/Fishing';
import { GearView } from '../fishing/GearView';
import { SPECIES } from '../fishing/Species';
import { Hud } from '../ui/Hud';
import { PortMenu } from '../ui/PortMenu';
import { MapView } from '../ui/MapView';
import { SoundScape } from './Audio';
import { Crew } from '../crew/Crew';
import { CAT_LUCK, ShipCat } from '../crew/ShipCat';

/** Game seconds per real second. A full day lasts 48 real minutes. */
export const TIME_SCALE = 30;
const PHYS_DT = 1 / 60;
const SAVE_KEY = 'bad-ideas-ocean-save-v1';
export const WARPS = [1, 2, 4, 8];

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 1, 0.3, 60000);
  readonly input: Input;
  readonly chase: ChaseCamera;

  readonly world = new World();
  readonly waves = new WaveModel();
  readonly weather = new Weather();
  readonly sky: SkySystem;
  readonly ocean: Ocean;
  readonly worldView: WorldView;
  readonly effects: Effects;

  readonly player = new Player();
  readonly economy: Economy;
  readonly pop: FishPopulation;
  readonly fishing: Fishing;
  readonly gearView: GearView;
  readonly fleet: NpcFleet;

  boat!: Boat;
  boatMesh!: BoatMesh;

  /** Absolute game time in hours since the start (Day 1, 00:00). */
  gameHours = 6.5;
  physTime = 0;
  realTime = 0;
  warpIndex = 0;
  docked: PortDef | null = null;
  waypoint: { x: number; z: number } | null = null;
  autopilot = false;

  readonly hud: Hud;
  readonly portMenu: PortMenu;
  readonly mapView: MapView;
  readonly sound = new SoundScape();
  readonly crew: Crew;
  readonly cat: ShipCat;
  private sinkTime = 0;

  private last = performance.now();
  private saveTimer = 60;
  private beachedTime = 0;
  private fpsAcc = 0;
  private fpsFrames = 0;
  fps = 60;

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.9;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.input = new Input(this.renderer.domElement);
    this.chase = new ChaseCamera(this.camera);
    this.sky = new SkySystem(this.scene);
    this.ocean = new Ocean(this.waves, this.sky.envTarget.texture);
    this.scene.add(this.ocean.mesh);
    this.worldView = new WorldView(this.world);
    this.scene.add(this.worldView.group);
    this.effects = new Effects(this.waves);
    this.scene.add(this.effects.group);

    this.economy = new Economy(this.world.ports);
    this.pop = new FishPopulation(this.world);
    this.fishing = new Fishing(this.pop, this.player);
    this.gearView = new GearView(this.waves);
    this.scene.add(this.gearView.group);
    this.fleet = new NpcFleet(this.world, this.pop, this.economy, this.waves);
    this.scene.add(this.fleet.group);

    this.hud = new Hud(this);
    this.portMenu = new PortMenu(this);
    this.mapView = new MapView(this);
    this.crew = new Crew(this);
    this.cat = new ShipCat(this);

    if (!this.load()) {
      this.spawnBoat();
      const home = this.world.port(this.player.homePort);
      this.mooreAt(home);
      this.hud.toast('Welcome to Saltmarrow, skipper. Press H for help. Cast off with W.', 'info', 9);
    }

    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  get timeScale() {
    return WARPS[this.warpIndex];
  }
  get hourOfDay() {
    return ((this.gameHours % 24) + 24) % 24;
  }
  get day() {
    return Math.floor(this.gameHours / 24) + 1;
  }

  /** (Re)build the player's boat, e.g. after buying a new one. */
  spawnBoat() {
    const old = this.boat;
    if (this.boatMesh) this.scene.remove(this.boatMesh.group);
    this.boat = new Boat(this.player.boat);
    this.boatMesh = new BoatMesh(this.player.boat);
    this.scene.add(this.boatMesh.group);
    this.crew?.reset();
    if (old) {
      this.boat.body.position.copy(old.body.position);
      this.boat.body.quaternion.copy(old.body.quaternion);
    }
    this.syncPayload();
  }

  syncPayload() {
    this.boat.payload = this.player.payloadKg();
    this.boat.updateMass();
  }

  /** Where a boat ties up at a port, and the heading it points (out to sea). */
  mooring(port: PortDef) {
    const dx = Math.cos(port.dockHeading), dz = Math.sin(port.dockHeading);
    const off = this.player.boat.beam / 2 + 3.5;
    // Alongside the pier, far enough inshore to clear the T-head.
    const back = 5 + this.player.boat.length / 2;
    return {
      x: port.dockX - dx * back - dz * off,
      z: port.dockZ - dz * back + dx * off,
      heading: Math.atan2(dx, dz),
    };
  }

  mooreAt(port: PortDef) {
    const m = this.mooring(port);
    this.boat.placeAt(m.x, m.z, m.heading, this.waves);
    this.chase.reset();
    this.dock(port);
  }

  dock(port: PortDef) {
    this.docked = port;
    this.autopilot = false;
    if (this.crew.mode !== 'helm') this.crew.takeHelm();
    this.boat.throttle = 0;
    this.warpIndex = 0;
    this.msg(this.fishing.forceHaul());
    this.fishing.rod.state = 'idle';
    this.recordIntel(port);
    this.player.stats.tripCount++;
    this.portMenu.open(port);
    this.save();
  }

  undock() {
    this.docked = null;
    this.portMenu.close();
  }

  recordIntel(port: PortDef) {
    const fish: Record<string, number> = {};
    for (const sp of SPECIES) fish[sp.id] = this.economy.fishPrice(port.id, sp.id);
    const goods: Record<string, { buy: number; sell: number }> = {};
    for (const c of COMMODITIES) goods[c.id] = { buy: this.economy.buyPrice(port.id, c.id), sell: this.economy.sellPrice(port.id, c.id) };
    this.player.intel[port.id] = { hour: this.gameHours, fish, goods };
  }

  ctx(): FishingContext {
    const p = this.boat.body.position;
    return { x: p.x, z: p.z, speed: Math.abs(this.boat.speed), hour: this.hourOfDay, depth: this.world.depthAt(p.x, p.z) };
  }

  /** Nearest port the player could tie up at right now. */
  dockable(): PortDef | null {
    const p = this.boat.body.position;
    const { port, dist } = this.world.nearestPort(p.x, p.z);
    return dist < 70 + this.player.boat.length && Math.abs(this.boat.speed) < 3 ? port : null;
  }

  /** Emergency tow to the nearest port, for a price. */
  rescue(reason: string) {
    const p = this.boat.body.position;
    const { port, dist } = this.world.nearestPort(p.x, p.z);
    const fee = Math.round(250 + dist * 0.12 + this.player.boat.length * 20);
    this.player.money -= fee;
    this.player.fuel = Math.max(this.player.fuel, this.player.boat.fuelTank * 0.1);
    this.gameHours += 2 + dist / 4000;
    this.fishing.loseNet();
    this.mooreAt(port);
    this.hud.toast(`${reason} Towed to ${port.name}. Fee: $${fee.toLocaleString()}.`, 'warn', 10);
  }

  private resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.effects.setViewport(h * this.renderer.getPixelRatio(), this.camera.fov);
  }

  // ------------------------------------------------------------------ input
  private handleInput(dt: number) {
    const inp = this.input;
    const b = this.boat;
    const menuOpen = this.portMenu.isOpen || this.mapView.isOpen;
    inp.blocked = this.portMenu.isOpen;

    if (inp.wasPressedRaw('m')) this.mapView.toggle();
    if (inp.wasPressedRaw('escape')) {
      if (this.mapView.isOpen) this.mapView.toggle();
      else if (this.portMenu.isOpen) this.undock();
      else this.hud.toggleHelp(false);
    }
    if (inp.wasPressed('h')) this.hud.toggleHelp();
    if (inp.wasPressedRaw('k')) { this.sound.setMuted(!this.sound.muted); this.msg(this.sound.muted ? 'Sound off.' : 'Sound on.'); }
    if (menuOpen) return;

    const atHelm = this.crew.mode === 'helm';
    if (!atHelm) {
      // On foot: the crew controller owns WASD/E. The boat holds her throttle & course.
    } else if (!this.docked) {
      // Engine telegraph: W/S nudge throttle, X = all stop.
      if (inp.isDown('w', 'arrowup')) { b.throttle = Math.min(1, b.throttle + dt * 0.6); this.autopilot = false; }
      if (inp.isDown('s', 'arrowdown')) { b.throttle = Math.max(-0.4, b.throttle - dt * 0.6); this.autopilot = false; }
      if (inp.wasPressed('x')) { b.throttle = 0; this.autopilot = false; }
      let steer = 0;
      if (inp.isDown('a', 'arrowleft')) steer -= 1;
      if (inp.isDown('d', 'arrowright')) steer += 1;
      if (steer !== 0) { b.rudder = clamp(b.rudder + steer * dt * 2.2, -1, 1); this.autopilot = false; }
      else if (!this.autopilot) b.rudder *= Math.exp(-dt * 3);
    } else if (inp.isDown('w', 'arrowup')) {
      this.undock();
      b.throttle = 0.3;
    }

    const ctx = this.ctx();
    if (inp.wasPressed('f')) {
      this.msg(this.fishing.toggleRod(ctx));
      if (this.fishing.rod.state === 'cast' && this.crew.mode === 'walk') this.crew.character.gestureOnce('cast');
    }
    if (inp.wasPressed(' ')) this.msg(this.fishing.setReel(true));
    if (inp.wasReleased(' ')) this.fishing.setReel(false);
    // Skipper's shortcuts from the helm (on foot, walk to the machines instead).
    if (atHelm) {
      if (inp.wasPressed('n')) this.msg(this.fishing.toggleTrawl(ctx));
      if (inp.wasPressed('p')) this.msg(this.fishing.potsOrLine('pots', ctx));
      if (inp.wasPressed('l')) this.msg(this.fishing.potsOrLine('longline', ctx));
      if (inp.wasPressed('q')) this.sound.horn(this.player.boat.length);
      // E ties up when a harbour is in reach, otherwise leaves the helm; G always leaves it.
      if (inp.wasPressed('g') && !this.docked) this.crew.standUp();
      else if (inp.wasPressed('e') && !this.docked) {
        const port = this.dockable();
        if (port) this.dock(port);
        else this.crew.standUp();
      }
    }
    if (inp.wasPressed('z')) {
      if (!this.waypoint) this.msg('Set a waypoint on the map first (M, then click).');
      else { this.autopilot = !this.autopilot; this.msg(this.autopilot ? 'Autopilot engaged.' : 'Autopilot off.'); }
    }
    if (inp.wasPressed('t')) {
      this.warpIndex = (this.warpIndex + 1) % WARPS.length;
      this.msg(`Time ×${this.timeScale}`);
    }
    if (inp.wasPressed('r') && (this.player.fuel <= 0 || this.player.damage > 70)) this.rescue('You radioed for help.');
  }

  private msg(m: string | null) {
    if (m) this.hud.toast(m);
  }

  // ------------------------------------------------------------------ frame
  private frame() {
    const now = performance.now();
    const rawDt = (now - this.last) / 1000;
    const dt = Math.min(rawDt, 0.05);
    this.last = now;
    this.realTime += dt;
    this.fpsAcc += rawDt;
    this.fpsFrames++;
    if (this.fpsAcc > 1) { this.fps = this.fpsFrames / this.fpsAcc; this.fpsAcc = 0; this.fpsFrames = 0; }

    this.handleInput(dt);

    // Warp is only allowed when nothing needs the player's reflexes.
    if (this.warpIndex > 0 && (this.fishing.rod.state !== 'idle' || this.docked || this.crew.mode === 'overboard')) this.warpIndex = 0;
    const simDt = dt * this.timeScale;
    const hours = (simDt * TIME_SCALE) / 3600;
    this.gameHours += hours;
    this.physTime += simDt;

    if (this.weather.update(hours)) {
      const p = PATTERNS[this.weather.current];
      this.hud.toast(`Weather: ${p.label.toLowerCase()} setting in.`, p.storm > 0.5 ? 'warn' : 'info');
    }
    this.waves.setSeaState(this.weather.seaState());
    this.waves.setTime(this.physTime);

    this.simulatePlayer(simDt, hours);

    for (const n of this.economy.update(hours)) this.hud.toast(n, 'news', 8);
    this.pop.update(hours);
    const { iced } = this.player.update(hours);
    this.hud.iced = iced;
    const bp = this.boat.body.position;
    this.fleet.update(simDt, hours, this.hourOfDay, bp, this.world, this.sky.night);

    // --- visuals ---------------------------------------------------------------
    this.boatMesh.group.position.copy(bp);
    this.boatMesh.group.quaternion.copy(this.boat.body.quaternion);
    this.crew.update(dt);
    this.crew.work(dt, hours);
    this.cat.update(dt, hours);
    this.fishing.luck = this.cat.lucky ? CAT_LUCK : 1;
    const tr = this.fishing.trawl;
    this.boatMesh.update(dt, {
      rudder: this.boat.rudder,
      winchSpeed: this.fishing.winchSpeed,
      bag: tr.state === 'hauling' ? tr.progress : null,
      bagFill: Math.min(1, this.fishing.netKg / this.fishing.netCapacity),
      hauler: this.crew.hauler,
      light: this.crew.light,
      pump: this.crew.using === 'pump' ? (this.realTime * 1.5) % 1 : null,
      table: Math.min(1, this.player.ungutted() / Math.max(200, this.player.boat.hold * 0.05)),
      night: this.sky.night,
    }, this.boat.body.quaternion);
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.boat.body.quaternion);
    const bowWet = Math.max(...this.boat.columns.slice(-3).map((c) => c.wet));
    this.effects.emitBoat(simDt, bp, fwd, this.boat.speed, this.player.boat.length, this.player.boat.beam, bowWet, this.boat.throttle);
    for (const n of this.fleet.npcs) {
      if (!n.mesh.group.visible || Math.hypot(n.x - bp.x, n.z - bp.z) > 1500) continue;
      const nf = new THREE.Vector3(Math.sin(n.heading), 0, Math.cos(n.heading));
      const wet = n.boat ? Math.max(...n.boat.columns.slice(-3).map((c) => c.wet)) : 0.2;
      this.effects.emitBoat(simDt, n.mesh.group.position, nf, n.speed, n.type.length, n.type.beam, wet, n.speed > 0.5 ? 0.6 : 0);
    }
    this.effects.update(simDt);
    const rodTip = this.crew.mode === 'walk' ? this.crew.character.rodTipWorld(new THREE.Vector3()) : undefined;
    this.gearView.update(this.player, this.fishing, this.boat, this.realTime, rodTip);

    if (this.crew.mode === 'helm') {
      this.camera.up.set(0, 1, 0);
      this.chase.update(dt, this.input, bp, this.boat.heading, this.player.boat.length, (x, z) => this.waves.heightAt(x, z), (x, z) => this.world.heightAt(x, z));
    } else this.crew.updateCamera(dt);
    this.sky.update(this.hourOfDay, this.weather.cloud, this.weather.storm, this.weather.windDir, this.realTime);
    this.sky.follow(this.renderer, this.camera, bp, dt);
    this.worldView.setNight(this.sky.night);
    this.ocean.update(this.camera, this.physTime);
    this.syncOceanLighting();

    this.hud.update(dt);
    this.sound.update(this.weather.windSpeed, this.waves.significantHeight, this.boat.throttle, this.boat.engineOn, this.player.boat.length);
    if (this.mapView.isOpen) this.mapView.draw();
    if (this.portMenu.isOpen) this.portMenu.tick(dt);

    this.saveTimer -= dt;
    if (this.saveTimer <= 0) { this.saveTimer = 90; this.save(); }

    this.renderer.render(this.scene, this.camera);
    this.input.endFrame();
  }

  private simulatePlayer(simDt: number, hours: number) {
    const b = this.boat;
    const p = this.player;
    const pos = b.body.position;

    if (this.autopilot && this.waypoint && !this.docked) {
      const dist = Math.hypot(this.waypoint.x - pos.x, this.waypoint.z - pos.z);
      if (dist < 60) {
        this.autopilot = false;
        b.throttle = 0;
        this.msg('Waypoint reached. Autopilot off.');
      } else {
        const desired = Math.atan2(this.waypoint.x - pos.x, this.waypoint.z - pos.z);
        const steer = avoidTerrain(this.world, pos.x, pos.z, desired, 60 + Math.abs(b.speed) * 18);
        b.rudder = clamp(-wrapAngle(steer - b.heading) * 2.5, -1, 1);
        b.throttle = clamp(dist / 300, 0.25, 0.85);
      }
    }

    // Fuel.
    b.engineOn = p.fuel > 0;
    p.fuel = Math.max(0, p.fuel - p.boat.burn * Math.pow(Math.abs(b.throttle), 1.5) * hours - (b.engineOn ? 0.3 * hours : 0));
    if (p.fuel <= 0 && b.engineOn) this.hud.toast('Out of fuel! The engine coughs and dies. Press R to radio for a tow.', 'warn', 10);

    this.syncPayload();
    b.extraDrag = this.fishing.trawlDrag(p.boat.thrust / (p.boat.topSpeed * p.boat.topSpeed));

    // Wind pushes on the topsides.
    const w = this.weather;
    const windF = 0.6 * 1.2 * w.windSpeed * w.windSpeed * p.boat.length * p.boat.hullDepth * 0.8;
    const windVec = new THREE.Vector3(Math.cos(w.windDir), 0, Math.sin(w.windDir)).multiplyScalar(windF);

    const steps = Math.max(1, Math.ceil(simDt / PHYS_DT));
    const h = simDt / steps;
    let impact = 0;
    for (let i = 0; i < steps; i++) {
      if (this.docked) this.applyMooring();
      b.body.applyForce(windVec);
      b.step(h, this.waves, this.world);
      impact = Math.max(impact, b.lastImpact);
    }
    if (impact > 1.2) {
      const dmg = (impact - 1.2) * 7;
      p.damage = Math.min(100, p.damage + dmg);
      this.hud.toast(`CRUNCH! Hull damage +${dmg.toFixed(0)}% (now ${p.damage.toFixed(0)}%).`, 'warn');
      this.hud.shake(Math.min(1, impact / 5));
    }
    // Hard aground (keel well above the water, sitting on land) for a while → rescue.
    if (this.world.heightAt(pos.x, pos.z) > pos.y - p.boat.hullDepth * 0.2) this.beachedTime += simDt;
    else this.beachedTime = 0;
    if (this.beachedTime > 6) {
      this.beachedTime = 0;
      this.rescue('Hard aground! The coastguard dragged you off.');
    }
    // --- Flooding: damage lets water in, pumps fight it, physics does the rest. ---
    const disp = b.maxDisplacement;
    const leak = Math.max(0, p.damage - 25) / 75 * disp * 0.5 * hours;
    const autoPump = b.engineOn ? disp * 0.1 * hours : 0;
    const cap = Math.max(0, disp * 1.08 - p.boat.mass - (p.payloadKg() - p.bilge));
    const before = p.bilge;
    p.bilge = clamp(p.bilge + leak - autoPump, 0, cap);
    if (before < disp * 0.05 && p.bilge >= disp * 0.05) this.hud.toast('Water over the floorboards! Get to the bilge pump (or the boatyard).', 'warn', 8);
    // Sunk = the deck has been under water for a few seconds.
    const deckMid = b.body.localToWorld(new THREE.Vector3(0, this.boatMesh.layout.deckY, 0), new THREE.Vector3());
    if (deckMid.y < this.waves.heightAt(deckMid.x, deckMid.z) - 0.4) this.sinkTime += simDt;
    else this.sinkTime = Math.max(0, this.sinkTime - simDt);
    if (this.sinkTime > 5) {
      this.sinkTime = 0;
      p.lots = [];
      p.goods = {};
      p.bilge = 0;
      p.damage = Math.min(p.damage, 60);
      this.crew.reset();
      this.rescue('She went down! You were plucked from the water; your catch and cargo were not.');
    }

    const msgs = this.fishing.update(simDt / this.timeScale, hours, this.timeScale, this.ctx());
    for (const m of msgs) this.hud.toast(m, m.startsWith('BITE') ? 'bite' : 'info');
  }

  /** Mooring lines: springs holding the boat alongside while docked. */
  private applyMooring() {
    if (!this.docked) return;
    const b = this.boat.body;
    const m = this.mooring(this.docked);
    const mass = b.mass;
    const f = new THREE.Vector3((m.x - b.position.x) * mass * 1.5 - b.velocity.x * mass * 2, 0, (m.z - b.position.z) * mass * 1.5 - b.velocity.z * mass * 2);
    b.applyForce(f);
    const err = wrapAngle(m.heading - this.boat.heading);
    b.applyTorque(new THREE.Vector3(0, (err * 2 - b.angularVelocity.y * 3) * b.inertia.y, 0));
  }

  private syncOceanLighting() {
    const u = this.ocean.material.uniforms;
    u.uSunDir.value.copy(this.sky.lightDir);
    u.uSunColor.value.copy(this.sky.lightColor);
    u.uFogColor.value.copy(this.sky.fogColor);
    u.uFogDensity.value = this.sky.fog.density;
    const night = this.sky.night;
    u.uEnvIntensity.value = 1 - this.weather.storm * 0.2;
    u.uDeepColor.value.setRGB(0.004 + 0.01 * (1 - night), 0.03 * (1 - night * 0.6), 0.06 * (1 - night * 0.5));
    // Storm seas are grey-green and murky.
    u.uDeepColor.value.lerp(new THREE.Color(0.02, 0.035, 0.035), this.weather.storm * 0.6);
  }

  // ------------------------------------------------------------- save/load
  save() {
    try {
      const b = this.boat.body;
      const data = {
        v: 1,
        gameHours: this.gameHours,
        player: this.player.serialize(),
        weather: this.weather.serialize(),
        economy: this.economy.serialize(),
        pop: this.pop.serialize(),
        npcs: this.fleet.serialize(),
        pos: { x: b.position.x, z: b.position.z, heading: this.boat.heading },
        docked: this.docked?.id ?? null,
        waypoint: this.waypoint,
      };
      localStorage.setItem(SAVE_KEY, JSON.stringify(data));
    } catch (e) {
      console.warn('save failed', e);
    }
  }

  private load(): boolean {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return false;
      const d = JSON.parse(raw);
      this.gameHours = d.gameHours;
      this.player.restore(d.player);
      this.weather.restore(d.weather);
      this.economy.restore(d.economy);
      this.pop.restore(d.pop);
      this.fleet.restore(d.npcs);
      this.waypoint = d.waypoint;
      this.spawnBoat();
      if (d.docked || this.world.heightAt(d.pos.x, d.pos.z) > -2) this.mooreAt(this.world.port(d.docked ?? this.player.homePort));
      else this.boat.placeAt(d.pos.x, d.pos.z, d.pos.heading, this.waves);
      this.hud.toast(`Welcome back, skipper. Day ${this.day}.`, 'info');
      return true;
    } catch (e) {
      console.warn('load failed, starting fresh', e);
      return false;
    }
  }

  resetSave() {
    try {
      localStorage.removeItem(SAVE_KEY);
    } catch {
      /* storage blocked (sandboxed page): nothing to clear */
    }
    location.reload();
  }
}
