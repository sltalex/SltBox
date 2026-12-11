import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppearanceDraft } from '../src/appearanceDraft.ts';
import { equipPlazaAccessory, importPlazaAccessory, removePlazaAccessory } from '../src/plazaAccessory.ts';
import { normalizePlazaExtras } from '../src/plazaAppearance.ts';
import { importPlazaAppearance } from '../src/plazaImport.ts';

const crown = {
  id: 'public-crown',
  title: '社区皇冠',
  accessory: { slot: 'headTop', mode: 'procedural_3d', anim: 'float',
    transform: { x: .1, y: .2, scale: 1.2 }, procedural3d: {
      primitives: [{ shape: 'torus', pos: [0, .05, 0], scale: [.6, .6, .26], color: '#E8A93A', roughness: .3 }],
    } },
};

test('community code previews on the same cat, survives a data round trip, and removes only its slot', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, item: crown }));
  const cat = createAppearanceDraft({ id: 'black', name: '黑猫', furColor: '#111111', eyeColorTop: '#E8A93A' });
  cat.plaza = { accessories: { headTop: 'beret', face: 'round-glasses', neck: null } };
  const item = await importPlazaAccessory(' kca-abc123 ');
  assert.equal(request.mock.calls[0].arguments[0], 'http://cat.2leaves.cn/api/v1/accessories/code/KCA-ABC123');
  assert.equal(request.mock.calls[0].arguments[1].credentials, 'omit');
  const next = equipPlazaAccessory(cat, item);
  assert.equal(next.id, cat.id);
  assert.deepEqual(next.kuro, cat.kuro);
  assert.equal(cat.plaza!.accessories!.headTop, 'beret');
  next.plaza = normalizePlazaExtras(JSON.parse(JSON.stringify(next.plaza)));
  assert.equal(next.plaza!.accessories!.communitySlotAccessories!.headTop!.spec.anim, 'float');
  assert.equal(next.plaza!.accessories!.face, 'round-glasses');
  removePlazaAccessory(next, 'headTop');
  assert.equal(normalizePlazaExtras(next.plaza)!.accessories!.communitySlotAccessories, undefined);
  assert.equal(next.plaza!.accessories!.face, 'round-glasses');
});

test('embedded accessories retain their slot and identity when imported and removed', async t => {
  const png = Uint8Array.from([137,80,78,71,13,10,26,10,0]);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(png, {headers:{'content-type':'image/png'}}));
  const {cat} = await importPlazaAppearance(JSON.stringify({
    title: '同名饰品', skin: {furColor:'#17161c'}, accessories: {
      customSlotAccessories: {
        headTop: {name:'星星', url:'/api/v1/assets/hat.png'},
        neck: {name:'星星', dataUrl:'/api/v1/assets/neck.png'},
      },
      customSlotMeta: {
        headTop: {id:'hat-a', imageHash:'aabbccdd11223344', sourceSkinId:'skin-a'},
        neck: {id:'neck-b', imageHash:'11223344aabbccdd', sourceSkinId:'skin-b'},
      },
    },
  }));
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(cat.plaza?.accessories?.customSlotAccessories?.neck?.id, 'neck-b');
  removePlazaAccessory(cat, 'headTop');
  const saved = normalizePlazaExtras(JSON.parse(JSON.stringify(cat.plaza)))?.accessories;
  assert.equal(saved?.customSlotMeta?.headTop, undefined);
  assert.equal(saved?.customSlotMeta?.neck?.sourceSkinId, 'skin-b');
  assert.equal(saved?.customSlotMeta?.neck?.imageHash, '11223344aabbccdd');
});

test('offline codes resolve only valid built-in slot and accessory combinations', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new Error('No network'); });
  const offline = (data: unknown) => 'KCA1-' + Buffer.from(JSON.stringify(data)).toString('base64url');
  assert.equal((await importPlazaAccessory('kca-witch')).accessoryId, 'witch-hat');
  assert.equal((await importPlazaAccessory(offline({ slot: 'neck', accessoryId: 'red-bowtie' }))).slot, 'neck');
  await assert.rejects(importPlazaAccessory(offline({ slot: 'face', accessoryId: 'red-bowtie' })), /槽位/);
  await assert.rejects(importPlazaAccessory(offline({ slot: 'neck', accessoryId: '__proto__' })), /槽位/);
  assert.equal(request.mock.callCount(), 0);
});

test('community sticker and GLB references keep their official asset host restrictions', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ item: {
    id: 'community-sticker', accessory: { slot: 'face', mode: 'sticker_2d', sticker: { assetId: 'asset-1' } },
  } }));
  const sticker = await importPlazaAccessory('KCA-STICKR');
  assert.deepEqual(sticker.dimensions, ['3d', '2d']);
  assert.equal(sticker.communitySpec!.sticker!.url, 'http://cat.2leaves.cn/api/v1/assets/asset-1');
  request.mock.mockImplementation(async () => Response.json({ item: {
    id: 'community-glb', accessory: { slot: 'face', mode: 'glb_3d', glb: { url: 'https://other.invalid/uploads/test.glb' } },
  } }));
  await assert.rejects(importPlazaAccessory('KCA-ABCMOD'), /未找到有效饰品/);
});
