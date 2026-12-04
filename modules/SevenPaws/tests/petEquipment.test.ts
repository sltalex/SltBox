import test from 'node:test';
import assert from 'node:assert/strict';
import { ambientEffects, hasEquipment, equipmentArgs } from '../src/petEquipment.ts';

test('legacy equipment falls back while an explicit empty effects list stays empty', () => {
 assert.deepEqual(ambientEffects({effect:'star_glow'}),['star_glow']);
 assert.deepEqual(ambientEffects({effect:'star_glow',effects:[]}),[]);
 assert.deepEqual(ambientEffects(null),[]);
});
test('each ambient toggle uses its own item and explicit desired state', () => {
 const care={effect:'heart_glow',effects:['star_glow','heart_glow','fireflies'],impact:'hit_spark'};
 for(const id of care.effects) {
  assert.equal(hasEquipment(care,'effect',id),true);
  assert.deepEqual(equipmentArgs(care,'effect',id),{slot:'effect',item:id,enabled:false});
 }
 assert.deepEqual(equipmentArgs({effects:['star_glow']},'effect','fireflies'),{slot:'effect',item:'fireflies',enabled:true});
 assert.deepEqual(equipmentArgs(care,'impact','hit_spark'),{slot:'impact',item:''});
 assert.deepEqual(care.effects,['star_glow','heart_glow','fireflies']);
});
