import assert from 'node:assert/strict';
import test from 'node:test';
import {preparePANUploadProfiles, preparePa440101} from '../pan-pa440-101.mjs';

const base = [
  'set network interface ethernet ethernet1/1 layer3 ip 192.0.2.1/24',
  'set zone Transit network layer3 ethernet1/1',
  'set network virtual-router default protocol ospf enable no',
  'set rulebase security rules Test action deny',
];
const host = 'set deviceconfig system hostname ';
for (const target of ['FW-BRU', 'FW-NY']) {
  test(target + ' gets its canonical name exactly once on each hardware train, without MGT changes', async () => {
    for (const names of [[], [host + target], [host + '"' + target.toLowerCase().replace('-', '_') + '"']]) {
      const source = [...base, ...names];
      const [a,b,native] = await preparePANUploadProfiles(source, target, '11.2.5');
      assert.deepEqual(a.commands, [host + target, ...base]);
      assert.deepEqual(b.commands, a.commands);
      assert.deepEqual(native.commands, source);
      assert.deepEqual(await preparePa440101(source, target), a.commands);
    }
  });
}

test('a contradictory or ambiguous source cannot fall back to the VM profile', async () => {
  for (const names of [[host + 'FW-NY'], ['set  deviceconfig  system hostname "FW-NY"'],
    [host + 'FW-BRU', host + 'FW-BRU'], [host + 'FW-BRU extra'], ['set deviceconfig system host-name FW-NY']]) {
    const source = [...base, ...names];
    assert.equal(await preparePa440101(source, 'FW-BRU'), null);
    const profiles = await preparePANUploadProfiles(source, 'FW-BRU', '11.2.5');
    assert.ok(profiles.every(p => p.commands === null));
  }
});

test('warns about SNMP views without a USB user and preserves the view verbatim', async () => {
  const prefix = 'set deviceconfig system snmp-setting access-setting version v3 ';
  const view = prefix + 'views Monitor view iso option include';
  const [profile] = await preparePANUploadProfiles([...base,view], 'FW-NY', '11.2');
  assert.ok(profile.commands.includes(view));
  assert.match(profile.note, /SNMPv3.*gebruiker/);
  const [complete] = await preparePANUploadProfiles([...base,view,prefix+'users Lab view Monitor'], 'FW-NY', '11.2');
  assert.doesNotMatch(complete.note, /SNMPv3/);
});

test('combines ipaddr identities by gateway and side even for a reordered cache', async () => {
  const g = 'set network ike gateway IKE-NY-BRU ';
  const source = [...base, g+'peer-id id 192.0.2.2', g+'local-id type ipaddr',
    g+'peer-id type ipaddr', g+'local-id id 192.0.2.1'];
  const [p] = await preparePANUploadProfiles(source, 'FW-BRU', '11.2');
  assert.deepEqual(p.commands.filter(c => c.startsWith(g)), [
    g+'peer-id type ipaddr id 192.0.2.2', g+'local-id type ipaddr id 192.0.2.1']);
  assert.equal(await preparePa440101([...source,g+'peer-id id 192.0.2.3'], 'FW-BRU'), null);
});
