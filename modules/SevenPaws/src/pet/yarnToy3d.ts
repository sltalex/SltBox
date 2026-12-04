import * as THREE from 'three';
import type { yarnPlayPose } from './socialGesture';

/** Geometry stays in the scene so the engine's normal disposal owns every GPU resource. */
export class YarnToy3D {
  readonly root = new THREE.Group();
  private readonly ball = new THREE.Group();
  constructor(scene: THREE.Scene) {
    this.root.name = 'box-yarn-toy'; this.root.visible = false;
    this.ball.add(new THREE.Mesh(new THREE.SphereGeometry(.18, 24, 16),
      new THREE.MeshBasicMaterial({ color: '#ce547d' })));
    const strand = new THREE.MeshBasicMaterial({ color: '#ffb2c9' });
    const ring = new THREE.TorusGeometry(.173, .009, 5, 48);
    for (let i = 0; i < 9; i++) {
      const winding = new THREE.Mesh(ring, strand);
      winding.rotation.set(i * .49, i * .73, i * .31);
      this.ball.add(winding);
    }
    const tail = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-.06, -.15, .06), new THREE.Vector3(-.25, -.17, .12),
      new THREE.Vector3(-.4, -.17, .04), new THREE.Vector3(-.5, -.17, .16),
      new THREE.Vector3(-.61, -.17, .11),
    ]);
    this.root.add(this.ball, new THREE.Mesh(new THREE.TubeGeometry(tail, 24, .012, 5, false), strand));
    scene.add(this.root);
  }
  update(pose: ReturnType<typeof yarnPlayPose>, origin: THREE.Vector3) {
    this.root.visible = !!pose;
    if (!pose) return;
    this.root.position.set(origin.x + pose.x, origin.y + pose.y, origin.z + pose.z);
    this.root.scale.setScalar(Math.max(.01, pose.envelope));
    this.ball.rotation.z = pose.roll;
    this.ball.rotation.x = pose.roll * .25;
  }
  clear() { this.root.visible = false; }
}
