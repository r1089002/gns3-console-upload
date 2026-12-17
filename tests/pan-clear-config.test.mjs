import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPANCleanConfig, clearPANConfig, inspectPANConsole, isPrivatePANCommand, makePANCleanBanner } from '../pan-upload-core.mjs';

test('bouwt de verplichte meerregelige labbanner met herstelstappen', () => {
  const banner = makePANCleanBanner('Fixture123!');
  assert.match(banner, /^#{61}\nDeze Palo Alto staat nu op een Clean-Install-Configuration\.xml\n\nlogin: admin\nwachtwoord: Fixture123!/);
  assert.match(banner, /\n1\. load config from Clean-Install-Configuration\.xml\n2\. commit\n/);
  assert.equal(isPrivatePANCommand('set deviceconfig system login-banner'), true);
  for (const password of [undefined, '', 'bad\nvalue', 'bad"value', 'bad\\value']) {
    assert.throws(() => makePANCleanBanner(password), {code:'PAN_BANNER'});
  }
});

const device = {hostname:'FW-BRU', model:'PA-440', version:'10.1.3', serial:'0000003796'};
const snapshot = 'Clean-Install-Configuration';
const load = `load config from ${snapshot}`;

function oldHostnameConsole({afterExit = 'admin@FW_Bru>', reported = 'FW_Bru', model = 'PA-440'} = {}) {
  const commands = [];
  const exchange = async command => {
    commands.push(command);
    if (command === 'exit') return 'exit\nExiting configuration mode\n' + afterExit;
    if (command.startsWith('set cli ')) return command + '\nadmin@FW_Bru>';
    assert.equal(command, 'show system info');
    return `${command}\nhostname: ${reported}\nmodel: ${model}\nsw-version: 10.1.3\nserial: MOCK42\nadmin@FW_Bru>`;
  };
  return {commands, inspect:prompt => inspectPANConsole(exchange, prompt, {model:'PA-440'})};
}

for (const suffix of ['#', '>']) {
  test(`controleert de oude USB-hostnaam vanaf ${suffix} zonder de kandidaat te wijzigen`, async () => {
    const {commands, inspect} = oldHostnameConsole();
    const {device, prompt} = await inspect('admin@FW_Bru' + suffix);
    assert.equal(prompt.text, 'admin@FW_Bru>');
    assert.equal(device.hostname, 'FW_Bru');
    assert.equal(device.serial, 'MOCK42');
    assert.equal(commands.includes('exit'), suffix === '#');
    assert.equal(commands.at(-1), 'show system info');
    assert.ok(commands.every(command => /^(?:exit$|set cli |show system info$)/.test(command)));
  });
}

for (const afterExit of ['admin@FW-NY>', 'other@FW_Bru>', 'admin@FW_Bru#']) {
  test(`stopt bij een onverwachte prompt na exit (${afterExit})`, async () => {
    const {commands, inspect} = oldHostnameConsole({afterExit});
    await assert.rejects(inspect('admin@FW_Bru#'), {code:'PAN_IDENTITY'});
    assert.deepEqual(commands, ['exit']);
  });
}

test('een oude racknaam laat geen afwijkend systeemantwoord of ander model toe', async () => {
  await assert.rejects(oldHostnameConsole({reported:'FW-NY'}).inspect('admin@FW_Bru>'), {code:'PAN_IDENTITY'});
  await assert.rejects(oldHostnameConsole({model:'PA-220'}).inspect('admin@FW_Bru>'), {code:'PAN_MODEL'});
});

function consoleFixture({overrides = {}, canCommit = () => true, expectedDevice, attachedDevice = device, ztp} = {}) {
  const commands = [];
  let prompt = 'admin@FW-BRU>';
  const responses = {
    'show system info': () => `hostname: ${attachedDevice.hostname}\nmodel: ${attachedDevice.model}\nsw-version: ${attachedDevice.version}\nserial: ${attachedDevice.serial}` +
      (ztp === undefined ? '' : `\nzero-touch-provisioning: ${ztp}`),
    configure: () => { prompt = 'admin@FW-BRU#'; return 'Entering configuration mode\n[edit]'; },
    'load config from ?': `${snapshot}   2026/12/17 14:25:00       2.0K\n<value>              Filename\nInvalid syntax.\n[edit]`,
    [load]: `Config loaded from ${snapshot}\n[edit]`,
    'show deviceconfig system': 'system {\n  hostname PA-440;\n}\n[edit]',
    'show network interface ethernet': 'ethernet;\n[edit]',
    commit: () => {
      prompt = 'admin@PA-440#';
      return 'Commit job 42 is in progress. Use Ctrl+C to return to command prompt\nConfiguration committed successfully\n[edit]';
    },
    'run show jobs id 42': '2026/12/10 14:25:15 14:25:16 42 Commit FIN OK 14:25:57\n[edit]',
    'run show config diff': 'No configuration changes.\n[edit]',
    exit: () => { prompt = `${prompt.slice(0, -1)}>`; return ''; },
    ...overrides,
  };
  const exchange = async command => {
    commands.push(command);
    assert.ok(Object.hasOwn(responses, command), `Onverwachte opdracht ${command}`);
    const echo = `${prompt} ${command}`;
    const reply = typeof responses[command] === 'function' ? responses[command]() : responses[command];
    return `${echo}\n${reply}\n${prompt}`;
  };
  return {commands, run: () => clearPANConfig(exchange, {expectedDevice:expectedDevice ?? attachedDevice, canCommit})};
}

for (const model of ['PA-440', 'PA-220']) {
  test(`laadt, leest uit en bevestigt één normale commitjob op ${model}`, async () => {
    const attachedDevice = {...device, model, version:model === 'PA-220' ? '10.2.0' : device.version};
    const {commands, run} = consoleFixture({attachedDevice});
    assert.deepEqual(await run(), {jobId:'42', operationalPrompt:'admin@PA-440>'});
    assert.deepEqual(commands, [
      'show system info', 'configure', 'load config from ?', load, 'show deviceconfig system', 'show network interface ethernet',
      'commit', 'run show jobs id 42', 'exit',
    ]);
  });
}

test('ZTP verhindert het laden van de blanco snapshot vóór elke configuratiewijziging', async () => {
  const {commands, run} = consoleFixture({ztp:'In Progress'});
  await assert.rejects(run, {code:'PAN_ZTP'});
  assert.deepEqual(commands, ['show system info']);
});

test('ZTP verhindert Maak blanco XML al bij de identiteitscontrole', async () => {
  const sent = [];
  const exchange = async command => {
    sent.push(command);
    assert.equal(command, 'show system info');
    return `show system info\nhostname: ${device.hostname}\nmodel: ${device.model}\nsw-version: ${device.version}\nserial: ${device.serial}\nzero-touch-provisioning: In Progress\nadmin@${device.hostname}>`;
  };
  await assert.rejects(buildPANCleanConfig(exchange, {expectedDevice:device, canCommit:() => true}), {code:'PAN_ZTP'});
  assert.deepEqual(sent, ['show system info']);
});

test('probeert alleen de XML-naamvariant als PAN-OS meldt dat de snapshot ontbreekt', async () => {
  const {commands, run} = consoleFixture({overrides:{
    'load config from ?':'Invalid syntax.\n[edit]',
    [load]: 'File not found.\n[edit]',
    [`${load}.xml`]: `Config loaded from ${snapshot}.xml\n[edit]`,
  }});
  assert.deepEqual(await run(), {jobId:'42', operationalPrompt:'admin@PA-440>'});
  assert.deepEqual(commands.slice(2, 5), ['load config from ?', load, `${load}.xml`]);
});

for (const [label, options, code, lastAllowed] of [
  ['commit geblokkeerd', {canCommit:() => false}, 'PAN_COMMIT_BLOCKED', null],
  ['ander serienummer', {expectedDevice:{...device, serial:'0000001234'}}, 'PAN_IDENTITY', null],
  ['laden mislukt', {overrides:{[load]:'Error loading config.\n[edit]'}}, 'PAN_SNAPSHOT', load],
  ['uitlezen mislukt', {overrides:{'show deviceconfig system':'Invalid syntax.\n[edit]'}}, 'PAN_SNAPSHOT', 'show deviceconfig system'],
  ['commit afgekeurd', {overrides:{'run show jobs id 42':'42 Commit FIN FAIL\n[edit]'}}, 'PAN_COMMIT', 'run show jobs id 42'],
  ['verkeerde commitjob', {overrides:{'run show jobs id 42':'43 Commit FIN OK\n[edit]'}}, 'PAN_COMMIT', 'run show jobs id 42'],
]) {
  test(label, async () => {
    const {commands, run} = consoleFixture(options);
    await assert.rejects(run, {code});
    if (lastAllowed) assert.equal(commands.filter(command => command !== 'exit').at(-1), lastAllowed);
    else assert.ok(!commands.includes('configure'));
  });
}

test('controleert de blokkering opnieuw vlak voor commit', async () => {
  let allowed = true;
  const {commands, run} = consoleFixture({canCommit:() => allowed, overrides:{
    'show network interface ethernet': () => { allowed = false; return 'ethernet;\n[edit]'; },
  }});
  await assert.rejects(run, {code:'PAN_COMMIT_BLOCKED'});
  assert.ok(!commands.includes('commit'));
});

test('bevestigt een al actieve snapshot met een lege diff', async () => {
  const {commands, run} = consoleFixture({overrides:{
    commit:'There are no changes to commit.\n[edit]',
  }});
  assert.deepEqual(await run(), {jobId:null, operationalPrompt:'admin@FW-BRU>'});
  assert.ok(commands.includes('run show config diff'));
  assert.equal(commands.filter(command => command === 'commit').length, 1);
  assert.ok(!commands.includes('validate full'));
  assert.ok(!commands.includes('run show jobs id 42'));
});

test('weigert geen-wijzigingen wanneer de kandidaat toch afwijkt', async () => {
  const {commands, run} = consoleFixture({overrides:{
    commit:'There are no changes to commit.\n[edit]',
    'run show config diff':'+ hostname PA-440;\n[edit]',
  }});
  await assert.rejects(run, {code:'PAN_COMMIT'});
  assert.equal(commands.filter(command => command === 'commit').length, 1);
});

test('een onherkenbare commitrespons leidt niet tot herhaalde commits', async () => {
  const {commands, run} = consoleFixture({overrides:{commit:'Server error : validation failed\n[edit]'}});
  await assert.rejects(run, {code:'PAN_COMMIT'});
  assert.equal(commands.filter(command => command === 'commit').length, 1);
  assert.ok(!commands.includes('run show config diff'));
});


test('a missing blank XML is reported separately after checking both filenames, without committing', async () => {
  const {commands, run} = consoleFixture({overrides:{
    'load config from ?':'Invalid syntax.\n[edit]',
    [load]:'File not found.\n[edit]',
    [`${load}.xml`]:'File not found.\n[edit]',
  }});
  await assert.rejects(run, {code:'PAN_SNAPSHOT', message:/Clean-Install-Configuration\.xml ontbreekt.*Maak blanco XML/});
  assert.deepEqual(commands.slice(2, 5), ['load config from ?', load, `${load}.xml`]);
  assert.ok(!commands.includes('validate full'));
  assert.ok(!commands.includes('commit'));
});


test('recognized filename list stops before loading if the clean snapshot is absent', async () => {
  const {commands, run} = consoleFixture({overrides:{
    'load config from ?':'running-config.xml   2026/12/17 14:25:00       8.5K\n<value>              Filename\nInvalid syntax.\n[edit]',
  }});
  await assert.rejects(run, {code:'PAN_SNAPSHOT', message:/Clean-Install-Configuration\.xml ontbreekt/});
  assert.deepEqual(commands, ['show system info', 'configure', 'load config from ?', 'exit']);
});

test('recognized filename list selects the existing XML filename without a failed bare-name load', async () => {
  const {commands, run} = consoleFixture({overrides:{
    'load config from ?':`${snapshot}.xml   2026/12/17 14:25:00       2.0K\n<value>              Filename\nInvalid syntax.\n[edit]`,
    [`${load}.xml`]:`Config loaded from ${snapshot}.xml\n[edit]`,
  }});
  assert.deepEqual(await run(), {jobId:'42', operationalPrompt:'admin@PA-440>'});
  assert.deepEqual(commands.slice(2,4), ['load config from ?', `${load}.xml`]);
  assert.ok(!commands.includes(load));
});
