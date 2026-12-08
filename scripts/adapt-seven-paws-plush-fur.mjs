import fs from 'node:fs';
import path from 'node:path';

const vendor = process.argv[2];
const src = path.join(vendor, 'src');
fs.copyFileSync(path.join(vendor, '../kurocat-5.2.1/src/plushFur3d.ts'), path.join(src, 'plushFur3d.ts'));

function adapt(file, edits) {
  const target = path.join(src, file);
  let source = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  for (const [before, after] of edits) {
    if (source.split(before).length !== 2) throw new Error('KuroCat plush fur adaptation anchor: ' + file + ' ' + before);
    source = source.replace(before, () => after);
  }
  fs.writeFileSync(target, source);
}

adapt('furShader3d.ts', [
  ["import * as THREE from 'three';", "import * as THREE from 'three';\nimport { plushVertexDeclarations, plushVertexOffset, plushFragmentDeclarations, plushFragmentColor } from './plushFur3d';"],
  ['      uShade: { value: 1.0 },', '      uShade: { value: 1.0 },\n      uBoxPlush: { value: 0 },'],
  ['  public createMaterial(part: FurPart, side = 0): THREE.ShaderMaterial {', '  public createMaterial(part: FurPart, side = 0, shellFraction = 0): THREE.ShaderMaterial {'],
  ['    if (side < 0) defines.LEFT = 1;', '    if (side < 0) defines.LEFT = 1;\n    if (shellFraction) defines.BOX_PLUSH_SHELL = 1;'],
  ['      attribute vec3 rest;', '      ${plushVertexDeclarations}\n      attribute vec3 rest;'],
  ['        vNormal = normalize(normalMatrix * localNrm);', '        ${plushVertexOffset}\n        vNormal = normalize(normalMatrix * localNrm);'],
  ['      uniform int uSpotCount;', '      uniform int uSpotCount;\n      ${plushFragmentDeclarations}'],
  ['        gl_FragColor = vec4(col, 1.0);', '        ${plushFragmentColor}'],
  ['      uniforms: this.uniforms,', [
    '      uniforms: shellFraction ? { ...this.uniforms, uShellFrac: { value: shellFraction } } : this.uniforms,',
    '      transparent: shellFraction > 0,',
    '      depthWrite: shellFraction === 0,',
  ].join('\n')],
]);

adapt('catEngine3d.ts', [
  ['  private readonly bodyMesh: THREE.Mesh;', `  private readonly bodyMesh: THREE.Mesh;
  private readonly plushShells: Array<THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>> = [];

  public boxSetPlushFur(enabled: boolean): void {
    if (enabled === (this.plushShells.length > 0)) return;
    this.furSystem.uniforms.uBoxPlush.value = enabled ? 1 : 0;
    if (enabled) {
      this.addPlushShells(this.bodyMesh, 'CAT_BODY', 0, [0.26, 0.53, 0.79, 1.0]);
      for (const ear of this.ears) this.addPlushShells(ear.mesh, 'EAR', ear.s, [0.34, 0.67, 1.0]);
    } else {
      for (const shell of this.plushShells.splice(0)) {
        shell.removeFromParent();
        shell.material.dispose();
      }
    }
    this.wakeRendering();
  }

  private addPlushShells(base: THREE.Mesh, part: 'CAT_BODY' | 'EAR', side: number, fractions: number[]): void {
    for (const fraction of fractions) {
      const shell = new THREE.Mesh(base.geometry, this.furSystem.createMaterial(part, side, fraction));
      shell.frustumCulled = false;
      shell.renderOrder = base.renderOrder + fraction;
      base.add(shell);
      this.plushShells.push(shell);
    }
  }`],
  ['    oldEarGeo.dispose();', `    for (const shell of this.plushShells) {
      shell.geometry = (shell.parent as THREE.Mesh).geometry;
    }
    oldEarGeo.dispose();`],
  ['    this.scene.traverse((obj) => {', '    this.boxSetPlushFur(false);\n    this.scene.traverse((obj) => {'],
]);
