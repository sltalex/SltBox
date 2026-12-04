export const HIT_STOP = 0.038;
export const REBOUND = 0.100;

export interface KeyStrike {
  id: string;
  label: string;
  side: -1 | 1;
  at: number;
  released: boolean;
  landed: boolean;
  landedAt: number;
}

/** Times are renderer seconds, so hidden windows do not accumulate animation time. */
export class KeyStrikeFeedback {
  readonly strikes: KeyStrike[] = [];
  lastLanding = -Infinity;
  press(id: string, label: string, side: -1 | 1, at: number) {
    this.strikes.push({ id, label, side, at, released: false, landed: false, landedAt: Infinity });
  }
  release(id: string) {
    for (const strike of this.strikes) if (strike.id === id) strike.released = true;
  }
  update(now: number, land: (strike: KeyStrike) => void, release: (id: string) => void) {
    for (const strike of this.strikes) {
      if (!strike.landed && now >= strike.at) {
        strike.landed = true;
        strike.landedAt = now;
        this.lastLanding = now;
        land(strike);
      }
    }
    for (let i = this.strikes.length - 1; i >= 0; i--) {
      const strike = this.strikes[i];
      if (!strike.landed || !strike.released || now < strike.landedAt + HIT_STOP) continue;
      this.strikes.splice(i, 1);
      // Releasing an earlier tap must not release a newer hold of the same key.
      if (!this.strikes.some(other => other.id === strike.id && other.landed)) release(strike.id);
    }
  }
  clear() { this.strikes.length = 0; this.lastLanding = -Infinity; }
}

export function keyboardRecoil(age: number, reduced = false) {
  if (reduced || age < 0 || age >= 0.180) return 0;
  if (age <= HIT_STOP) return -0.042;
  const u = (age - HIT_STOP) / (0.180 - HIT_STOP);
  return -0.042 * (1 - u) ** 2 * Math.cos(u * Math.PI * 2.2);
}

export function pawRebound(age: number, reduced = false) {
  if (age < 0 || age >= HIT_STOP + REBOUND || reduced) return 0;
  if (age < HIT_STOP) return -0.035;
  const u = (age - HIT_STOP) / REBOUND;
  return -0.035 * (1 - u) + Math.sin(u * Math.PI) * 0.10;
}
