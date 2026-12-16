import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {panManagementReview, panSiteIssue, physicalPBFIssue} from '../pan-24fa.mjs';
import {preparePAN} from '../pan-upload-core.mjs';
import {preparePANUploadProfiles, preparePa440101} from '../pan-pa440-101.mjs';

const sites = {
  'FW-BRU':['172.16.4.1/30', '10.4.6.66/32', '192.168.1.2/24', 'loopback 10.4.6.66'],
  'FW-NY':['172.16.3.6/30', '10.1.6.65/32', '192.168.1.1/24', 'loopback 10.1.6.65'],
};
const host = 'set deviceconfig system hostname ';
const v3 = 'set deviceconfig system snmp-setting access-setting version v3 ';
const lines = ([ethernet, loopback]) => [
  'set network interface ethernet ethernet1/1 layer3 ip ' + ethernet,
  'set network interface loopback units loopback.1 ip ' + loopback,
  'set zone Transit network layer3 ethernet1/1',
  'set network virtual-router default interface ethernet1/1',
  'set network virtual-router default protocol ospf enable no',
];

async function rejected(commands, target) {
  assert.ok(panSiteIssue(commands, target));
  assert.equal(await preparePa440101(commands, target), null);
  const profiles = await preparePANUploadProfiles(commands, target, '11.2.5');
  assert.ok(profiles.every(profile => profile.commands === null));
}

for (const [site, addresses] of Object.entries(sites)) {
  const other = site === 'FW-BRU' ? 'FW-NY' : 'FW-BRU';
  const [ethernet, loopback, ...rest] = lines(addresses);
  const [oppositeEthernet, oppositeLoopback] = lines(sites[other]);
  test(site + ' accepts a matching 24Fa SET with or without a hostname', async () => {
    for (const commands of [lines(addresses), [host + site, loopback, ethernet, ...rest]]) {
      assert.equal(panSiteIssue(commands, site), null);
      const [a, b, vm] = await preparePANUploadProfiles(commands, site, '11.2.5');
      assert.equal(a.commands[0], host + site);
      assert.deepEqual(a.commands, b.commands);
      assert.deepEqual(vm.commands, commands);
      assert.equal(panSiteIssue(b.commands, site), null);
      await rejected(commands, other);
    }
  });

  test(site + ' blocks mismatched, missing or ambiguous identity on all three profiles', async () => {
    for (const identity of [
      [oppositeEthernet, loopback], [ethernet, oppositeLoopback], [ethernet], [loopback],
      [host + site, oppositeEthernet, oppositeLoopback], [host + other, ethernet, loopback],
      [ethernet, ethernet, loopback], [ethernet, loopback, loopback],
      [ethernet, loopback, oppositeEthernet.replace('ethernet1/1', '"ethernet1/1"')],
      [ethernet, loopback, oppositeLoopback.replaceAll(' ', '  ')],
      [ethernet + ' extra', loopback], [ethernet, loopback.replace('/32','/24')],
    ]) await rejected([...identity, ...rest], site);
    assert.ok(panSiteIssue(rest, site));
  });

  test(site + ' checks a manual full SET and recognises conflicting single console commands', () => {
    const source = preparePAN(['# handmatige bron', ethernet, loopback, ...rest].join('\r\n'));
    assert.equal(panSiteIssue(source, site), null);
    assert.ok(panSiteIssue(source, other));
    for (const command of [oppositeEthernet, oppositeLoopback, host + other]) {
      assert.ok(panSiteIssue([command], site, {singleLine:true}));
    }
    for (const command of [ethernet, loopback, host + site, 'set cli pager off']) {
      assert.equal(panSiteIssue([command], site, {singleLine:true}), null);
    }
  });

  test(site + ' provides only a local MGT and SNMP checklist and keeps the command list intact', () => {
    const commands = Object.freeze([...lines(addresses), v3 + 'views ExampleName view iso option include']);
    const text = panManagementReview(commands, site).join(' ');
    assert.ok(text.includes(addresses[2]) && text.includes(addresses[3]));
    assert.match(text, /geen MGT-adres.*geen gebruiker/);
    assert.doesNotMatch(text, /172\.16\.1\.1\b/);
    if (site === 'FW-NY') assert.match(text, /FW-BRU.*PBF.*GRE/);
    assert.doesNotMatch(text, /ExampleName|set deviceconfig/);
    const explicit = panManagementReview([...commands, v3 + 'users ExampleUser view ExampleName',
      'set deviceconfig system ip-address 192.0.2.33'], site).join(' ');
    assert.match(explicit, /bevat MGT-instellingen.*bevat SNMPv3-gebruikersregels/);
    assert.doesNotMatch(explicit, /192\.0\.2\.33|ExampleUser|ExampleName/);
  });

  const cache = process.env.PAN_REVIEWED_SET_DIR;
  test(site + ' reviewed cache cannot be relabelled, even after removing both addresses',
    {skip:cache ? false : 'Set PAN_REVIEWED_SET_DIR for the local sanitized SET files'}, async () => {
      const commands = preparePAN(await readFile(join(cache, site + '.set'), 'utf8'));
      assert.equal(panSiteIssue(commands, site), null);
      const pbf = list => list.filter(line => line.startsWith('set rulebase pbf '));
      for (const profile of await preparePANUploadProfiles(commands, site, '11.2.5')) {
        assert.deepEqual(pbf(profile.commands), pbf(commands));
        if (profile.id !== 'native') {
          const issue = physicalPBFIssue(profile.commands, site);
          if (site === 'FW-BRU' && !pbf(commands).length) assert.match(issue, /PBF/);
          else assert.equal(issue, null);
        }
      }
      await rejected(commands, other);
      await rejected([host + other, ...commands], other);
      await rejected(commands.filter(line => line !== ethernet && line !== loopback), site);
    });
}

