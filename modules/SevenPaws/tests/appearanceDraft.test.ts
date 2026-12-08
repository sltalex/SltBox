import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppearanceDraft, editAppearanceDraft, copyAppearanceDraft, updateAppearanceDraft } from '../src/appearanceDraft.ts';
import { resolveAppearance } from '../src/pet/kuroAppearance.ts';
const preset = {id:'black',name:'小黑猫',furColor:'#141314',eyeColorTop:'#d4f044'};
test('the official fur settings are per cat and legacy checkboxes use the official default', () => {
 const old = createAppearanceDraft(preset);
 old.kuro!.plushFur = true;
 const first = editAppearanceDraft(old);
 const second = copyAppearanceDraft(first);
 assert.equal(resolveAppearance(old.id, [old]).plushFur, null);
 assert.equal(first.kuro?.plushFur, undefined);
 assert.equal(old.kuro.plushFur, true);
 updateAppearanceDraft(first, 'plushFurAmount', .6);
 updateAppearanceDraft(first, 'plushFurRadius', .055);
 updateAppearanceDraft(first, 'plushFurSilver', .9);
 updateAppearanceDraft(first, 'plushFurGhost', .7);
 updateAppearanceDraft(first, 'plushFurBelly', .8);
 updateAppearanceDraft(first, 'plushFurToeColor', '#996677');
 const appearance = resolveAppearance(first.id, [first, second]);
 assert.deepEqual(appearance.plushFur, {
   amount: .6, fluffRadius: .055, silverSheen: .9, ghostStripes: .7, bellyFrost: .8, toeColor: '#996677',
 });
 assert.equal(Object.hasOwn(appearance.skin, 'plushFurAmount'), false);
 assert.equal(resolveAppearance(second.id, [first, second]).plushFur, null);
 assert.equal(copyAppearanceDraft(first).kuro?.plushFurAmount, .6);
 updateAppearanceDraft(first, 'plushFurAmount', 0);
 assert.equal(resolveAppearance(first.id, [first]).plushFur, null);
});
test('new cats and saved copies have independent identities and editable values',()=>{
 const first=createAppearanceDraft(preset),second=createAppearanceDraft(preset),copy=copyAppearanceDraft(first);
 assert.notEqual(first.id,second.id);assert.notEqual(first.id,copy.id);
 updateAppearanceDraft(copy,'furColor','#553388');assert.equal(copy.fur,'#553388');assert.equal(first.fur,'#141314');
 assert.equal(copy.kuro.furColor,'#553388');
});
test('legacy cats migrate without losing the second eye or 24 saved spots',()=>{
 const old=createAppearanceDraft(preset);delete old.kuro;delete old.eye2;
 old.spots=Array.from({length:24},()=>({part:'head',x:.5,y:.5,rx:.05,ry:.05,rotation:0,opacity:1,color:'#ff0000'}));
 const draft=editAppearanceDraft(old);assert.equal(draft.eye2,old.eye);assert.equal(draft.spots.length,24);assert.equal(draft.kuro.version,1);
 updateAppearanceDraft(draft,'rightEyeColorTop','#3388ff');assert.equal(draft.eye2,'#3388ff');assert.equal(old.kuro,undefined);assert.equal(old.eye2,undefined);
});
