import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { isWaterQuiet, nextWaterReminder, waterDay, type WaterLog } from '../src/waterSchedule';

const local = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes);
const log: WaterLog = {
  prefs: { goalMl: 2000, cupMl: 250, intervalMin: 45, reminderEnabled: true },
  days: {},
};

test('recording water and displaying a reminder each restart the interval', () => {
  const lastActionAt = local(10, 10).getTime();
  const now = local(10, 11);
  assert.equal(nextWaterReminder({ ...log, lastActionAt }, 0, now), local(10, 10, 45).getTime());
  assert.equal(nextWaterReminder({ ...log, lastActionAt }, now.getTime(), now), local(10, 11, 45).getTime());
});

test('quiet hours defer reminders and a new local day clears the previous goal', () => {
  const days = { [waterDay(local(10, 12))]: { ml: 2000, log: [] } };
  assert.equal(nextWaterReminder({ ...log, days }, 0, local(10, 16)), null);
  assert.equal(nextWaterReminder(log, 0, local(10, 23)), local(11, 8, 45).getTime());
  assert.equal(nextWaterReminder({ ...log, days }, 0, local(11, 7)), local(11, 8, 45).getTime());
  assert.equal(nextWaterReminder({ ...log, prefs: { ...log.prefs, reminderEnabled: false } }, 0, local(10, 16)), null);
});

test('custom quiet hours support minutes, daytime windows and an off setting', () => {
  const custom = { ...log, prefs: { ...log.prefs, quietStart: '21:15', quietEnd: '06:30' } };
  assert.equal(isWaterQuiet(custom.prefs, local(10, 21, 14)), false);
  assert.equal(isWaterQuiet(custom.prefs, local(10, 21, 15)), true);
  assert.equal(nextWaterReminder(custom, local(10, 21).getTime(), local(10, 21)), local(11, 7, 15).getTime());
  const daytime = { ...log, prefs: { ...log.prefs, quietStart: '12:00', quietEnd: '13:00' } };
  assert.equal(nextWaterReminder(daytime, 0, local(10, 12, 30)), local(10, 13, 45).getTime());
  assert.equal(isWaterQuiet({ ...custom.prefs, quietEnd: '21:15' }, local(10, 23)), false);
});
