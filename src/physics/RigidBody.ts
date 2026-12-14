// Minimal 6-DOF rigid body with semi-implicit Euler integration.
// Forces are accumulated in world space via applyForceAt(), then step().

import * as THREE from 'three';

export class RigidBody {
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  readonly quaternion = new THREE.Quaternion();
  readonly angularVelocity = new THREE.Vector3();

  mass = 1;
  /** Diagonal inertia in body space. */
  readonly inertia = new THREE.Vector3(1, 1, 1);

  private force = new THREE.Vector3();
  private torque = new THREE.Vector3();
  private qInv = new THREE.Quaternion();
  private wb = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private dq = new THREE.Quaternion();

  /** Box inertia for a solid of given mass and dimensions (x, y, z). */
  setBoxInertia(mass: number, sx: number, sy: number, sz: number) {
    this.mass = mass;
    this.inertia.set(
      (mass / 12) * (sy * sy + sz * sz),
      (mass / 12) * (sx * sx + sz * sz),
      (mass / 12) * (sx * sx + sy * sy),
    );
  }

  /** World-space position of a body-local point. */
  localToWorld(local: THREE.Vector3, out: THREE.Vector3) {
    return out.copy(local).applyQuaternion(this.quaternion).add(this.position);
  }

  /** Velocity of a world-space point attached to the body. */
  pointVelocity(world: THREE.Vector3, out: THREE.Vector3) {
    this.tmp.subVectors(world, this.position);
    return out.crossVectors(this.angularVelocity, this.tmp).add(this.velocity);
  }

  applyForce(f: THREE.Vector3) {
    this.force.add(f);
  }

  applyForceAt(f: THREE.Vector3, worldPoint: THREE.Vector3) {
    this.force.add(f);
    this.tmp.subVectors(worldPoint, this.position);
    this.torque.add(this.tmp2.crossVectors(this.tmp, f));
  }

  applyTorque(t: THREE.Vector3) {
    this.torque.add(t);
  }

  step(dt: number, gravity = 9.81) {
    // Linear
    this.velocity.addScaledVector(this.force, dt / this.mass);
    this.velocity.y -= gravity * dt;
    this.position.addScaledVector(this.velocity, dt);

    // Angular: work in body space where the inertia tensor is diagonal.
    const inv = this.qInv.copy(this.quaternion).invert();
    const tb = this.tmp.copy(this.torque).applyQuaternion(inv);
    const wb = this.wb.copy(this.angularVelocity).applyQuaternion(inv);
    // Gyroscopic term: τ − ω × (Iω)
    const Iw = this.tmp2.set(wb.x * this.inertia.x, wb.y * this.inertia.y, wb.z * this.inertia.z);
    tb.sub(Iw.crossVectors(wb, Iw));
    wb.x += (tb.x / this.inertia.x) * dt;
    wb.y += (tb.y / this.inertia.y) * dt;
    wb.z += (tb.z / this.inertia.z) * dt;
    this.angularVelocity.copy(wb.applyQuaternion(this.quaternion));

    // q += ½ ω q dt
    const w = this.angularVelocity;
    this.dq.set(w.x * dt * 0.5, w.y * dt * 0.5, w.z * dt * 0.5, 0).multiply(this.quaternion);
    this.quaternion.x += this.dq.x;
    this.quaternion.y += this.dq.y;
    this.quaternion.z += this.dq.z;
    this.quaternion.w += this.dq.w;
    this.quaternion.normalize();

    this.force.set(0, 0, 0);
    this.torque.set(0, 0, 0);
  }
}
