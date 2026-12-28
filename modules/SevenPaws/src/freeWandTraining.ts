import { submitSocial, type SocialState } from './socialBridge';

export function createFreeWandTraining(showStatus: (text: string) => void) {
  let active = false;
  let available = false;
  let goal: NonNullable<SocialState['wand']>['free_practice_goal'];
  let account = '';
  let round = '';
  let starts = Infinity;
  let ends = Infinity;
  let offset = 0;
  let attempts = 0;
  let catches = 0;
  let finishing = false;
  let requestedAt = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function clear() {
    clearInterval(timer);
    round = '';
    starts = ends = Infinity;
    finishing = false;
  }

  function finish() {
    const id = round;
    finishing = true;
    showStatus('正在结算练习…');
    void submitSocial('wand_free_finish', { round: id, attempts, catches }).catch(() => {
      if (round !== id) return;
      clear();
      showStatus('练习同步失败，可重新开启自由逗猫');
    });
  }

  function tick() {
    if (!round) return;
    if (!Number.isFinite(starts) && performance.now() - requestedAt > 15_000) {
      const id = round;
      clear();
      void submitSocial('wand_cancel', { round: id }).catch(() => undefined);
      showStatus('练习开启超时，可重新开启自由逗猫');
      return;
    }
    const now = performance.now() + offset;
    if (finishing && now > ends + 20_000) {
      clear();
      showStatus('练习结算超时');
    } else if (!finishing && now >= ends + 150) {
      finish();
    } else if (!finishing && now >= starts) {
      const hitStatus = goal ? `扑中 ${catches} 次（最多 ${goal.max_catches} 次）` : `扑中 ${catches}/3`;
      showStatus(`练习 ${Math.max(0, Math.ceil((ends - now) / 1000))} 秒 · 出手 ${attempts}/${goal?.min_attempts ?? 8} · ${hitStatus}`);
    }
  }

  return {
    start() {
      active = true;
      clear();
      if (!available) { showStatus('练习积分服务暂不可用'); return; }
      const id = crypto.randomUUID().replaceAll('-', '');
      round = id;
      attempts = catches = 0;
      requestedAt = performance.now();
      timer = setInterval(tick, 200);
      showStatus('准备练习 · 晃动羽毛引猫咪扑抓');
      void submitSocial('wand_free_start', { round: id }).catch(() => {
        if (round !== id) return;
        clear();
        showStatus('练习开启失败，可重新开启自由逗猫');
      });
    },
    stop() {
      active = false;
      if (finishing) return;
      const id = round;
      clear();
      if (id) void submitSocial('wand_cancel', { round: id }).catch(() => undefined);
    },
    record(hit: boolean) {
      const now = performance.now() + offset;
      if (!active || !round || finishing || now < starts || now >= ends) return;
      attempts = Math.min(120, attempts + 1);
      if (hit) catches = Math.min(attempts, catches + 1);
      tick();
    },
    update(state?: SocialState) {
      const owner = state?.me?.user_id ?? '';
      if (owner && owner !== account) {
        if (account) clear();
        account = owner;
      }
      const wand = state?.connected ? state.wand : undefined;
      available = wand?.free_practice === true;
      if (wand) goal = wand.free_practice_goal;
      if (!round || !wand) return;
      if (wand.last_practice?.id === round) {
        const result = wand.last_practice;
        clear();
        const text = result.cancelled ? '练习已结束' : result.point
          ? '训练点数 +1' : wand.training.daily_points >= (wand.training.daily_limit ?? 3)
            ? '今日已获得 3 点' : '本次练习未达标';
        showStatus(text);
        return result.cancelled ? undefined : text;
      }
      const snapshot = wand.round;
      if (!active || snapshot?.mode !== 'free' || snapshot.id !== round || Number.isFinite(starts)) return;
      starts = snapshot.starts_at * 1000;
      ends = snapshot.ends_at * 1000;
      offset = wand.server_ms + (wand.received_ms ? Math.max(0, Date.now() - wand.received_ms) : 0) - performance.now();
      tick();
    },
  };
}
