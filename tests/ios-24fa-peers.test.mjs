import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareC8200L} from '../ios-c8200l.mjs';
import {prepareCatalyst2960} from '../ios-catalyst2960.mjs';
import {prepareRack4Core} from '../ios-rack4-core.mjs';
import {prepareRunning} from '../upload-core.mjs';

const routers = {
  'R-CHI':[
    ['P2P_naar_FW_NY_ethernet1/3 | GNS3 FW-NY:ethernet1/3','P2P_naar_FW-NY_ethernet1/1'],
    ['TRUNK_naar_S_CHI_Fa0/24 | GNS3 S-CHI:GigabitEthernet3/3','TRUNK_naar_S-CHI_Fa0/24'],
    ['P2P_naar_R_NY_Gi0/2 | GNS3 R-NY:GigabitEthernet0/2','P2P_naar_R-NY_Gi0/0/2'],
  ],
  'R-NY':[
    ['P2P_naar_FW_NY_ethernet1/2 | GNS3 FW-NY:ethernet1/2','P2P_naar_FW-NY_ethernet1/2'],
    ['TRUNK_naar_S_NY_Fa0/24 | GNS3 S-NY:GigabitEthernet3/3','TRUNK_naar_S-NY_Fa0/24'],
    ['P2P_naar_R_CHI_Gi0/2 | GNS3 R-CHI:GigabitEthernet0/2','P2P_naar_R-CHI_Gi0/0/2'],
  ],
  'R-Provider':[
    ['P2P_naar_FW_NY | GNS3 FW-NY:ethernet1/4','P2P_naar_FW-NY_ethernet1/3'],
    ['P2P_naar_FW_NY_RESERVE | GNS3 FW-NY:ethernet1/5','P2P_naar_FW-NY_ethernet1/4_RESERVE'],
    ['P2P_naar_FW_BRU | GNS3 FW-BRU:ethernet1/4','P2P_naar_FW-BRU_ethernet1/3'],
    ['P2P_naar_FW_BRU_RESERVE | GNS3 FW-BRU:ethernet1/5','P2P_naar_FW-BRU_ethernet1/4_RESERVE'],
  ],
};

test('24Fa physical C8200L labels match the firewall, access and router ports', () => {
  for (const [host, ports] of Object.entries(routers)) {
    const config = ['hostname ' + host, ...ports.flatMap(([label], n) =>
      [`interface GigabitEthernet0/${n}`, ' description ' + label, ' no shutdown', '!']), 'end'].join('\r\n');
    const expected = ['hostname ' + host, ...ports.flatMap(([,label], n) =>
      [`interface GigabitEthernet0/0/${n}`, ' description ' + label, ' no shutdown', '!']), 'end'].join('\r\n');
    assert.equal(prepareC8200L(config).config, expected);
    assert.equal(prepareC8200L(expected).config, expected);
  }
});

test('24Fa access uplinks point to the physical router or a named core and port, without a stack guess', () => {
  for (const [host, port, before, after] of [
    ['S-CHI',24,'R_CHI_FastEthernet0/1','R-CHI_Gi0/0/1'],
    ['S-NY',24,'R_NY_FastEthernet0/1','R-NY_Gi0/0/1'],
    ['SW-BRU-ACC1',23,'SW-BRU-CORE1_Gi0/0/3','SW-BRU-CORE1_poort_3'],
    ['SW-BRU-ACC1',24,'SW-BRU-CORE2_Gi0/0/3','SW-BRU-CORE2_poort_3'],
    ['SW-BRU-ACC2',23,'SW-BRU-CORE1_Gi0/0/4','SW-BRU-CORE1_poort_4'],
    ['SW-BRU-ACC2',24,'SW-BRU-CORE2_Gi0/0/4','SW-BRU-CORE2_poort_4'],
  ]) {
    const config = `hostname ${host}\ninterface FastEthernet0/${port}\n description TRUNK_naar_${before}\nend\n`;
    assert.equal(prepareCatalyst2960(config).config, config.replace(before, after));
  }
});

function coreSource(n) {
  const trunk = [' switchport trunk allowed vlan 10,20,100,200,1000',
    ' switchport trunk native vlan 1000', ' switchport mode trunk'];
  const ports = Array.from({length:48}, (_, i) => {
    const port = i + 1;
    const body = port === 1 ? [' description P2P_naar_FW_BRU_ethernet1/' + (n + 1), ' no switchport'] :
      port >= 47 ? [` description LACP_Po1_naar_SW-BRU-CORE${3-n}_Gi0/0/47-48`, ...trunk, ' channel-group 1 mode active'] :
        [' switchport access vlan 999', ' switchport mode access', ' shutdown'];
    return ['interface GigabitEthernet0/0/' + port, ...body, '!'];
  });
  return ['hostname SW-BRU-CORE' + n, 'interface Port-channel1', ...trunk, '!', ...ports.flat(), 'end'].join('\n');
}

