import assert from 'node:assert/strict';
import test from 'node:test';
import type { SocialState } from '../src/socialBridge';

test('free play reports only completed timed attempts and cancels when interrupted', async t => {
  const commands: Record<string, unknown>[] = [];
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.location = { search: '' };
  globals.window = { __TAURI_INTERNALS__: { invoke: async (_: string, args: { command: Record<string, unknown> }) => {
    commands.push(args.command);
  } } };
  let elapsed = 500;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setInterval'] });
  try {
    const { createFreeWandTraining } = await import('../src/freeWandTraining');
    const statuses: string[] = [];
    const training = createFreeWandTraining(text => statuses.push(text));
    const state: SocialState = {
      connected: true,
      message: '',
      me: { user_id: 'cat', name: 'Cat', revision: 0, outfit: { coat: 'tuxedo', cats: [] } },
      wand: { owned: true, free_practice: true, free_practice_goal: { min_attempts: 8, max_catches: 1 }, server_ms: 10_000, round: null,
        training: { points: 0, reach: 0, timing: 0, daily_points: 0 }, last_practice: null },
    };
    const wand = state.wand!;
    training.update(state);
    training.start();
    assert.equal(commands[0]?.action, 'wand_free_start');
    const id = String(commands[0].round);
    wand.round = { id, mode: 'free', starts_at: 12, ends_at: 72 };
    training.update(state);
    training.record(true);
    for (let i = 0; i < 8; i++) {
      elapsed = 3_000 + i * 5_000;
      training.record(i === 0);
    }
    elapsed = 62_700;
    t.mock.timers.tick(200);
    assert.equal(commands[1]?.action, 'wand_free_finish');
    assert.deepEqual([commands[1].round, commands[1].attempts, commands[1].catches], [id, 8, 1]);
    wand.round = null;
    wand.last_practice = { id, attempts: 8, catches: 1, point: true, cancelled: false };
    assert.equal(training.update(state), '训练点数 +1');
    assert.equal(training.update(state), undefined);
    training.start();
    training.stop();
    assert.equal(commands[3]?.action, 'wand_cancel');
    assert.equal(commands[3].round, commands[2].round);
    assert.ok(statuses.some(status => status.includes('出手 8/8 · 扑中 1 次（最多 1 次）')));
  } finally {
    delete globals.window;
    delete globals.location;
  }
});
