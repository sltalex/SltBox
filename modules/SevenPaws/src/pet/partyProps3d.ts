import * as THREE from 'three';
import type { KuroCatEngine3D } from '../../vendor/kurocat/src/catEngine3d';
import type { PartyProp } from '../partyInteractions';

// Geometry, colors and textures adapted from KuroCat 5.2.6 guestCompanionStage.

function createStudioPropMaterial(opts: {
  color?: string;
  map?: THREE.Texture;
  spec?: number;
  rim?: number;
  side?: THREE.Side;
}): THREE.ShaderMaterial {
  const hasMap = Boolean(opts.map);
  return new THREE.ShaderMaterial({
    side: opts.side ?? THREE.FrontSide,
    uniforms: {
      uColor: { value: new THREE.Color(opts.color ?? '#ffffff') },
      uMap: { value: opts.map ?? null },
      uHasMap: { value: hasMap ? 1.0 : 0.0 },
      uSpec: { value: opts.spec ?? 0.14 },
      uRim: { value: opts.rim ?? 0.12 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform sampler2D uMap;
      uniform float uHasMap;
      uniform float uSpec;
      uniform float uRim;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      void main() {
        vec3 base = uColor;
        if (uHasMap > 0.5) {
          base *= texture2D(uMap, vUv).rgb;
        }
        vec3 N = normalize(gl_FrontFacing ? vNormalW : -vNormalW);
        vec3 V = normalize(vViewDir);
        vec3 L = normalize(vec3(0.35, 0.84, 0.64));
        float ndl = dot(N, L) * 0.5 + 0.5;
        // Soft warm storybook wrap shading (never dark or muddy!)
        float shade = mix(0.68, 1.08, smoothstep(0.08, 0.96, ndl));
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), 26.0) * uSpec;
        float rim = pow(1.0 - max(dot(N, V), 0.0), 2.6) * uRim;
        vec3 col = base * shade + vec3(1.0, 0.97, 0.90) * (spec + rim);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

function createSoftShadowDisc(rx: number, rz: number, x: number, z: number): THREE.Mesh {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const g = canvas.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(8, 12, 22, 0.34)');
  grad.addColorStop(0.65, 'rgba(8, 12, 22, 0.16)');
  grad.addColorStop(1, 'rgba(8, 12, 22, 0.0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(rx * 2, rz * 2), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, 0.004, z);
  return mesh;
}

// ── Procedural Canvas Textures (Zero External Assets, Pixel-Sharp) ───────────

function createCushionTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const g = canvas.getContext('2d')!;

  const rad = g.createRadialGradient(128, 128, 12, 128, 128, 126);
  rad.addColorStop(0, '#fff4e3');
  rad.addColorStop(0.66, '#f6dfb9');
  rad.addColorStop(0.86, '#e7c38d');
  rad.addColorStop(1, '#d3a56a');
  g.fillStyle = rad;
  g.fillRect(0, 0, 256, 256);

  // Subtle cozy quilted stitching ring
  g.strokeStyle = 'rgba(165, 118, 66, 0.35)';
  g.lineWidth = 3;
  g.setLineDash([7, 6]);
  g.beginPath();
  g.arc(128, 128, 92, 0, Math.PI * 2);
  g.stroke();
  g.setLineDash([]);

  // Cute embroidered caramel paw print on the front apron
  g.fillStyle = 'rgba(176, 114, 58, 0.55)';
  g.beginPath();
  g.ellipse(128, 202, 14, 11, 0, 0, Math.PI * 2);
  g.fill();
  for (const [dx, dy] of [
    [-16, 184],
    [-5, 178],
    [6, 178],
    [16, 184],
  ]) {
    g.beginPath();
    g.ellipse(128 + dx, dy, 4.8, 6.2, dx * 0.02, 0, Math.PI * 2);
    g.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createScratcherTopTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const g = canvas.getContext('2d')!;

  g.fillStyle = '#c89b68';
  g.fillRect(0, 0, 256, 128);

  // Corrugated cardboard flutes running front-to-back
  for (let x = 0; x < 256; x += 6) {
    g.fillStyle = x % 12 === 0 ? 'rgba(92, 58, 26, 0.34)' : 'rgba(255, 232, 198, 0.22)';
    g.fillRect(x, 0, 3, 128);
  }
  // Subtle playful claw-scratch tracks in the center
  g.strokeStyle = 'rgba(255, 241, 214, 0.42)';
  g.lineWidth = 2;
  for (const sx of [78, 86, 94, 162, 170, 178]) {
    g.beginPath();
    g.moveTo(sx, 26);
    g.quadraticCurveTo(sx + 3, 64, sx - 2, 102);
    g.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBookPageTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const g = canvas.getContext('2d')!;

  g.fillStyle = '#fdf7ea';
  g.fillRect(0, 0, 256, 192);
  g.strokeStyle = 'rgba(182, 162, 132, 0.35)';
  g.lineWidth = 3;
  g.strokeRect(4, 4, 248, 184);

  // Cute stylized printed lines + tiny fish sketch
  g.fillStyle = 'rgba(84, 96, 122, 0.42)';
  for (let row = 0; row < 7; row++) {
    const y = 26 + row * 21;
    const w = row === 0 ? 128 : row === 6 ? 110 : 184 - (row % 2) * 18;
    g.fillRect(32, y, w, row === 0 ? 7 : 4.5);
  }
  // Tiny pastel highlight block
  g.fillStyle = 'rgba(216, 248, 90, 0.45)';
  g.fillRect(32, 66, 92, 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ── Soft Scratcher Sound (Optional Subtle Feedback) ──────────────────────────

export class PartyProps3D {
  private readonly root = new THREE.Group();
  private readonly cushionGroup = new THREE.Group();
  private readonly scratcherGroup = new THREE.Group();
  private readonly bookGroup = new THREE.Group();
  private readonly flipPivot = new THREE.Group();
  private readonly scratcherBall: THREE.Mesh;

  constructor(engine: KuroCatEngine3D) {
    this.root.visible = false;
    this.buildCushion();
    this.scratcherBall = this.buildScratcher();
    this.buildStudyBook();
    this.root.add(this.cushionGroup, this.scratcherGroup, this.bookGroup);
    engine.boxAttachPartyProp(this.root);
  }

  update(mode: PartyProp, phase: number, flipAngle: number, busy: boolean) {
    this.root.visible = mode !== 'none';
    this.cushionGroup.visible = mode === 'cushion';
    this.scratcherGroup.visible = mode === 'scratcher';
    this.bookGroup.visible = mode === 'book';
    const press = busy ? Math.abs(Math.sin(phase)) * 0.14 : 0;
    this.cushionGroup.scale.set(1 + press * 0.25, 1 - press, 1 + press * 0.25);
    this.scratcherGroup.position.x = busy ? Math.sin(phase * 2) * 0.012 : 0;
    this.scratcherBall.rotation.z = busy ? Math.sin(phase * 1.5) * 0.35 : 0;
    this.scratcherBall.position.x = -0.62 + (busy ? Math.sin(phase * 1.5) * 0.03 : 0);
    this.flipPivot.rotation.z = flipAngle;
    this.flipPivot.position.y = 0.085 + Math.sin(flipAngle) * 0.025;
  }

  dispose() {
    this.root.removeFromParent();
    const materials = new Set<THREE.Material>();
    this.root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      object.geometry.dispose();
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    });
    for (const material of materials) {
      if (material instanceof THREE.MeshBasicMaterial) material.map?.dispose();
      if (material instanceof THREE.ShaderMaterial) {
        for (const uniform of Object.values(material.uniforms)) {
          if (uniform.value instanceof THREE.Texture) uniform.value.dispose();
        }
      }
      material.dispose();
    }
  }

  private buildCushion(): void {
    const cushionTex = createCushionTexture();
    const baseMat = createStudioPropMaterial({ map: cushionTex, spec: 0.06, rim: 0.14 });
    const rimMat = createStudioPropMaterial({ color: '#e6b87c', spec: 0.08, rim: 0.16 });

    // Plump oval cat-bed cushion right under the guest cat's paws & tummy
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.98, 0.17, 36), baseMat);
    body.scale.set(1.06, 1.0, 0.96);
    body.position.set(0.02, 0.075, 0.32);

    const bolster = new THREE.Mesh(new THREE.TorusGeometry(0.90, 0.125, 16, 40), rimMat);
    bolster.rotation.x = Math.PI / 2;
    bolster.scale.set(1.06, 0.96, 0.85);
    bolster.position.set(0.02, 0.13, 0.32);

    this.cushionGroup.add(createSoftShadowDisc(1.08, 0.98, 0.02, 0.32), body, bolster);
  }

  private buildScratcher(): THREE.Mesh {
    const topTex = createScratcherTopTexture();
    const topMat = createStudioPropMaterial({ map: topTex, spec: 0.06, rim: 0.10 });
    const sideMat = createStudioPropMaterial({ color: '#e8c18c', spec: 0.08, rim: 0.12 });
    const trimMat = createStudioPropMaterial({ color: '#9c6236', spec: 0.10, rim: 0.12 });

    // Cozy angled corrugated cardboard scratcher right in front of the guest cat
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.14, 0.62), [
      sideMat,
      sideMat,
      topMat,
      trimMat,
      sideMat,
      sideMat,
    ]);
    board.position.set(0.02, 0.08, 0.96);
    board.rotation.x = 0.12;

    // Two rounded warm wood side-rails
    for (const s of [-1, 1] as const) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.185, 0.66), trimMat);
      rail.position.set(0.02 + s * 0.70, 0.095, 0.96);
      rail.rotation.x = 0.12;
      this.scratcherGroup.add(rail);
    }

    // Playful mint catnip pom-pom ball sitting beside the scratcher
    const ballMat = createStudioPropMaterial({ color: '#7ef2c4', spec: 0.12, rim: 0.22 });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.13, 18, 14), ballMat);
    ball.position.set(-0.62, 0.135, 1.16);
    this.scratcherGroup.add(createSoftShadowDisc(0.84, 0.44, 0.02, 0.98), board, ball);
    return ball;
  }

  private buildStudyBook(): void {
    const coverMat = createStudioPropMaterial({ color: '#4c75ad', spec: 0.14, rim: 0.16 });
    const pageTex = createBookPageTexture();
    const pageMat = createStudioPropMaterial({
      map: pageTex,
      spec: 0.04,
      rim: 0.08,
      side: THREE.DoubleSide,
    });
    const ribbonMat = createStudioPropMaterial({ color: '#f25c73', spec: 0.16, rim: 0.16 });

    const bookBase = new THREE.Group();
    bookBase.position.set(0.02, 0.065, 0.96);
    bookBase.rotation.x = 0.18;

    // Hardcover spine & twin boards
    const leftCover = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.042, 0.56), coverMat);
    leftCover.position.set(-0.34, 0, 0);
    leftCover.rotation.z = -0.08;

    const rightCover = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.042, 0.56), coverMat);
    rightCover.position.set(0.34, 0, 0);
    rightCover.rotation.z = 0.08;

    // Thick left & right paper blocks
    const leftBlock = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.068, 0.50), pageMat);
    leftBlock.position.set(-0.32, 0.050, 0);
    leftBlock.rotation.z = -0.08;

    const rightBlock = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.068, 0.50), pageMat);
    rightBlock.position.set(0.32, 0.050, 0);
    rightBlock.rotation.z = 0.08;

    // Cute crimson bookmark ribbon peeking out at the front spine
    const ribbon = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.016, 0.18), ribbonMat);
    ribbon.position.set(0, 0.045, 0.31);
    ribbon.rotation.y = 0.12;

    // Live animated turning page hinged along the center spine!
    this.flipPivot.position.set(0, 0.088, 0);
    const leaf = new THREE.Mesh(new THREE.PlaneGeometry(0.60, 0.48), pageMat);
    leaf.rotation.x = -Math.PI / 2;
    leaf.position.set(0.30, 0.005, 0);
    this.flipPivot.add(leaf);

    bookBase.add(leftCover, rightCover, leftBlock, rightBlock, ribbon, this.flipPivot);
    this.bookGroup.add(createSoftShadowDisc(0.78, 0.42, 0.02, 0.98), bookBase);
  }

}
