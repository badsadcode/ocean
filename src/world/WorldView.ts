// three.js representation of the World: island terrain, trees, harbours.

import * as THREE from 'three';
import { rng, smoothstep } from '../core/math';
import { PIER_LENGTH, type Island, type World } from './WorldData';

const SAND = new THREE.Color('#d8c59a');
const WET_SAND = new THREE.Color('#8f7f5e');
const GRASS = new THREE.Color('#5d7a3a');
const DARK_GRASS = new THREE.Color('#3f5a2c');
const ROCK = new THREE.Color('#6f6a63');
const SNOW = new THREE.Color('#eef2f4');
const SEABED = new THREE.Color('#3d4a45');

export class WorldView {
  readonly group = new THREE.Group();
  private lampMaterial = new THREE.MeshStandardMaterial({ color: 0xffe9a8, emissive: 0xffd27a, emissiveIntensity: 0 });
  private windowMaterial: THREE.MeshStandardMaterial;

  constructor(private world: World) {
    const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
    for (const isl of world.islands) this.group.add(this.buildIsland(isl, terrainMat));
    this.windowMaterial = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffb860, emissiveIntensity: 0 });
    this.buildTrees();
    this.buildHarbours();
  }

  private buildIsland(isl: Island, mat: THREE.Material) {
    const size = isl.radius * 2 * 1.45;
    const segs = Math.round(THREE.MathUtils.clamp(isl.radius / 7, 64, 256));
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + isl.x, z = pos.getZ(i) + isl.z;
      let h = this.world.heightAt(x, z);
      h = Math.max(h, -60); // nobody sees deeper; keeps the mesh compact
      pos.setY(i, h);
      // Colour by height; slope handled after normals are known.
      if (h < -1) c.copy(SEABED).lerp(WET_SAND, smoothstep(-25, -1, h));
      else if (h < 3.5) c.copy(WET_SAND).lerp(SAND, smoothstep(-1, 1, h));
      else {
        const g = smoothstep(3.5, 9, h);
        c.copy(SAND).lerp(GRASS, g).lerp(DARK_GRASS, smoothstep(20, isl.peak * 0.7, h) * 0.8);
        c.lerp(ROCK, smoothstep(isl.peak * 0.75, isl.peak * 1.0, h));
        // Snow caps only on the tall northern peaks.
        if (h > 140 && z < -9000) c.lerp(SNOW, smoothstep(140, 200, h));
      }
      colors.set([c.r, c.g, c.b], i * 3);
    }
    geo.computeVertexNormals();
    const nrm = geo.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const h = pos.getY(i);
      const steep = 1 - nrm.getY(i);
      if (h > 2 && steep > 0.25) {
        c.setRGB(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]).lerp(ROCK, smoothstep(0.25, 0.5, steep));
        colors.set([c.r, c.g, c.b], i * 3);
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(isl.x, 0, isl.z);
    mesh.receiveShadow = true;
    return mesh;
  }

  private buildTrees() {
    const r = rng(4242);
    const pine: THREE.Matrix4[] = [];
    const leafy: THREE.Matrix4[] = [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    for (const isl of this.world.islands) {
      const count = Math.floor(isl.radius * isl.radius * 0.0009);
      for (let i = 0; i < count; i++) {
        const a = r.range(0, Math.PI * 2), d = Math.sqrt(r.next()) * isl.radius * 1.1;
        const x = isl.x + Math.cos(a) * d, z = isl.z + Math.sin(a) * d;
        const h = this.world.heightAt(x, z);
        if (h < 5 || h > isl.peak * 0.8) continue;
        // Gentle slopes only.
        const slope = Math.abs(this.world.heightAt(x + 4, z) - h) + Math.abs(this.world.heightAt(x, z + 4) - h);
        if (slope > 5) continue;
        const scale = r.range(0.7, 1.4);
        p.set(x, h - 0.5, z);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r.range(0, 6.28));
        s.set(scale, scale * r.range(0.8, 1.3), scale);
        m.compose(p, q, s);
        (this.world.warmth(x, z) < 0.55 ? pine : leafy).push(m.clone());
      }
    }
    const pineGeo = mergeTree(new THREE.ConeGeometry(2.6, 9, 7).translate(0, 7, 0), 0x2f4a2a);
    const leafGeo = mergeTree(new THREE.IcosahedronGeometry(3.4, 0).translate(0, 6.5, 0), 0x4f7a34);
    for (const [geo, list] of [[pineGeo, pine], [leafGeo, leafy]] as const) {
      const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true }), list.length);
      list.forEach((mm, i) => mesh.setMatrixAt(i, mm));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  private buildHarbours() {
    const r = rng(777);
    const houseMats: THREE.Matrix4[] = [], roofMats: THREE.Matrix4[] = [], houseCols: THREE.Color[] = [], roofCols: THREE.Color[] = [];
    const wood = new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 0.9 });
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const wallPalette = ['#e8e1d3', '#d9c9a7', '#b44b3a', '#3f5e7a', '#f2f0ea', '#c9a46a', '#6f8f7a'];
    const roofPalette = ['#5a3b2e', '#3b3f46', '#7a2e26', '#4a5560'];

    for (const port of this.world.ports) {
      const head = port.dockHeading;
      const dx = Math.cos(head), dz = Math.sin(head);
      // --- pier: deck + piles ---------------------------------------------------
      const pierLen = PIER_LENGTH + 20;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(pierLen, 0.4, 5), wood);
      const midX = port.shoreX + dx * (pierLen / 2 - 15), midZ = port.shoreZ + dz * (pierLen / 2 - 15);
      deck.position.set(midX, 1.6, midZ);
      deck.rotation.y = -head;
      deck.castShadow = deck.receiveShadow = true;
      this.group.add(deck);
      const pileGeo = new THREE.CylinderGeometry(0.25, 0.25, 14, 6);
      for (let t = -15; t < pierLen - 15; t += 6) {
        for (const side of [-2.2, 2.2]) {
          const pile = new THREE.Mesh(pileGeo, wood);
          pile.position.set(port.shoreX + dx * t - dz * side, -4.5, port.shoreZ + dz * t + dx * side);
          this.group.add(pile);
        }
      }
      // A T-head at the end so bigger boats have somewhere to lean.
      const tHead = new THREE.Mesh(new THREE.BoxGeometry(5, 0.4, 24), wood);
      tHead.position.set(port.shoreX + dx * (pierLen - 17), 1.6, port.shoreZ + dz * (pierLen - 17));
      tHead.rotation.y = -head;
      tHead.castShadow = tHead.receiveShadow = true;
      this.group.add(tHead);

      // --- houses on the land behind the pier ------------------------------------
      const n = { outpost: 4, village: 12, town: 22, city: 40 }[port.size];
      let placed = 0, tries = 0;
      while (placed < n && tries++ < n * 30) {
        const back = r.range(20, 60 + n * 6), side = r.range(-1, 1) * (40 + n * 5);
        const x = port.shoreX - dx * back - dz * side, z = port.shoreZ - dz * back + dx * side;
        const h = this.world.heightAt(x, z);
        if (h < 1.5 || h > 40) continue;
        const slope = Math.abs(this.world.heightAt(x + 6, z) - h) + Math.abs(this.world.heightAt(x, z + 6) - h);
        if (slope > 3.5) continue;
        const w = r.range(5, 9), d = r.range(5, 8), hh = r.range(3.5, port.size === 'city' ? 12 : 6);
        q.setFromAxisAngle(up, -head + (r.next() < 0.5 ? 0 : Math.PI / 2) + r.range(-0.1, 0.1));
        m.compose(new THREE.Vector3(x, h + hh / 2 - 0.5, z), q, new THREE.Vector3(w, hh, d));
        houseMats.push(m.clone());
        houseCols.push(new THREE.Color(r.pick(wallPalette)));
        m.compose(new THREE.Vector3(x, h + hh - 0.5 + 1.6, z), q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(up, Math.PI / 4)), new THREE.Vector3(w * 0.78, 3.2, d * 0.78));
        roofMats.push(m.clone());
        roofCols.push(new THREE.Color(r.pick(roofPalette)));
        placed++;
      }

      // --- lighthouse on the pier head --------------------------------------------
      // Lighthouse ashore, on the opposite side of the pier root from the berth.
      let lx = port.shoreX, lz = port.shoreZ;
      for (let back = 6; back < 80; back += 4) {
        lx = port.shoreX - dx * back + dz * 16;
        lz = port.shoreZ - dz * back - dx * 16;
        if (this.world.heightAt(lx, lz) > 1.2) break;
      }
      const ly = Math.max(0, this.world.heightAt(lx, lz));
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 2, 16, 12), new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.6 }));
      tower.position.set(lx, ly + 9.5, lz);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(1.62, 1.75, 3, 12), new THREE.MeshStandardMaterial({ color: 0xb3261e }));
      band.position.set(lx, ly + 10, lz);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(1.3, 12, 8), this.lampMaterial);
      lamp.position.set(lx, ly + 18.6, lz);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3, 2, 12), new THREE.MeshStandardMaterial({ color: 0x55504a }));
      base.position.set(lx, ly + 1.5, lz);
      for (const o of [tower, band, lamp, base]) { o.castShadow = true; this.group.add(o); }
    }

    const box = new THREE.BoxGeometry(1, 1, 1);
    const roof = new THREE.ConeGeometry(0.75, 1, 4);
    const houses = new THREE.InstancedMesh(box, new THREE.MeshStandardMaterial({ roughness: 0.85 }), houseMats.length);
    const roofs = new THREE.InstancedMesh(roof, new THREE.MeshStandardMaterial({ roughness: 0.8, flatShading: true }), roofMats.length);
    houseMats.forEach((mm, i) => { houses.setMatrixAt(i, mm); houses.setColorAt(i, houseCols[i]); });
    roofMats.forEach((mm, i) => { roofs.setMatrixAt(i, mm); roofs.setColorAt(i, roofCols[i]); });
    houses.castShadow = roofs.castShadow = true;
    houses.receiveShadow = true;
    this.group.add(houses, roofs);

    // Glowing windows: a thin emissive slab on each house face, lit at night.
    const win = new THREE.InstancedMesh(new THREE.BoxGeometry(1.02, 0.22, 1.02), this.windowMaterial, houseMats.length);
    const tmp = new THREE.Matrix4(), off = new THREE.Matrix4().makeTranslation(0, 0.05, 0);
    houseMats.forEach((mm, i) => win.setMatrixAt(i, tmp.copy(mm).multiply(off)));
    this.group.add(win);
  }

  /** 0 = day, 1 = night. Lamps and windows glow after dark. */
  setNight(night: number) {
    this.lampMaterial.emissiveIntensity = 0.3 + night * 6;
    this.windowMaterial.emissiveIntensity = night * 1.8;
  }
}

function mergeTree(crown: THREE.BufferGeometry, crownColor: number) {
  const trunk = new THREE.CylinderGeometry(0.35, 0.5, 4, 5).translate(0, 2, 0);
  const parts = [trunk.toNonIndexed(), crown.index ? crown.toNonIndexed() : crown];
  const cols = [new THREE.Color(0x4a3524), new THREE.Color(crownColor)];
  const positions: number[] = [], normals: number[] = [], colors: number[] = [];
  parts.forEach((g, gi) => {
    const p = g.attributes.position.array, n = g.attributes.normal.array;
    for (let i = 0; i < p.length; i += 3) {
      positions.push(p[i], p[i + 1], p[i + 2]);
      normals.push(n[i], n[i + 1], n[i + 2]);
      colors.push(cols[gi].r, cols[gi].g, cols[gi].b);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return g;
}
