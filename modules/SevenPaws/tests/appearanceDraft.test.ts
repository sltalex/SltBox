import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppearanceDraft, editAppearanceDraft, copyAppearanceDraft, updateAppearanceDraft } from '../src/appearanceDraft.ts';
const preset = {id:'black',name:'小黑猫',furColor:'#141314',eyeColorTop:'#d4f044'};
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
