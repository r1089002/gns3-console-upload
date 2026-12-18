import assert from 'node:assert/strict';
import test from 'node:test';
import { canDisablePANZtp, disablePANZtp } from '../pan-upload-core.mjs';

const device = {hostname:'PA-440', model:'PA-440', version:'10.1.3', serial:'MOCK42', ztp:'In Progress'};
const question = 'Executing this command will disable Zero Touch Provisioning (ZTP), and remove all logs and configuration.\r\n' +
  'The system will restart in standard mode for regular configuration of the firewall. Are you sure you want to continue? (y or n) ';

function fixture({current = device, reply = question, signal, onRestart} = {}) {
  const sent = [];
  const exchange = async (command, options) => {
    sent.push(command);
    if (command === 'show system info') {
      return `show system info\r\nhostname: ${current.hostname}\r\nmodel: ${current.model}\r\nsw-version: ${current.version}\r\nserial: ${current.serial}\r\nzero-touch-provisioning: ${current.ztp}\r\nadmin@${current.hostname}>`;
    }
    const output = `admin@${current.hostname}> ${command}\r\n${reply}`;
    if (reply === question) assert.ok(options.acceptAdditionalPrompt(output));
    return output;
  };
  const run = () => disablePANZtp(exchange, async input => sent.push(input), {expectedDevice:device, signal, onRestart});
  return {run, sent};
}

test('only a positively identified PA-440 in active ZTP can be recovered automatically', () => {
  assert.ok(canDisablePANZtp(device));
  assert.ok(canDisablePANZtp({...device, ztp:'Enabled'}));
  for (const ztp of ['Disabled', '', undefined, 'Unknown']) assert.equal(canDisablePANZtp({...device, ztp}), false);
  assert.equal(canDisablePANZtp({...device, model:'PA-220'}), false);
});

test('ZTP disable acknowledges the documented confirmation exactly once', async () => {
  let restarting;
  const {run, sent} = fixture({onRestart: current => restarting = current});
  await run();
  assert.deepEqual(restarting, device);
  assert.deepEqual(sent, ['show system info', 'set system ztp disable', 'y\r']);
});

for (const current of [{...device, serial:'MOCK43'}, {...device, ztp:'Disabled'}, {...device, ztp:''}, {...device, model:'PA-220'}]) {
  test(`ZTP disable rejects changed identity or status (${current.serial}, ${current.model}, ${current.ztp})`, async () => {
    const {run, sent} = fixture({current});
    await assert.rejects(run, {code:'PAN_ZTP'});
    assert.deepEqual(sent, ['show system info']);
  });
}

test('ZTP disable does not answer an unrelated confirmation', async () => {
  const {run, sent} = fixture({reply:'Are you sure you want to continue? (y or n)'});
  await assert.rejects(run, {code:'PAN_ZTP'});
  assert.deepEqual(sent, ['show system info', 'set system ztp disable']);
});

test('ZTP disable respects cancellation before sending the confirmation', async () => {
  const stop = new AbortController();
  const {run, sent} = fixture({signal:stop.signal, onRestart:() => stop.abort()});
  await assert.rejects(run, {code:'PAN_ABORTED'});
  assert.deepEqual(sent, ['show system info', 'set system ztp disable']);
});
