import * as bat from '../../vendor/pixelfx/src/fx/critters/bat.js';
import * as bird from '../../vendor/pixelfx/src/fx/critters/bird.js';
import * as butterfly from '../../vendor/pixelfx/src/fx/critters/butterfly.js';
import * as jellyfish from '../../vendor/pixelfx/src/fx/critters/jellyfish.js';
import * as slime from '../../vendor/pixelfx/src/fx/critters/slime.js';
import * as timeStop from '../../vendor/pixelfx/src/fx/arcane/time-stop.js';
import * as manaBurst from '../../vendor/pixelfx/src/fx/arcane/mana-burst.js';
import * as groundSlam from '../../vendor/pixelfx/src/fx/impacts/ground-slam.js';

export const ambientCritters = { bat, bird, butterfly, jellyfish, slime };
export const transitionEffects = { departure: timeStop, arrival: manaBurst };
export { groundSlam };
