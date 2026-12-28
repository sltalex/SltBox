import { invoke } from '@tauri-apps/api/core';

interface Podium {
  month: string;
  current_month: string;
  leaders: { rank: number; name: string; score: number }[];
}

export function setupSketchPodium() {
  const panel = document.querySelector<HTMLDetailsElement>('#monthly-podium')!;
  const month = document.querySelector<HTMLInputElement>('#podium-month')!;
  const status = document.getElementById('podium-status')!;
  const leaders = document.getElementById('podium-leaders')!;
  let request = 0;

  async function refresh() {
    if (!panel.open) return;
    const id = ++request;
    leaders.replaceChildren();
    status.textContent = '正在读取月度积分…';
    try {
      const result = await invoke<Podium | { error: string }>('sketch_request', {
        command: { action: 'podium', month: month.value || undefined },
      });
      if (id !== request) return;
      if ('error' in result) throw new Error(result.error);
      month.max = result.current_month;
      month.value = result.month;
      status.textContent = result.leaders.length ? '' : '这个月还没有小猫获得积分。';
      leaders.replaceChildren(...result.leaders.map(({ rank, name, score }) => {
        const item = document.createElement('li');
        item.dataset.rank = String(rank);
        const cat = document.createElement('strong');
        cat.textContent = name;
        const stand = document.createElement('span');
        stand.className = 'podium-stand';
        stand.textContent = `第 ${rank} 名 · ${score} 分`;
        item.append(cat, stand);
        return item;
      }));
    } catch {
      if (id === request) status.textContent = '月度积分暂时无法读取。';
    }
  }

  panel.addEventListener('toggle', () => void refresh());
  month.addEventListener('change', () => void refresh());
  return refresh;
}
