#!/usr/bin/env node
'use strict';

// Shared AIOL rendering contract: the exact optical ELP/OPD plane and the
// uncertainty-bearing anatomical IOL envelope must remain separate objects.

const fs = require('fs');
const path = require('path');

function assert(ok, message) {
  if (!ok) throw new Error(message);
}

const cornea = fs.readFileSync(
  path.join(__dirname, '../render/corneaVisualization.js'), 'utf8'
);
const triptych = fs.readFileSync(
  path.join(__dirname, '../render/anteriorSegmentTriptych.js'), 'utf8'
);

assert(/const IOL_Z_um\s*=\s*-ELP_mm_real \* 1000/.test(cornea),
  'authoritative optical ELP plane is missing');
assert(/const IOL_Z_ANT_um\s*=\s*-ANATOMIC_ANTERIOR_mm \* 1000/.test(cornea),
  'anatomical anterior surface is not independent from optical ELP');
assert(/const IOL_Z_POST_um\s*=\s*-ANATOMIC_POSTERIOR_mm \* 1000/.test(cornea),
  'anatomical posterior surface is missing');
assert(/iolZphase/.test(cornea)
  && /Estimated anatomical IOL anterior surface/.test(cornea)
  && /Estimated anatomical IOL posterior surface/.test(cornea),
  'optical phase sheet and anatomical envelope are not separately traced');
assert(/Optical ELP phase-plane edge/.test(cornea)
  && /Anatomical bridge 95% anterior limit/.test(cornea)
  && /Anatomical bridge 95% posterior limit/.test(cornea),
  'optical/anatomical outlines or uncertainty limits are missing');
assert(/IOL_Z_MID_um \+ tiltZ_root/.test(cornea),
  'haptics are not attached to the anatomical envelope mid-plane');
assert(!/IOL_THICKNESS_um\s*=\s*40/.test(cornea)
  && !/IOL plane thickness cue/.test(cornea),
  'legacy graphical pseudo-thickness is still presented');
assert(/Research estimate, not a postoperative measurement/.test(cornea)
  && /population SD/.test(cornea)
  && /Family unknown: broad multi-family prior/.test(cornea),
  'mandatory anatomical uncertainty disclosure is incomplete');
assert(/separate translucent anatomical-IOL estimate/.test(triptych),
  'triptych does not disclose the anatomical overlay');
assert(/estimated anatomical IOL/.test(triptych)
  && /approximate 95% bridge limits/.test(triptych),
  'triptych key does not distinguish anatomy and uncertainty');

console.log('R435 optical/anatomical IOL render contract OK');