test('the 24Fa PBF policy keeps its tunnel, next hop and service on both hardware releases', async () => {
  const prefix = 'set rulebase pbf rules Example ';
  const pbf = [
    'from zone Transit', 'source 192.0.2.10', 'destination 198.51.100.10', 'service TestSNMP',
    'application any', 'action forward egress-interface tunnel.2', 'action forward nexthop ip-address 203.0.113.1',
  ].map(part => prefix + part);
  const dependencies = [
    'set service TestSNMP protocol udp port 161',
    'set network interface tunnel units tunnel.2 ip 203.0.113.2/30',
    'set zone Transit network layer3 ethernet1/1',
    'set zone GRE network layer3 tunnel.2',
    'set network virtual-router default interface [ ethernet1/1 tunnel.2 ]',
    'set network virtual-router default protocol ospf enable no',
  ];
  const source = [...lines(sites['FW-BRU']).slice(0,2), ...dependencies, ...pbf];
  const profiles = await preparePANUploadProfiles(source, 'FW-BRU', '11.2.5');
  for (const train of ['10.1', '10.2']) {
    const profile = profiles.find(p => p.train === train);
    assert.deepEqual(profile.models.slice().sort(), ['PA-220', 'PA-440']);
    assert.deepEqual(profile.commands.filter(line => line.startsWith('set rulebase pbf ')), pbf);
    const first = profile.commands.indexOf(pbf[0]);
    assert.ok(dependencies.every(line => profile.commands.slice(0, first).includes(line)));
  }
  assert.deepEqual(profiles.find(p => p.id === 'native').commands, source);
});

test('USB requires a complete BRU monitoring policy that matches its server, service, loopback and GRE peer', () => {
  const prefix = 'set rulebase pbf rules ZBX-NY-LO-GRE ';
  const pbf = [
    'from zone TRUST', 'source 192.0.2.10', 'destination 10.1.6.65', 'service CSN-SNMP-UDP161',
    'application any', 'action forward egress-interface tunnel.2', 'action forward nexthop ip-address 203.0.113.1',
  ].map(part => prefix + part);
  const dependencies = [
    'set service CSN-SNMP-UDP161 protocol udp port 161',
    'set network interface tunnel units tunnel.2 ip 203.0.113.2/30',
    'set rulebase security rules S02-MONITOR source 192.0.2.10',
  ];
  const complete = [...dependencies, ...pbf];
  assert.equal(physicalPBFIssue(complete, 'FW-BRU'), null);
  assert.equal(physicalPBFIssue([...dependencies, ...pbf.slice().reverse()], 'FW-BRU'), null);
  assert.equal(physicalPBFIssue(dependencies, 'FW-NY'), null);
  assert.ok(physicalPBFIssue(complete, 'FW-NY'));
  for (const omitted of complete) assert.ok(physicalPBFIssue(complete.filter(line => line !== omitted), 'FW-BRU'));
  for (const [value, wrong] of [['203.0.113.1', '203.0.113.2'], ['203.0.113.2/30','203.0.113.3/30'],
    ['10.1.6.65', '192.0.2.9'], ['port 161', 'port 162'], ['forward egress-interface tunnel.2', 'forward egress-interface tunnel.1'],
    ['source 192.0.2.10', 'source any']]) {
    assert.ok(physicalPBFIssue(complete.map(s => s.replace(value, wrong)), 'FW-BRU'));
  }
  assert.ok(physicalPBFIssue([...complete, prefix + 'disabled yes'], 'FW-BRU'));
  assert.ok(physicalPBFIssue([...complete, pbf[0]], 'FW-BRU'));
});