test('physical CORE2 skips the virtual PAgP recovery pair in every Rack 4 profile', () => {
  const recovery = ['errdisable recovery cause pagp-flap', 'errdisable recovery interval 60'];
  const banner = ['banner motd ^C', ...recovery, '^C'].join('\n');
  const base = 'version 15.2\n' + coreSource(2).replace('interface Port-channel1', `${banner}\ninterface Port-channel1`);
  const raw = base.replace('interface Port-channel1', `${recovery.join('\n')}\ninterface Port-channel1`);
  for (const member of [0,1,2,3,4]) for (const catalyst3750X48P of [false,true]) {
    const options = {catalyst3750X48P,legacyPo1Label:false};
    const translated = prepareRack4Core(raw, 'SW-BRU-CORE2', member, options);
    const reference = prepareRack4Core(base, 'SW-BRU-CORE2', member, options);
    assert.deepEqual(translated.omittedRecovery, recovery);
    assert.ok(translated.config.includes(banner));
    assert.deepEqual(prepareRunning(translated.config).commands, prepareRunning(reference.config).commands);
    assert.deepEqual(translated.interfaceAdmin, reference.interfaceAdmin);
  }
  const withOtherCause = raw.replace(`${recovery[1]}\ninterface Port-channel1`, `errdisable recovery cause bpduguard\n${recovery[1]}\ninterface Port-channel1`);
  const other = prepareRack4Core(withOtherCause, 'SW-BRU-CORE2');
  assert.deepEqual(other.omittedRecovery, [recovery[0]]);
  assert.match(other.config, /^errdisable recovery cause bpduguard\nerrdisable recovery interval 60$/m);
  const core1 = prepareRack4Core(coreSource(1).replace('interface Port-channel1',`${recovery.join('\n')}\ninterface Port-channel1`),'SW-BRU-CORE1');
  assert.deepEqual(core1.omittedRecovery, []);
  assert.ok(core1.config.includes(recovery.join('\n')));
  const intervalOnly = prepareRack4Core(coreSource(2).replace('interface Port-channel1',`${recovery[1]}\ninterface Port-channel1`),'SW-BRU-CORE2');
  assert.deepEqual(intervalOnly.omittedRecovery, []);
  assert.ok(intervalOnly.config.includes(recovery[1]));
});

test('both 24Fa cores use the local selection and keep the peer independent of it', () => {
  for (const n of [1,2]) {
    const host = 'SW-BRU-CORE' + n;
    for (const member of [0,1,2,3,4]) {
      for (const options of [{catalyst3750X48P:true}, {legacyPo1Label:false}]) {
        const {config} = prepareRack4Core(coreSource(n), host, member, options);
        assert.ok(config.includes(`interface GigabitEthernet${member}/0/1\n description P2P_naar_FW-BRU_ethernet1/${n}\n`));
        for (const port of [47,48]) {
          assert.ok(config.includes(`interface GigabitEthernet${member}/0/${port}\n description LACP_Po1_naar_SW-BRU-CORE${3-n}_poorten_47-48\n`));
        }
      }
    }
    const old = coreSource(n).replaceAll('LACP_Po1_naar_', 'Po1_');
    assert.doesNotMatch(prepareRack4Core(old, host, 3, {legacyPo1Label:false}).config, /description Po1_.*_Gi/);
  }
});

test('preserves banner text, other ports, subinterfaces, unknown hosts and custom labels', () => {
  const label = ' description ' + routers['R-CHI'][0][0];
  const config = ['hostname R-CHI', 'banner motd ^C', 'interface Gi0/0', label, '^C',
    'interface Gi0/1', label, 'interface Gi0/0.55', label, 'interface Gi0/0', label + ' custom', 'end'].join('\n');
  const descriptions = text => text.split('\n').filter(line => line.startsWith(' description'));
  assert.deepEqual(descriptions(prepareC8200L(config).config), descriptions(config));
  for (const hostname of ['R-Unknown', 'R-CHI\nhostname R-NY']) {
    const raw = 'hostname ' + hostname + '\ninterface Gi0/0\n' + label + '\nend';
    assert.deepEqual(descriptions(prepareC8200L(raw).config), [label]);
  }
  const wrongPort = 'hostname S-NY\ninterface Fa0/23\n description TRUNK_naar_R_NY_FastEthernet0/1\nend';
  assert.equal(prepareCatalyst2960(wrongPort).config, wrongPort);
});

test('reviewed live and stored labels produce identical physical plans on all seven affected devices', () => {
  for (const n of [1,2]) {
    const host = 'SW-BRU-CORE' + n;
    const original = coreSource(n);
    const corrected = original.replace('FW_BRU_ethernet1/' + (n + 1), 'FW_BRU_ethernet1/' + n);
    assert.deepEqual(prepareRack4Core(corrected, host, n), prepareRack4Core(original, host, n));
  }
  for (const site of ['NY','CHI']) {
    const config = `hostname S-${site}\ninterface FastEthernet0/24\n description TRUNK_naar_R_${site}_GigabitEthernet0/1\nend`;
    assert.equal(prepareCatalyst2960(config).config, config.replace('R_' + site + '_GigabitEthernet0/1','R-' + site + '_Gi0/0/1'));
    const custom = config.replace('0/1\nend','0/1 custom\nend');
    assert.equal(prepareCatalyst2960(custom).config, custom);
  }
  for (const [host,ports] of Object.entries(routers)) {
    const render = current => ['hostname ' + host, ...ports.flatMap(([label],n) => {
      if (current && host.toUpperCase() === 'R-PROVIDER') label = label.replace(/ethernet1\/[45]$/, 'ethernet1/' + (3 + n % 2));
      if (current && host === 'R-CHI' && n === 0) label = label.replaceAll('ethernet1/3','ethernet1/1');
      if (current && n === 1) label = label.replace('GigabitEthernet3/3','FastEthernet0/24');
      return ['interface GigabitEthernet0/' + n, ' description ' + label,'!'];
    }), 'end'].join('\n');
    assert.notEqual(render(true), render(false));
    assert.deepEqual(prepareC8200L(render(true)).config, prepareC8200L(render(false)).config);
  }
});
