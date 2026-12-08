import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareCatalyst2960} from '../ios-catalyst2960.mjs';
import {prepareRack4Core} from '../ios-rack4-core.mjs';
import {prepareRunning,sendIOS} from '../upload-core.mjs';

const trunk = [
 ' switchport trunk allowed vlan 10,20,100,200,1000',
 ' switchport trunk native vlan 1000',
 ' switchport mode trunk',
];
const parking = [' switchport access vlan 999', ' switchport mode access', ' shutdown'];

function rackSource() {
 const ports = Array.from({length:48}, (_, index) => {
  const number = index + 1;
  const settings = number >= 47 ? [...trunk, ' channel-group 1 mode active'] :
   [3,4].includes(number) ? trunk : parking;
  return ['interface GigabitEthernet0/0/' + number, ...settings, '!'];
 });
 return ['version 15.2', 'hostname SW-BRU-CORE1', 'interface Port-channel1', ...trunk, '!',
  ...ports.flat(), 'end', 'copy running-config startup-config', ''].join('\n');
}

function accessSource() {
 const ports = Array.from({length:24}, (_, index) => {
  const number = index + 1;
  return ['interface FastEthernet0/' + number, ...(number >= 23 ? trunk : parking), '!'];
 });
 return ['version 15.0', 'hostname SW-BRU-ACC2', ...ports.flat(), 'end', ''].join('\n');
}

function rackPlan() {
 const translated = prepareRack4Core(rackSource(), 'SW-BRU-CORE1', 3);
 return {...prepareRunning(translated.config, {excludeVersionHeader:true}),
  interfaceAdmin:translated.interfaceAdmin, parkingRanges:translated.parkingRanges};
}

function portCommands(commands, name) {
 const begin = commands.indexOf('interface ' + name);
 assert.ok(begin >= 0);
 const end = commands.findIndex((command, index) => index > begin && /^(?:interface |exit$|end$)/.test(command));
 return commands.slice(begin + 1, end);
}

function fixtureIOS({ignoreEnable=false, missingPort=false, duplicatePort=false, staleStartup=false}={}) {
 const hostname = 'SW-BRU-CORE1';
 const physical = new Map(Array.from({length:48}, (_, index) => ['Gi3/0/' + (index + 1), false]));
 physical.set('Po1', false);
 const wire = [];
 let startup = new Map(physical);
 let config = false;
 let currentPort;
 async function exchange(command, options) {
  wire.push(command);
  if (command === 'configure terminal') config = true;
  if (command === 'end') config = false;
  const select = /^interface (GigabitEthernet|Port-channel)(\S+)$/.exec(command);
  if (select) currentPort = (select[1] === 'Port-channel' ? 'Po' : 'Gi') + select[2];
  if (command === 'shutdown' || (command === 'no shutdown' && !ignoreEnable)) {
   physical.set(currentPort, command === 'no shutdown');
  }
  if (command === 'show ip interface brief') {
   assert.equal(config, false);
   assert.equal(options?.pagedRead, true);
   const rows = [...physical].filter(([name]) => !missingPort || name !== 'Gi3/0/4').map(([name, enabled]) =>
    name.padEnd(24) + 'unassigned      YES unset  ' + (enabled ? 'down' : 'administratively down') + '    down');
   if (duplicatePort) rows.push('Gi3/0/4                unassigned      YES unset  down    down');
   return [hostname + '#' + command, ...rows, hostname + '#'].join('\r\n');
  }
  if (command === 'copy running-config startup-config') {
   if (!staleStartup) startup = new Map(physical);
   return 'Building configuration...\r\n[OK]\r\n' + hostname + '#';
  }
  if (/^(?:show startup-config|sh start) \|/.test(command)) {
   assert.equal(config, false);
   assert.equal(options?.pagedRead, true);
   const rows = [...startup].flatMap(([name, enabled]) => [
    'interface ' + name.replace(/^Gi/,'GigabitEthernet').replace(/^Po/,'Port-channel'),
    ...(enabled ? [] : [' shutdown']), '!',
   ]);
   const line = hostname + '#' + command;
   const echo = line.length > 80 ? '$' + line.slice(-79) : line;
   return [echo, 'version 15.2', ...rows, 'end', hostname + '#'].join('\r\n');
  }
  return hostname + (config ? (select || currentPort ? '(config-if)' : '(config)') : '') + '#';
 }
 return {exchange,physical,wire};
}

