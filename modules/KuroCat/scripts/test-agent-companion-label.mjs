import assert from 'node:assert/strict';
import test from 'node:test';
import { isOpaqueSessionId, resolveDisplayLabel } from '../src/agentCompanionLabel.ts';

// Same key derivation as AgentCompanionController.handleEvent().
const labelFor = (session, source) =>
  resolveDisplayLabel(session, source, (session || source || 'AI').trim() || 'AI');

test('agent companion label: hyphenated machine ids fall back to the client name', () => {
  // ZCode hooks (`KuroCat --hook --source ZCode`) forward `session_id` as "sess_<uuid>".
  assert.equal(isOpaqueSessionId('sess_814b715b-056c-4548-95b8-7a8442952a48'), true);
  assert.equal(labelFor('sess_814b715b-056c-4548-95b8-7a8442952a48', 'ZCode'), 'ZCode');
  assert.equal(labelFor('turn_33270549-0fbd-4bbb-8e68-aee790c4b03d', 'ZCode'), 'ZCode');
  assert.equal(labelFor('thread-1A2B3C4D-5E6F-7089-90AB-CDEF01234567', 'Claude'), 'Claude');
  assert.equal(labelFor('sess_1a2b3c4d_5e6f', 'Codex'), 'Codex');
});

test('agent companion label: ids that were already opaque stay opaque', () => {
  for (const id of [
    '',
    'dsh:abc123',
    '8f4c2d1e-7b3a-4c5d-9e6f-1a2b3c4d5e6f',
    'sess_abc123',
    'task-1234',
    't-1234',
    'thread123456',
    'conv-1a2b3c',
    'deadbeefcafef00d',
  ]) {
    assert.equal(isOpaqueSessionId(id), true, id);
    assert.equal(labelFor(id, 'Cursor'), 'Cursor', id);
  }
});

test('agent companion label: custom session names are still shown verbatim', () => {
  for (const name of [
    'frontend',
    'worker-1',
    'task-worker-1',
    'turn-table',
    'thread-pool',
    't-1',
    'task-1',
    'sess',
  ]) {
    assert.equal(isOpaqueSessionId(name), false, name);
    assert.equal(labelFor(name, 'ZCode'), name, name);
  }
  assert.equal(labelFor(undefined, 'ZCode'), 'ZCode');
  assert.equal(labelFor('', 'ZCode'), 'ZCode');
  assert.equal(labelFor('frontend', ''), 'frontend');
  assert.equal(labelFor('', ''), 'AI');
});
