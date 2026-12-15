import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { importPlazaAppearance } from '../src/plazaImport.ts';
import { isFelinePlaza } from '../src/plazaAppearance.ts';
import { resolveAppearance } from '../src/pet/kuroAppearance.ts';
import { resolveCatContour } from '../vendor/kurocat/src/catSkins.ts';

const pack = {
  schemaVersion: 1, kind: 'kurocat_skin_package', characterKind: 'parametric_cat',
  title: '广场测试猫', skin: {
    id: 'my-existing', name: '旧猫', furColor: '#876543', eyeColorTop: '#112233',
    rightEyeColorTop: '#445566', headWidth: 1.2, tailStyle: 'plume', eyeCatchlightStyle: 'star',
    pattern: 'calico', spots: [{ part: 'body', x: .2, y: -.4, rx: 13, ry: 15, color: '#ffffff' }],
    tailFluffy: true, eyeColorBottom: '#334455', bodyChubbiness: 2, unsupportedUrl: 'https://example.invalid/paint',
  },
  accessories: { headTop: 'beret' },
};

test('imported character types and translucent spots stay compatible with Box saves', async () => {
  const { cat } = await importPlazaAppearance(JSON.stringify({
    ...pack, characterType: ' Animal ', skin: {
      ...pack.skin, spots: [
        { ...pack.skin.spots[0], color: 'rgba(12, 34, 56, 0.35)' },
        { ...pack.skin.spots[0], color: '#aabbcc80', opacity: .2 },
      ],
    },
  }));
  assert.equal(cat.plaza?.characterType, 'animal');
  assert.equal(isFelinePlaza(cat.plaza), false);
  assert.deepEqual(cat.spots.map(({ color, opacity }) => ({ color, opacity })), [
    { color: '#0c2238', opacity: .35 }, { color: '#aabbcc', opacity: .2 },
  ]);
  assert.equal(isFelinePlaza({ characterType: 'cat' }), true);
  assert.equal(isFelinePlaza(), true);
});

test('JSON and both export code versions make separate drafts with compatible appearance', async () => {
  const json = JSON.stringify(pack);
  const ids = new Set<string>();
  for (const input of [json, 'KCAT0-' + Buffer.from(json).toString('base64url'),
    'KCAT1-' + deflateRawSync(json).toString('base64url')]) {
    const { cat, omissions } = await importPlazaAppearance(input);
    ids.add(cat.id);
    assert.notEqual(cat.id, pack.skin.id);
    assert.equal(cat.name, pack.title);
    assert.equal(cat.pattern, 'calico');
    assert.equal(cat.eye2, '#445566');
    assert.equal(cat.kuro?.bodyChubbiness, undefined);
    assert.equal(cat.kuro?.unsupportedUrl, undefined);
    assert.deepEqual(omissions, ['部分原版外观参数']);
    assert.equal(cat.plaza?.accessories?.headTop, 'beret');
    const { skin } = resolveAppearance(cat.id, [JSON.parse(JSON.stringify(cat))]);
    assert.equal(skin.tailStyle, 'plume');
    assert.equal(skin.tailFluffy, true);
    assert.equal(skin.eyeColorBottom, '#334455');
    assert.equal(skin.eyeCatchlightStyle, 'star');
    assert.equal(skin.headWidth, 1.2);
    assert.ok(Math.abs(skin.spots![0].x - .2) < 1e-8);
    assert.equal(skin.spots![0].rx, 13);
  }
  assert.equal(ids.size, 3);
});

test('rejects incomplete characters, invalid packages and oversized decoded data', async () => {
  for (const characterKind of ['sprite_2d', 'glb_3d', 'procedural_3d']) {
    await assert.rejects(importPlazaAppearance(JSON.stringify({ ...pack, characterKind })), /资源/);
  }
  await assert.rejects(importPlazaAppearance(JSON.stringify({ ...pack, schemaVersion: 2 })), /版本/);
  await assert.rejects(importPlazaAppearance(JSON.stringify({ ...pack, skin: { furColor: 'red' } })), /主毛色/);
  await assert.rejects(importPlazaAppearance('KCAT1-' + deflateRawSync(' '.repeat(8 * 1024 * 1024 + 1)).toString('base64url')), /过大/);
});

test('preserves the official Yuumi cheek and neck ruff contour through Plaza import and reload', async () => {
  const { cat, omissions } = await importPlazaAppearance(JSON.stringify({
    schemaVersion: 1, kind: 'parametric_cat',
    skin: { name: '布偶脸测试', furColor: '#f6f0e6', eyeColorTop: '#244b8f', faceShape: 'yuumi', headWidth: 1.01 },
  }));
  assert.deepEqual(omissions, []);
  assert.equal(cat.kuro?.faceShape, 'yuumi');
  const saved = JSON.parse(JSON.stringify(cat));
  const { skin } = resolveAppearance(saved.id, [saved]);
  assert.equal(resolveCatContour(skin).faceShape, 'yuumi');
  assert.equal(resolveCatContour(skin).headWidth, 1.01);
});

