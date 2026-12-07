export interface RuntimeStatus {
  revision: number;
  manual: boolean;
  locked: boolean;
  displaySleeping: boolean;
  suspended: boolean;
  hotkeyAvailable: boolean;
  monitoring: boolean;
}

export const initialRuntime: RuntimeStatus = { revision: 0, manual: false, locked: false, displaySleeping: false, suspended: false, hotkeyAvailable: false, monitoring: false };
export const runtimePaused = (s: RuntimeStatus) => s.manual || s.locked || s.displaySleeping || s.suspended;

/** Auto spends at most 60 active frames per second across the visible actors. */
export function actorFrameCap(mode: string | undefined, actors: number): number {
  if (mode === '60') return 60;
  if (mode === '30') return 30;
  return Math.max(10, Math.floor(60 / Math.max(1, Math.min(6, actors))));
}

export const petEmotions = ['happy', 'angry', 'boop', 'chin', 'dizzy', 'sleep', 'wake', 'callName'] as const;
export type PetEmotion = typeof petEmotions[number];
