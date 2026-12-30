import test from 'node:test';
import assert from 'node:assert/strict';
import {browserOptions} from '../camera-call.mjs';

// Launching the installed Google Chrome makes macOS treat it as already open,
// so clicking Chrome only activates the invisible camera-call process.
test('the camera call never launches the installed Google Chrome',()=>{
  assert.equal(browserOptions.headless,true);
  assert.equal(browserOptions.channel,undefined);
  assert.equal(browserOptions.executablePath,undefined);
});