test('public codes use the official endpoint and an official sample can fall back offline', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    new Response(JSON.stringify({ ok: true, item: pack })));
  const { cat } = await importPlazaAppearance('kc3d-example');
  assert.equal(cat.name, pack.title);
  assert.equal(request.mock.calls[0].arguments[0], 'http://cat.2leaves.cn/skins/api/skins/code/KC3D-EXAMPLE');
  assert.equal(request.mock.calls[0].arguments[1].credentials, 'omit');
  request.mock.mockImplementation(async () => { throw new Error('offline'); });
  const result = await importPlazaAppearance('KC-WITCH1');
  assert.equal(result.cat.name, '星夜小巫师黑猫');
  assert.equal(result.cat.kuro?.furColor, '#17161c');
  await assert.rejects(importPlazaAppearance('https://example.invalid/KC-WITCH1'), /领养码/);
  assert.equal(request.mock.callCount(), 2);
});

test('accepts wrapped and legacy open characters without a cat skin', async () => {
  const base = { title: '开放角色' };
  const sprite = await importPlazaAppearance(JSON.stringify({ item:{ package:{
    ...base, kind:'sprite_2d', sprite2d:{layers:{base:{assetId:'plaza-sprite'}}},
  }} }));
  assert.equal(sprite.cat.plaza?.sprite2d?.layers.base?.url,'http://cat.2leaves.cn/api/v1/assets/plaza-sprite');
  const model = await importPlazaAppearance(JSON.stringify({
    ...base, characterKind:'glb_3d', glb3d:{url:'/skins/api/assets/creature.glb'},
  }));
  assert.equal(model.cat.plaza?.glb3d?.url,'http://cat.2leaves.cn/skins/api/assets/creature.glb');
  const savedModel = await importPlazaAppearance(JSON.stringify({
    ...base, characterKind:'glb_3d', glb3d:{url:'https://kurocat.org/skins/api/assets/creature.glb?v=1'},
  }));
  assert.equal(savedModel.cat.plaza?.glb3d?.url,'http://cat.2leaves.cn/skins/api/assets/creature.glb?v=1');
  const procedural = await importPlazaAppearance(JSON.stringify({
    ...base, kind:'procedural_3d', procedural3d:{primitives:[
      {shape:'sphere',mount:'body',pos:[0,1,0],scale:[1,.8,1],color:'#00ff00'},
    ]},
  }));
  assert.equal(procedural.cat.plaza?.procedural3d?.primitives.length,1);
  await assert.rejects(importPlazaAppearance(JSON.stringify({
    ...base, kind:'glb_3d', glb3d:{url:'https://example.invalid/evil.glb'},
  })), /资源/);
});


test('loads clothing from the original code response and official cropped asset endpoint', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lZkAAAAASUVORK5CYII=', 'base64');
  const body = { croppedAssetId: 'body-crop', sourceDataUrl: 'unused-original', offsetX: 6, flipX: true };
  const request = t.mock.method(globalThis,'fetch',async (url: string) => {
    if (url.endsWith('/KC3D-X8BLUM')) return Response.json({ ok:true, item:{ ...pack, customParts3D:{body,head:body} } });
    assert.equal(url,'http://cat.2leaves.cn/api/v1/assets/body-crop');
    return new Response(new Uint8Array(png),{headers:{'content-type':'image/png'}});
  });

  const {cat, omissions} = await importPlazaAppearance('KC3D-X8BLUM');
  const parts = cat.plaza?.customParts3D;
  assert.equal(request.mock.callCount(),2);
  assert.equal(parts?.body?.croppedDataUrl,'data:image/png;base64,' + png.toString('base64'));
  assert.equal(parts?.body?.offsetX,6);
  assert.equal(parts?.body?.flipX,true);
  assert.equal(parts?.body?.sourceDataUrl,'');
  assert.equal(parts?.head?.part,'head');
  assert.equal(cat.plaza?.accessories?.headTop,'beret');
  assert.ok(!omissions.includes('原版自制饰品或贴图'));
});

test('refuses to silently save a partial outfit if the crop cannot be retrieved', async t => {
  const fetchMock=t.mock.method(globalThis,'fetch',async () => new Response(null,{status:404}));
  await assert.rejects(importPlazaAppearance(JSON.stringify({
    ...pack, customParts3D:{ body:{ croppedAssetId:'deleted-crop' } },
  })),/资源/);
  await assert.rejects(importPlazaAppearance(JSON.stringify({
    ...pack, customParts3D:{ body:{ croppedUrl:'https://example.invalid/image.png' } },
  })),/裁剪图/);
  assert.equal(fetchMock.mock.callCount(),1);
});
