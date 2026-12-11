import { createFx } from '../../vendor/pixelfx/src/core/index.js';
import * as bat from '../../vendor/pixelfx/src/fx/critters/bat.js';
import * as bird from '../../vendor/pixelfx/src/fx/critters/bird.js';
import * as butterfly from '../../vendor/pixelfx/src/fx/critters/butterfly.js';
import * as jellyfish from '../../vendor/pixelfx/src/fx/critters/jellyfish.js';
import * as slime from '../../vendor/pixelfx/src/fx/critters/slime.js';
import * as timeStop from '../../vendor/pixelfx/src/fx/arcane/time-stop.js';
import * as manaBurst from '../../vendor/pixelfx/src/fx/arcane/mana-burst.js';
import * as groundSlam from '../../vendor/pixelfx/src/fx/impacts/ground-slam.js';
import type { CritterId } from './critterMotion';

export const ambientCritters = { bat, bird, butterfly, jellyfish, slime };

function tintRamp(colors: string[], hue: number): string[] {
  return colors.map(color => {
    const channels = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
    const lightness = (Math.max(...channels) + Math.min(...channels)) / 510;
    const chroma = .74 * Math.min(lightness, 1 - lightness);
    const channel = (n: number) => {
      const k = (n + hue / 30) % 12;
      const value = lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(255 * value).toString(16).padStart(2, '0');
    };
    return `#${channel(0)}${channel(8)}${channel(4)}`;
  });
}

export function createCritterEffect(id: CritterId, hue: number) {
  const module = ambientCritters[id];
  const colors = { palette: tintRamp(module.meta.options.palette, hue) };
  if (id === 'jellyfish') {
    return createFx(jellyfish, { ...colors, glow: tintRamp(jellyfish.meta.options.glow, hue) });
  }
  if (id === 'butterfly') {
    return createFx(butterfly, { ...colors, spots: tintRamp(butterfly.meta.options.spots, hue) });
  }
  return createFx(module, colors);
}

export const transitionEffects = { departure: timeStop, arrival: manaBurst };
export { groundSlam };
