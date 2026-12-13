// v0.2 compatibility module for Node imports. Browsers receive the bundled build of
// src/core/engine.ts at /engine.js (see scripts/build.ts); this file is never served.
export {metrics, clamp, normalize, filterRows, calc, seeded} from '../src/core/engine.ts';
