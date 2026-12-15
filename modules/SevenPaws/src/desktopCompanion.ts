import type { SevenPawsPet } from './pet/sevenPaws';
import { onRuntime } from './runtimeBridge';

export function startDesktopCompanion(scene: SevenPawsPet) {
  const refresh = () => {
    const hour = new Date().getHours();
    const isNight = hour >= 18 || hour < 6;
    scene.setNightLamp(isNight && scene.canShowReminder() &&
      !document.hidden && !document.body.classList.contains('visit-away'));
  };
  const stopRuntime = onRuntime(refresh);
  const timer = window.setInterval(refresh, 500);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pagehide', () => {
    stopRuntime();
    clearInterval(timer);
    document.removeEventListener('visibilitychange', refresh);
  }, { once: true });
}
