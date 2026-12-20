import type { SevenPawsPet } from './pet/sevenPaws';
import { onRuntime } from './runtimeBridge';

export function startDesktopCompanion(scene: SevenPawsPet) {
  let lastInput = performance.now();
  let typingSinceGreeting = 0;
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
  return {
    recordKey() {
      const now = performance.now();
      if (now - lastInput >= 300_000) {
        typingSinceGreeting = 0;
        scene.performCompanionAction('wave');
      }
      lastInput = now;
      if (++typingSinceGreeting === 1_000) scene.performCompanionAction('cheer');
    },
  };
}
