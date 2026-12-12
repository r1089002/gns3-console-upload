import assert from 'node:assert/strict';
import test from 'node:test';
import {stagePAN} from '../pan-upload-core.mjs';

const command = 'set address QA-LAB ip-netmask 192.0.2.1/32';
const defaultSerialTimeout = 20_000;

function fixture({model = 'PA-220', replyMs = 27_000, result = 'OK', replyId = 8, commitReplyMs = 0} = {}) {
  const expectedDevice = {model, hostname:model, version:model === 'PA-220' ? '10.2.0' : '10.1.3', serial:'0100000008'};
  const sent = [];
  let prompt = `admin@${model}>`;
  const exchange = async (input, {timeoutMs = defaultSerialTimeout} = {}) => {
    sent.push(input);
    const echo = `${prompt} ${input}\n`;
    let response;
    switch (input) {
      case 'show system info':
        response = `hostname: ${model}\nmodel: ${model}\nserial: ${expectedDevice.serial}\nsw-version: ${expectedDevice.version}\n`;
        break;
      case 'show config diff':
      case 'set cli scripting-mode on':
      case 'set cli scripting-mode off':
        response = '';
        break;
      case 'configure':
        prompt = `admin@${model}#`;
        response = 'Entering configuration mode\n[edit]\n';
        break;
      case command:
        response = '[edit]\n';
        break;
      case 'validate full':
        response = 'Validate job enqueued with jobid 8\n8\n[edit]\n';
        break;
      case 'run show jobs id 8':
        if (replyMs >= timeoutMs) throw Object.assign(Error('console timed out'), {code:'SERIAL_TIMEOUT'});
        response = `2026/12/11 02:27:00 02:27:01 ${replyId} Validate FIN ${result} 02:30:25\n[edit]\n`;
        break;
      case 'commit':
        if (commitReplyMs >= timeoutMs) throw Object.assign(Error('console timed out'), {code:'SERIAL_TIMEOUT'});
        response = 'Commit job 9 is in progress.\nConfiguration committed successfully\n[edit]\n';
        break;
      case 'run show jobs id 9':
        response = '9 Commit FIN OK\n[edit]\n';
        break;
      case 'exit':
        prompt = `admin@${model}>`;
        response = '';
        break;
      default:
        throw Error(`Unexpected fixture command ${input}`);
    }
    return echo + response + prompt;
  };
  return {
    sent,
    stage: (commitAfterStage = false) => stagePAN([command], exchange, {
      expectedDevice, validateAfterStage:true, commitAfterStage, canCommit:()=>true,
    }),
  };
}

test('PA-220 can read the original validation job after a reply slower than the serial default', async () => {
  const {stage,sent} = fixture();
  assert.deepEqual(await stage(), {count:1, validated:true});
  assert.equal(sent.filter(line => line === 'validate full').length, 1);
  assert.equal(sent.filter(line => line === 'run show jobs id 8').length, 1);
  assert.ok(!sent.includes('commit'));
});

test('PA-440 keeps the existing validation query limit', async () => {
  const {stage,sent} = fixture({model:'PA-440'});
  await assert.rejects(stage(), {code:'PAN_EXCHANGE'});
  assert.ok(!sent.includes('commit'));
});

test('delayed failure or a foreign job still cannot trigger a commit', async () => {
  for (const options of [{result:'FAIL'}, {replyId:7}]) {
    const {stage,sent} = fixture(options);
    await assert.rejects(stage(true), {code:'PAN_VALIDATION'});
    assert.ok(!sent.includes('commit'));
  }
});

test('the PA-220 can confirm a commit that takes more than five minutes without resending it', async () => {
  const {stage,sent} = fixture({replyMs:0, commitReplyMs:313_000});
  assert.deepEqual(await stage(true), {count:1, validated:true, jobId:'9', operationalPrompt:'admin@PA-220>'});
  assert.equal(sent.filter(line => line === 'commit').length,1);
  assert.equal(sent.filter(line => line === 'run show jobs id 9').length,1);
});

test('the PA-440 keeps the existing commit response limit and does not resend a timed-out commit', async () => {
  const {stage,sent} = fixture({model:'PA-440', replyMs:0, commitReplyMs:313_000});
  await assert.rejects(stage(true), {code:'PAN_EXCHANGE'});
  assert.equal(sent.filter(line => line === 'commit').length,1);
  assert.ok(!sent.includes('run show jobs id 9'));
});
