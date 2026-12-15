import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {panManagementReview, panSiteIssue} from '../pan-24fa.mjs';
import {preparePAN} from '../pan-upload-core.mjs';
import {preparePANUploadProfiles, preparePa440101} from '../pan-pa440-101.mjs';

const sites = {
  'FW-BRU':['172.16.4.1/30', '10.4.6.66/32', '192.168.1.2/24', 'externe SNMP-collector via 10.4.6.66'],
  'FW-NY':['172.16.3.6/30', '10.1.6.65/32', '192.168.1.1/24', 'Zabbix rechtstreeks via 172.16.1.1'],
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
      await rejected(commands, other);
      await rejected([host + other, ...commands], other);
      await rejected(commands.filter(line => line !== ethernet && line !== loopback), site);
    });
}
