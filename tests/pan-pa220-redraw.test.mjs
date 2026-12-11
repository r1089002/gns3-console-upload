import assert from 'node:assert/strict';
import test from 'node:test';
import {preparePAN, stagePAN} from '../pan-upload-core.mjs';

const fixture = {model:'PA-220', version:'10.2.0', hostname:'PA-220', serial:'0123456789'};
const prompt = 'admin@PA-220>';
const padding = '\x1b[K\0\0\0';
const setting = 'set address test ip-netmask 192.0.2.1/32';
const diff = 'show \r' + padding + prompt + ' show config \r' + padding + prompt +
  ' show config diff\r\n' + prompt + ' ';

function simulated(reply) {
  const seen = [];
  const exchange = async command => {
    seen.push(command);
    if (command === 'show system info') return command + '\r\nhostname: PA-220\r\nmodel: PA-220\r\n' +
      'serial: 0123456789\r\nsw-version: 10.2.0\r\n' + prompt;
    if (command === 'show config diff') return reply;
    if (command === 'configure') return 'configure\r\nEntering configuration mode\r\n[edit]\r\nadmin@PA-220#';
    if (command === setting) return command + '\r\n[edit]\r\nadmin@PA-220#';
    throw Error('Unexpected console command');
  };
  return {seen, run:()=>stagePAN([setting], exchange, {expectedDevice:fixture})};
}

test('accepts the observed PA-220 erase-line padding before a redrawn command echo', async () => {
  const {run, seen} = simulated(diff);
  assert.deepEqual(await run(), {count:1});
  assert.deepEqual(seen, ['show system info', 'show config diff', 'configure', setting]);
});

test('redraw handling cannot hide changed candidates, foreign prompts or embedded control bytes', async () => {
  for (const reply of [diff.replace('\r\n', '\r\n+ pending change\r\n'),
    diff.replace('\r\n', '\r\nServer error : rejected\r\n'),
    diff.replace(prompt, 'admin@PA-440>'), diff.replace('config diff','config \0diff'),
    diff.replace(padding,'\0\0\0'),diff.replace(padding,padding+'\0')]) {
    const {run,seen} = simulated(reply);
    await assert.rejects(run(), {code:'PAN_CANDIDATE'});
    assert.deepEqual(seen, ['show system info', 'show config diff']);
  }
  assert.throws(()=>preparePAN(setting + padding), {code:'PAN_INPUT'});
});
