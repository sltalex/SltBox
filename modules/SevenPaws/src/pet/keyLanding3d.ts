import * as THREE from 'three';

/** Reuses a bounded pool of the original golden landing glow, ring and eight sparks. */
export class KeyLanding3D {
  private readonly root = new THREE.Group();
  private readonly ringGeometry = new THREE.RingGeometry(0.078, 0.094, 32);
  private readonly glow = this.texture(false);
  private readonly star = this.texture(true);
  private readonly slots = Array.from({ length: 16 }, () => {
    const group = new THREE.Group(); group.visible = false; this.root.add(group);
    const core = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, depthTest: false, depthWrite: false }));
    const ring = new THREE.Mesh(this.ringGeometry, new THREE.MeshBasicMaterial({ color: '#f5ba56', transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2;
    const sparks = Array.from({ length: 8 }, (_, i) => {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.star, color: i % 2 ? '#fff2bf' : '#ffb232', depthTest: false, depthWrite: false }));
      group.add(sprite); return sprite;
    });
    group.add(core, ring);
    return { group, core, ring, sparks, at: -Infinity };
  });
  constructor(scene: THREE.Scene) { this.root.name = 'box-keyboard-impacts'; scene.add(this.root); }
  private texture(star: boolean) {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    if (star) {
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4, radius = i % 2 ? 8 : 28;
        const x = 32 + Math.cos(angle) * radius, y = 32 + Math.sin(angle) * radius;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath(); ctx.fillStyle = '#fff9df'; ctx.fill();
    } else {
      const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 31);
      gradient.addColorStop(0, '#fffff5'); gradient.addColorStop(0.2, '#fff6b7');
      gradient.addColorStop(0.5, 'rgba(255,178,53,.65)'); gradient.addColorStop(1, 'rgba(255,154,40,0)');
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, 64, 64);
    }
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }
  land(position: THREE.Vector3, now: number) {
    const slot = this.slots.find(s => !s.group.visible) ?? this.slots.reduce((a, b) => a.at < b.at ? a : b);
    slot.at = now; slot.group.visible = true; slot.group.position.copy(position); slot.group.position.y += 0.025;
  }
  update(now: number, reduced: boolean) {
    for (const slot of this.slots) {
      if (!slot.group.visible) continue;
      const u = (now - slot.at) / (reduced ? 0.150 : 0.520);
      if (u >= 1) { slot.group.visible = false; continue; }
      slot.core.scale.setScalar(reduced ? 0.18 : 0.28 + u * 0.12);
      slot.core.material.opacity = Math.max(0, 1 - u * (reduced ? 1 : 3.2));
      slot.ring.visible = !reduced; slot.ring.scale.setScalar(0.55 + (1 - (1 - u) ** 3) * 3.5);
      slot.ring.material.opacity = 0.85 * (1 - u) ** 2;
      slot.sparks.forEach((sprite, i) => {
        sprite.visible = !reduced;
        const angle = i * Math.PI / 4, spread = 1 - (1 - u) ** 2, travel = 0.055 + spread * (0.43 + i % 3 * 0.06);
        sprite.position.set(Math.cos(angle) * travel, 0.025 + spread * 0.18 - u * u * 0.2, Math.sin(angle) * travel * 0.35);
        sprite.scale.setScalar(0.075 * (1 - u * 0.6)); sprite.material.opacity = (1 - u) ** 1.4;
      });
    }
  }
  clear() { for (const slot of this.slots) slot.group.visible = false; }
  dispose() {
    this.root.removeFromParent();
    for (const slot of this.slots) { slot.core.material.dispose(); slot.ring.material.dispose(); for (const s of slot.sparks) s.material.dispose(); }
    this.ringGeometry.dispose(); this.glow.dispose(); this.star.dispose();
  }
}