test('Rack 4 explicitly enables the virtual uplinks and preserves physical parking shutdown', async () => {
 const plan = rackPlan();
 assert.deepEqual(portCommands(plan.commands, 'GigabitEthernet3/0/4'), [
  ...trunk.map(setting => setting.trim()), 'no shutdown',
 ]);
 assert.ok(portCommands(plan.commands, 'GigabitEthernet3/0/25').includes('shutdown'));
 assert.ok(!portCommands(plan.commands, 'GigabitEthernet3/0/25').includes('no shutdown'));
 const target = fixtureIOS();
 const result = await sendIOS(plan,target.exchange,{includeSaveCommands:true});
 assert.equal(target.physical.get('Gi3/0/4'),true);
 assert.equal(target.physical.get('Gi3/0/25'),false);
 assert.equal(result.verifiedInterfaces,49);
 assert.equal(result.saved,true);
 assert.ok(target.wire.indexOf('show ip interface brief') < target.wire.indexOf('copy running-config startup-config'));
 assert.match(target.wire.at(-1), /^(?:show startup-config|sh start) \|/);
});

test('refuses success and skips saving when the physical uplink is still shutdown', async () => {
 const target = fixtureIOS({ignoreEnable:true});
 await assert.rejects(sendIOS(rackPlan(),target.exchange,{includeSaveCommands:true}),
  /Gi3\/0\/4/);
 assert.ok(target.wire.includes('show ip interface brief'));
 assert.ok(!target.wire.includes('copy running-config startup-config'));
});

test('fails closed for missing or duplicate physical port status rows', async () => {
 for (const setup of [{missingPort:true}, {duplicatePort:true}]) {
  const target = fixtureIOS(setup);
  await assert.rejects(sendIOS(rackPlan(),target.exchange,{includeSaveCommands:true}), /Gi3\/0\/4/);
  assert.ok(!target.wire.includes('copy running-config startup-config'));
 }
});

test('does not report a saved upload when startup keeps the old disabled port', async () => {
 const target = fixtureIOS({staleStartup:true});
 await assert.rejects(sendIOS(rackPlan(),target.exchange,{includeSaveCommands:true}),
  /startup-config.*Gi3\/0\/4/i);
 assert.ok(target.wire.includes('copy running-config startup-config'));
});

test('makes the 2960 access uplinks explicit for a complete 24Fa snapshot', () => {
 const translated = prepareCatalyst2960(accessSource(),{compactRanges:true});
 const plan = prepareRunning(translated.config);
 for (const name of ['FastEthernet0/23','FastEthernet0/24']) {
  assert.ok(portCommands(plan.commands,name).includes('no shutdown'),name);
  assert.equal(translated.interfaceAdmin[name],true);
 }
 assert.equal(translated.interfaceAdmin['FastEthernet0/22'],false);
 assert.equal(Object.keys(translated.interfaceAdmin).length,24);
 assert.ok(!plan.commands.some(command => /^interface GigabitEthernet/.test(command)));
 assert.ok(plan.commands.includes('interface range FastEthernet0/1 - 22'));
});

test('does not infer administrative state from a partial config for a named access switch', () => {
 const partial = 'version 15.0\nhostname SW-BRU-ACC2\ninterface FastEthernet0/23\n description Nieuwe tekst\nend\n';
 const translated = prepareCatalyst2960(partial,{compactRanges:true});
 assert.ok(!prepareRunning(translated.config).commands.includes('no shutdown'));
 assert.equal(translated.interfaceAdmin,undefined);
});
