'use strict';
// v3.213 The pairing checkbox "allow remote control from this machine" is a ONE-SHOT flag: the first 'paired' event
// consumes it (it fires for the inviter and for the joiner alike), so it can never leak into a later pairing.
function bindPairFlag(link) {
  let on = false;
  link.on('paired', (dev) => {
    const wanted = on; on = false;
    if (wanted && dev && dev.kind !== 'controller') link.setAllowRemoteDesktop(dev.pub, true);
  });
  return { set: (v) => { on = v === true; }, get: () => on };
}
module.exports = { bindPairFlag };
