import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {boundPanSNMP, managedSourceIssue, prepareManagedUpload, privatePANSource} from '../pan-management.mjs';
import {preparePAN, isPrivatePANCommand} from '../pan-upload-core.mjs';
import {preparePANProfileCommands, preparePANUploadProfiles} from '../pan-pa440-101.mjs';

const capturedAt = '2026-01-03T03:04:05.000Z';
const demo = {
  user:'DemoUser', view:'DemoView', authproto:'SHA-256', privproto:'AES',
  auth:'Demo-Auth#123', priv:'Demo-Pr!v@123',
};
const prefix = 'set deviceconfig system ';
const v3 = prefix + 'snmp-setting access-setting version v3 ';
const view = v3 + 'views DemoView view iso ';
const definitions = [view + 'oid 1.3.6.1', view + 'mask 0xf0', view + 'option include'];
const targets = [
  ['FW-BRU', '192.168.1.2', '172.16.4.1/30', '10.4.6.66/32'],
  ['FW-NY', '192.168.1.1', '172.16.3.6/30', '10.1.6.65/32'],
];

for (const [name, address, ethernet, loopback] of targets) {
  const other = name === 'FW-BRU' ? 'FW-NY' : 'FW-BRU';
  const device = {name, id:'test-' + name};
  const payload = {...device, ...demo, capturedAt};
  const bound = boundPanSNMP(payload, device, capturedAt);
  const source = Object.freeze([
    prefix + 'hostname ' + name,
    'set network interface ethernet ethernet1/1 layer3 ip ' + ethernet,
    'set network interface loopback units loopback.1 ip ' + loopback,
    ...definitions,
  ]);

  test(name + ' requires an exact device, capture and private profile', () => {
    assert.equal(bound.user, demo.user);
    for (const change of [
      {id:'other'}, {name:other}, {capturedAt:'2026-01-03T03:04:06Z'},
      {authproto:'SHA'}, {privproto:'DES'}, {user:'a b'}, {user:'a'.repeat(32)}, {view:'two words'},
      {priv:'bad?value'}, {auth:'bad"value'}, {auth:'tooTiny'}, {priv:'123456789\n'},
      {auth:'abc'.repeat(22)}, {auth:null}, {view:''}, {priv:['12345678']},
    ]) assert.equal(boundPanSNMP({...payload, ...change}, device, capturedAt), null);
    assert.equal(boundPanSNMP(null, device, capturedAt), null);
    assert.equal(boundPanSNMP(payload, {}, capturedAt), null);
  });

  test(name + ' adds three MGT and five SNMP commands only to the serial queue', () => {
    const {management, commands} = prepareManagedUpload(source, name, capturedAt, bound);
    assert.deepEqual(commands.slice(0, -8), source);
    assert.deepEqual(commands.slice(-8, -5), [prefix + 'type static', prefix + 'ip-address ' + address, prefix + 'netmask 255.255.255.0']);
    assert.deepEqual(commands.slice(-5), ['view DemoView', 'authproto SHA-256', 'privproto AES',
      'authpwd "' + demo.auth + '"', 'privpwd "' + demo.priv + '"'].map(suffix => v3 + 'users DemoUser ' + suffix));
    assert.deepEqual(preparePAN(commands.join('\n')), commands);
    assert.ok(commands.slice(-5).every(isPrivatePANCommand));
    assert.equal(privatePANSource(source), false);
    assert.equal(privatePANSource(commands), true);
    for (const value of [demo.auth, demo.priv]) assert.ok(!JSON.stringify({management, source}).includes(value));
    assert.equal(management.address, address);
  });

  test(name + ' fails before sending if the profile or its source changes', () => {
    for (const data of [null, {...bound, name:other}, {...bound, view:'Other'}, {...bound, capturedAt:'older'}]) {
      assert.throws(() => prepareManagedUpload(source, name, capturedAt, data),
        error => error.code === 'PAN_PROFILE' && !error.message.includes(demo.auth));
    }
    for (const addition of [
      ...['ip-address 192.0.2.1', 'netmask 255.255.0.0', 'default-gateway 192.0.2.1', 'type dhcp-client',
        'snmp-setting access-setting version v2c', 'service disable-https yes'].map(s => prefix + s),
      v3 + 'users Someone authpwd example', definitions[0], view + 'oid ...',
      v3 + 'views Other view iso option include', 'set mgt-config users Example password-hash example',
    ]) assert.ok(managedSourceIssue([...source, addition], name));
    for (const omitted of definitions) assert.ok(managedSourceIssue(source.filter(line => line !== omitted), name));
    assert.ok(managedSourceIssue(source, other));
    assert.ok(privatePANSource(['set network ike gateway Example authentication pre-shared-key key demo']));
  });

  const cache = process.env.PAN_REVIEWED_SET_DIR;
  test(name + ' preserves all translated SET lines for both models and both releases',
    {skip:cache ? false : 'Set PAN_REVIEWED_SET_DIR for local sanitized files'}, async () => {
      const original = preparePAN(await readFile(join(cache, name + '.set'), 'utf8'));
      assert.ok(!privatePANSource(original));
      const profiles = await preparePANUploadProfiles(original, name, '11.2');
      assert.deepEqual(profiles.find(p => p.id === 'native').commands, original);
      const view = original.find(line => line.startsWith(v3 + 'views ')).slice((v3 + 'views ').length).split(' ')[0];
      for (const model of ['PA-220', 'PA-440']) for (const train of ['10.1', '10.2']) {
        const profile = profiles.find(p => p.train === train && p.models.includes(model));
        const queue = preparePANProfileCommands(profile, 'SampleVPN-1234');
        const result = prepareManagedUpload(queue, name, capturedAt, {...bound, view});
        assert.deepEqual(result.commands.slice(0, -8), queue);
        assert.equal(result.management.address, address);
        assert.equal(privatePANSource(profile.commands), false);
        assert.equal(profile.commands.length + 9, result.commands.length);
      }
    });
}
