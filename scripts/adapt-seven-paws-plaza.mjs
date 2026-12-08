import fs from 'node:fs';
import path from 'node:path';

const src = path.join(process.argv[2], 'src');
const pinned = path.join(process.argv[2], '../kurocat-5.2.1/src');
for (const file of ['wardrobeTypes.ts','wardrobeAccessories.ts','plazaCharacter3d.ts','plazaSprite2dRenderer.ts','wardrobeParts2d.ts','wardrobeParts3d.ts']) {
  fs.copyFileSync(path.join(pinned,file),path.join(src,file));
}
function adapt(file, edits) {
  const target = path.join(src,file);
  let code = fs.readFileSync(target,'utf8').replaceAll('\r\n','\n');
  for (const [before,after] of edits) {
    if (code.split(before).length !== 2) throw new Error('Plaza adaptation anchor missing: ' + file + ' ' + before);
    code = code.replace(before,after);
  }
  fs.writeFileSync(target,code);
}
adapt('glbCharacter3d.ts', [
  ['    materialTuning?: AnimeMaterialOptions | false;', '    materialTuning?: AnimeMaterialOptions | false;\n    embeddedOnly?: boolean;'],
  [
    '  const gltf = await loader.loadAsync(url);',
    [
      '  const gltf = options?.embeddedOnly',
      '    ? await loader.parseAsync(await readPlazaGlb(url), "")',
      '    : await loader.loadAsync(url);',
    ].join('\n'),
  ],
  ['function ensureMeshoptReady()', [
    'async function readPlazaGlb(url: string): Promise<ArrayBuffer> {',
    '  const limit = 15 * 1024 * 1024;',
    '  const response = await fetch(url, { credentials:"omit", redirect:"error", signal:AbortSignal.timeout(15000) });',
    '  if (!response.ok || !response.body) throw new Error("Could not load Plaza model");',
    '  const reader = response.body.getReader();',
    '  const chunks: Uint8Array<ArrayBuffer>[] = [];',
    '  let size = 0;',
    '  try {',
    '    while (true) {',
    '      const {done,value} = await reader.read();',
    '      if (done) break;',
    '      size += value.byteLength;',
    '      if (size > limit) throw new Error("Plaza model too large");',
    '      chunks.push(new Uint8Array(value));',
    '    }',
    '  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }',
    '  const data = new Uint8Array(size);',
    '  let offset = 0;',
    '  for (const chunk of chunks) { data.set(chunk,offset); offset += chunk.length; }',
    '  const view = new DataView(data.buffer);',
    '  if (size < 20 || view.getUint32(0,true) !== 0x46546c67 || view.getUint32(4,true) !== 2 ||',
    '      view.getUint32(8,true) !== size || view.getUint32(16,true) !== 0x4e4f534a) throw new Error("Invalid Plaza GLB");',
    '  const length = view.getUint32(12,true);',
    '  if (length > size - 20) throw new Error("Invalid Plaza GLB header");',
    '  JSON.parse(new TextDecoder().decode(data.subarray(20,20 + length)), (key,value) => {',
    '    if (key === "uri" && typeof value === "string" && !value.startsWith("data:"))',
    '      throw new Error("Plaza model requires an external resource");',
    '    return value;',
    '  });',
    '  return data.buffer;',
    '}',
    '',
    'function ensureMeshoptReady()',
  ].join('\n')],
]);
adapt('plazaCharacter3d.ts', [
  ['        isCancelled: () => this.disposed,', '        isCancelled: () => this.disposed,\n        embeddedOnly: true,'],
]);
adapt('plazaSprite2dRenderer.ts', [
  ['    return this.spec !== null;', "    return this.spec !== null && this.images.has('base');"],
  ["v?.dataUrl ? v.dataUrl.length : v?.url || ''", "v?.dataUrl || v?.url || ''"],
]);
adapt('wardrobeAccessories.ts', [
  ["    this.engine.setCollar('none');", "    if (lo.neck) this.engine.setCollar('none');"],
  ['function buildNeckMeshGroup(id: string, color: string, accent: string, cr: number): THREE.Group {',
    'function buildNeckMeshGroup(id: string, color: string, accent: string, cr: number, bowScale = 1): THREE.Group {'],
  ['    bow.position.set(0, -0.010, (cr + 0.036) * zScale);',
    '    bow.position.set(0, -0.010, (cr + 0.036) * zScale);\n    bow.scale.setScalar(bowScale);'],
  ['    const y0 = collarY - 0.16 * clampNum(pitch + 0.06, 0, 0.45);', [
    "    const nt = getSlotTransform(this.currentLoadout, 'neck');",
    '    const isBuiltIn = !this.currentLoadout.customSlotAccessories?.neck?.dataUrl;',
    '    // Fit the strap at the authored height before applying the body deformation.',
    '    const y0 = collarY - 0.16 * clampNum(pitch + 0.06, 0, 0.45) + (isBuiltIn ? nt.y * 0.28 : 0);',
  ].join('\n')],
  ["    const nt = getSlotTransform(this.currentLoadout, 'neck');\n    this.neckGroup.position.x += nt.x * 0.30;\n    this.neckGroup.position.y += nt.y * 0.28;\n    this.neckGroup.scale.set(s * nt.scale, nt.scale, s * nt.scale);", [
    '    this.neckGroup.position.x += nt.x * 0.30;',
    '    if (isBuiltIn) {',
    '      // Scale the bow around its mount so a smaller bow cannot shrink the strap into the body.',
    '      this.neckGroup.scale.set(s, 1, s);',
    '    } else {',
    '      this.neckGroup.position.y += nt.y * 0.28;',
    '      this.neckGroup.scale.set(s * nt.scale, nt.scale, s * nt.scale);',
    '    }',
  ].join('\n')],
  ['    const g = buildNeckMeshGroup(id, color, accent, cr);',
    "    const g = buildNeckMeshGroup(id, color, accent, cr, getSlotTransform(this.currentLoadout, 'neck').scale);"],
]);
adapt('wardrobeParts2d.ts', [
  ["contour.faceShape === 'yuumi'", "String(contour.faceShape) === 'yuumi'"],
  ['function getPartImg(', 'export function getPartImg('],
]);
adapt('wardrobeParts3d.ts', [
  ["contour.faceShape === 'yuumi'", "String(contour.faceShape) === 'yuumi'"],
  ['    const safeParts: CustomCatParts2D', '    const gen = ++this.loadGeneration;\n    const safeParts: CustomCatParts2D'],
  ['    const gen = ++this.loadGeneration;\n    const loads:', '    const loads:'],
]);
adapt('catEngine.ts', [
  ["import { drawGoldenCrown2D } from './fishing2dCrown';", [
    "import { drawGoldenCrown2D } from './fishing2dCrown';",
    "import { PlazaSprite2DRenderer } from './plazaSprite2dRenderer';",
    "import { drawCustomParts2D, getPartImg } from './wardrobeParts2d';",
    "import { drawAccessories2D } from './wardrobeAccessories';",
    "import type { Sprite2DSpec, AccessoryLoadout, CustomCatParts2D } from './wardrobeTypes';",
  ].join('\n')],
  ['  private drawCatAliveFx(', [
    '  private readonly boxPlazaSprite = new PlazaSprite2DRenderer();',
    '  private boxPlazaAccessories?: AccessoryLoadout;',
    '  private boxParts?: { parts: CustomCatParts2D; skin: CatSkinConfig };',
    '  public boxSetParts(parts: CustomCatParts2D | undefined, skin: CatSkinConfig): void {',
    '    this.boxParts = parts ? { parts, skin } : undefined;',
    '    if (parts) for (const part of Object.values(parts)) getPartImg(part.croppedDataUrl, () => this.wakeAction());',
    '  }',
    '  public boxSetPlaza(sprite: Sprite2DSpec | undefined, accessories: AccessoryLoadout | undefined): void {',
    '    this.boxPlazaAccessories = accessories;',
    '    this.boxPlazaSprite.setOnImageReady(() => this.wakeAction());',
    '    this.boxPlazaSprite.setSpec(sprite ?? null);',
    '    this.wakeAction();',
    '  }',
    '  private drawCatAliveFx(',
  ].join('\n')],
  ['  public dispose(): void { this.stop();', '  public dispose(): void { this.boxPlazaSprite.clear(); this.boxPlazaSprite.setOnImageReady(null); this.stop();'],
  ['    // Layer 2: Plush cat tail', [
    '    const plazaSprite = this.boxPlazaSprite.isActive() ? this.boxPlazaSprite : undefined;',
    '    const customParts = !plazaSprite ? this.boxParts : undefined;',
    '    const spriteState = plazaSprite ? {',
    '      dt: this.lastDt, catCenterX: this.catCenterX, catTopY: this.catTopY, catBaseY: this.catBaseY,',
    '      catHeight: this.catHeight, kbCenterY: this.kbCenterY, kbHeight: this.kbHeight,',
    '      lookX: this.eyeLookX, lookY: this.eyeLookY,',
    "      leftTapTarget: this.leftPaw.mode === 'poke' || (this.boxLeftMouse && (this.mouseLeftDown || this.mouseRightDown)) ? 1 : 0,",
    "      rightTapTarget: this.rightPaw.mode === 'poke' || (!this.boxLeftMouse && (this.mouseLeftDown || this.mouseRightDown)) ? 1 : 0,",
    '      leftOffsetX: Math.max(-22, Math.min(22, (this.leftPaw.pos.x - this.catCenterX + 24) * .14)),',
    '      rightOffsetX: Math.max(-22, Math.min(22, (this.rightPaw.pos.x - this.catCenterX - 24) * .14)),',
    '      squash: this.squashSpring.x, headTilt: this.headTilt, purrShift,',
    '      scruffAmount: this.scruffAmount, scruffSwing: this.scruffSwing, petEnergy: this.petEnergy,',
    '      boopAmount: this.boopAmount, sleepAmount: this.sleepAmount, blinkProgress: this.blinkProgress, privacyMode: this.privacyMode,',
    '    } : undefined;',
    '    // Layer 2: Plush cat tail',
  ].join('\n')],
  ['    if (peekP < 0.55) {\n      ctx.save();', '    if (!spriteState && peekP < 0.55) {\n      ctx.save();'],
  ['    this.drawCatBody(ctx, breath, purrShift);', '    if (plazaSprite && spriteState) plazaSprite.renderBody(ctx, spriteState);\n    else this.drawCatBody(ctx, breath, purrShift);'],
  ['      this.drawPaw(ctx, this.leftPaw, breath);\n      this.drawPaw(ctx, this.rightPaw, breath);', '      if (plazaSprite && spriteState) plazaSprite.renderPaws(ctx, spriteState);\n      else {\n        this.drawPaw(ctx, this.leftPaw, breath);\n        this.drawPaw(ctx, this.rightPaw, breath);\n      }'],
  ['    // Layer 4.5: Alive cat comic FX', '    if (customParts) drawCustomParts2D(ctx, this, customParts.parts, customParts.skin, { inCatSpace:true, skipOverlays:true });\n    if (!spriteState && this.boxPlazaAccessories) drawAccessories2D(ctx, this, this.boxPlazaAccessories, this.elapsed, false, true);\n\n    // Layer 4.5: Alive cat comic FX'],
]);
adapt('catEngine3d.ts', [
  ["import type { Character3DFrameState } from './customCharacterTypes';", [
    "import type { Character3DAdapter, Character3DFrameState } from './customCharacterTypes';",
    "import { PlazaGlb3DAdapter, PlazaProcedural3DAdapter, type PlazaCharacter3DInput } from './plazaCharacter3d';",
    "import { AccessoryStage3D } from './wardrobeAccessories';",
    "import { CustomParts3DStage } from './wardrobeParts3d';",
    "import type { AccessoryLoadout, CustomCatParts2D } from './wardrobeTypes';",
  ].join('\n')],
  ['  private boxNaiwaBlink = 0;', [
    '  private boxNaiwaBlink = 0;',
    '  private boxPlaza?: Character3DAdapter;',
    '  private boxPlazaSignature = "";',
    '  private boxAccessories?: AccessoryStage3D;',
    '  private boxParts?: CustomParts3DStage;',
    '  private boxPartsSignature = "";',
    '  public boxSetParts(parts: CustomCatParts2D | undefined, skin: CatSkinConfig): void {',
    '    const signature = parts ? JSON.stringify([parts, skin]) : "";',
    '    if (signature === this.boxPartsSignature) return;',
    '    this.boxPartsSignature = signature;',
    '    if (!parts) { this.boxParts?.dispose(); this.boxParts = undefined; return; }',
    '    this.boxParts ??= new CustomParts3DStage(this);',
    '    void this.boxParts.apply(parts, skin);',
    '  }',
    '  private get activeCustomAdapter(): Character3DAdapter | undefined { return this.boxPlaza; }',
    '  public boxSetPlaza(spec: PlazaCharacter3DInput | undefined, accessories: AccessoryLoadout | undefined): void {',
    '    const signature = spec ? JSON.stringify(spec) : "";',
    '    if (this.boxPlazaSignature !== signature) {',
    '      this.boxPlazaSignature = signature;',
    '      this.boxAccessories?.dispose(); this.boxAccessories = undefined;',
    '      this.boxPlaza?.root.removeFromParent(); this.boxPlaza?.dispose(); this.boxPlaza = undefined;',
    '      this.setSeatedCatVisible(true);',
    '      if (spec) {',
    "        this.boxPlaza = spec.kind === 'glb_3d' ? new PlazaGlb3DAdapter(spec.id, spec.glb3d, () => this.wakeRendering())",
    '          : new PlazaProcedural3DAdapter(spec.id, spec.procedural3d);',
    '        this.scene.add(this.boxPlaza.root);',
    '      }',
    '    }',
    '    if (accessories) {',
    '      this.boxAccessories ??= new AccessoryStage3D(this);',
    '      this.boxAccessories.apply(accessories);',
    '    } else { this.boxAccessories?.dispose(); this.boxAccessories = undefined; }',
    '    this.wakeRendering();',
    '  }',
  ].join('\n')],
  ['    this.boxSetNaiwa(false);\n', '    this.boxSetNaiwa(false);\n    this.boxSetPlaza(undefined, undefined);\n    this.boxParts?.dispose();\n'],
  ['    const naiwa = this.boxNaiwa;\n    if (naiwa?.isReady()) {', '    const naiwa = this.boxNaiwa;\n    const plazaActor = this.boxPlaza?.isReady?.() ? this.boxPlaza : undefined;\n    if (naiwa?.isReady() || plazaActor) {'],
  ['      if (!naiwa.group.visible) naiwa.setVisible(true);','      if (naiwa?.isReady() && !naiwa.group.visible) naiwa.setVisible(true);\n      if (plazaActor && !plazaActor.root.visible) plazaActor.setVisible(true);'],
  ['      naiwa.update(state as Character3DFrameState);', [
    '      naiwa?.update(state as Character3DFrameState);',
    '      if (plazaActor && this.currentSkin) plazaActor.update({ ...state,',
    '        leftPawActive: state.leftPawMode !== "rest", rightPawActive: state.rightPawMode !== "rest",',
    '        tailTargetWorld: this.tailTap.tip, tailActive: this.tailTap.down, tailReach: this.tailTap.reach,',
    '        happyAmt: this.petting ? 1 : 0, crossAmt: this.sCross.x, curiousAmt: this.sCurious.x,',
    '        petEnergy: this.petting ? 1 : 0, boopAmt: this.boopAmt, chinAmt: this.chinAmt,',
    '        dizzyAmt: this.dizzyAmt, scruffAmt: this.scruffAmt, scruffSwing: this.scruffSwing,',
    '        typingEnergy: this.excite, squash: this.sSquash.x, bodyBob: 0,',
    '        mouseActive: this.isMousing(), renderStyle: "3d", skin: this.currentSkin,',
    '      });',
  ].join('\n')],
  ['    if (this.boxNaiwa?.isReady()) {\n      this.boxNaiwa.onTapZone(zone);', '    if (this.boxPlaza?.isReady?.()) {\n      this.boxPlaza.onTapZone?.(zone);\n      this.wakeRendering();\n      return;\n    }\n    if (this.boxNaiwa?.isReady()) {\n      this.boxNaiwa.onTapZone(zone);'],
]);
