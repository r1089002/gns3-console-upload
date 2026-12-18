import assert from 'node:assert/strict';
import test from 'node:test';
import {PANTranscript} from '../pan-terminal.mjs';

test('PAN-OS login recognizes fragmented prompts and repeated terminal redraws', () => {
  const terminal = new PANTranscript();
  terminal.feed('Boot complete\r\nPA-440 lo');
  terminal.feed('gin:\x1b[K\0\0\0PA-440 login:');
  assert.equal(terminal.login, true);
  assert.equal(terminal.inputPrompt, 'PA-440 login:');

  terminal.beginInput('admin', {password:false});
  terminal.feed('admin\r\nPass');
  terminal.feed('word:\x1b[KPassword:');
  assert.equal(terminal.password, true);
  assert.equal(terminal.inputPrompt, 'Password:');
});

test('a failed PAN-OS login displays the retry prompt and hides the password', () => {
  const terminal = new PANTranscript();
  terminal.feed('Password:');
  const password = 'SyntheticSecret9';
  terminal.beginInput(password, {password:true});
  terminal.feed('Synthetic');
  assert.doesNotMatch(terminal.text, /Synthetic/);
  terminal.feed('Secret9\r\nLogin incorrect\r\nPA-440 login:');
  assert.equal(terminal.login, true);
  assert.equal(terminal.password, false);
  assert.equal(terminal.inputPrompt, 'PA-440 login:');
  assert.match(terminal.text, /Login incorrect/);
  assert.doesNotMatch(terminal.text, /SyntheticSecret9/);
  terminal.beginInput('admin', {password:false});
  terminal.feed('admin\r\nPassword:');
  terminal.beginInput(password, {password:true});
  terminal.feed('admin@PA-440>');
  assert.equal(terminal.inputPrompt, 'admin@PA-440>');
  assert.equal(terminal.login, false);
  assert.equal(terminal.password, false);
  assert.doesNotMatch(terminal.text, /SyntheticSecret9/);
});

test('password changes retain the exact prompt and a password echo is never a prompt', () => {
  const terminal = new PANTranscript();
  terminal.feed('Retype new password:');
  assert.equal(terminal.password, true);
  assert.equal(terminal.inputPrompt, 'Retype new password:');
  terminal.beginInput('admin@PA-440>', {password:true});
  terminal.feed('admin@PA-440>');
  assert.equal(terminal.prompt, '');
  assert.doesNotMatch(terminal.text, /admin@PA-440>/);
  terminal.feed('\r\nPassword:');
  assert.equal(terminal.password, true);
});
