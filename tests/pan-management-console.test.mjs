import assert from 'node:assert/strict';
import test from 'node:test';
import {isPrivatePANCommand, stagePAN} from '../pan-upload-core.mjs';
import {prepareManagedUpload} from '../pan-management.mjs';

const bru = '192.168.1.2';
const ny = '192.168.1.1';
const mask = '255.255.255.0';
const profile = {address:bru, username:'fixture.agent', view:'fixture-view', authProto:'SHA-256', privProto:'AES'};
const systemPath = 'set deviceconfig system ';
const snmpPath = systemPath + 'snmp-setting access-setting version v3 ';
const userPath = snmpPath + 'users ' + profile.username + ' ';
const systemRead = 'show config running xpath devices/entry/deviceconfig/system';
const vsysRead = 'show config running xpath devices/entry/vsys/entry';

function upload(address) {
  const name = address === bru ? 'FW-BRU' : 'FW-NY';
  const capturedAt = '2026-01-01T00:00:00Z';
  return prepareManagedUpload([
    systemPath + 'hostname ' + name,
    'set network interface ethernet ethernet1/1 layer3 ip ' + (name === 'FW-BRU' ? '172.16.4.1/30' : '172.16.3.6/30'),
    'set network interface loopback units loopback.1 ip ' + (name === 'FW-BRU' ? '10.4.6.66/32' : '10.1.6.65/32'),
    'set zone fixture network layer3 ethernet1/1',
    snmpPath + 'views fixture-view view ISO oid 1.3.6.1',
    snmpPath + 'views fixture-view view ISO option include',
    snmpPath + 'views fixture-view view ISO mask 0xf0',
  ], name, capturedAt, {
    name, capturedAt, user:profile.username, view:profile.view, authproto:profile.authProto, privproto:profile.privProto,
    auth:'fake-auth-value', priv:'fake-priv-value',
  });
}
const commands = address => upload(address).commands;

// Node has no built-in DOMParser. Map only these exact fixture responses to
// their DOM nodes. Unknown XML is a parser failure, never an empty system.
function element(localName, content = [], attrs = {}) {
  const children = Array.isArray(content) ? content : [];
  const textContent = children.length ? children.map(node => node.textContent).join('') : String(content);
  const attributes = Object.entries(attrs).map(([name,value]) => ' ' + name + '="' + value + '"').join('');
  const body = children.length ? children.map(node => node.outerHTML).join('') : textContent;
  const outerHTML = '<' + localName + attributes + '>' + body + '</' + localName + '>';
  return {
    localName, textContent, outerHTML, children, firstElementChild:children[0],
    getAttribute:name => attrs[name] ?? null, isEqualNode:node => node?.outerHTML === outerHTML,
    querySelector:() => null, querySelectorAll:() => [],
  };
}

const response = (node, status = 'success') => element('response', [element('result', [node])], {status});
const user = (fields = {}, name = profile.username) => element('entry', Object.entries({
  view:profile.view, authproto:profile.authProto, privproto:profile.privProto,
  authpwd:'fake-ciphertext-auth', privpwd:'fake-ciphertext-priv', ...fields,
}).filter(([,value]) => value !== null).map(([field,value]) => element(field,value)), {name});

function system({address = ny, netmask = mask, mode = 'static', users, views = [profile.view], extra = [], version = 'v3'} = {}) {
  const children = [...extra];
  if (mode) children.push(element('type', [element(mode)]));
  if (address) children.push(element('ip-address', address));
  if (netmask) children.push(element('netmask', netmask));
  if (users) {
    const snmp = element(version, [
      element('views', views.map(name => element('entry', [], {name}))), element('users', users),
    ]);
    children.push(element('snmp-setting', [element('access-setting', [element('version', [snmp])])]));
  }
  return element('system', children);
}

function fixture(t, {
  model = 'PA-220', version = '10.2.3', address = bru, before = response(system()),
  after = response(system({address, users:[user()]})), runtime = 'Ip address: ' + address + '\nNetmask: ' + mask,
  dirty, dirtyPassword = false, ztp, fail, noChanges = false, changeHost = false, activeRuleGroup,
  templatePending = '', panoramaStatus = '', templateFailure = '', templateRace = false,
} = {}) {
  const expectedDevice = {model, hostname:model, version, serial:'TEST000003'};
  const prepared = upload(address);
  const identity = {
    hostname:model, model, serial:expectedDevice.serial, 'sw-version':version,
    ...(ztp === undefined ? {} : {'zero-touch-provisioning':ztp}),
  };
  const identityXML = response(element('system', Object.entries(identity).map(([name,value]) => element(name, value))));
  const entry = element('entry', [], {name:'vsys1'});
  if (activeRuleGroup) {
    entry.querySelector = selector => selector === `:scope > rulebase > ${activeRuleGroup} > rules > entry` || selector === ':scope > rulebase';
  }
  const vsys = response(entry);
  const responses = [identityXML, vsys, before, after];
  const parser = globalThis.DOMParser;
  t.after(() => {
    if (parser) globalThis.DOMParser = parser;
    else delete globalThis.DOMParser;
  });
  globalThis.DOMParser = class {
    parseFromString(xml) {
      const root = responses.find(node => node.outerHTML === xml);
      return {
        documentElement:root,
        querySelector:selector => selector === 'parsererror' ? !root : root?.children[0],
      };
    }
  };
  const sent = [];
  let prompt = 'admin@' + model + '>';
  let xml = false;
  let readCount = 0;
  let diffCount = 0;
  let pending = templatePending;
  const exchange = async command => {
    sent.push(command);
    const echo = prompt + ' ' + command + '\n';
    let body;
    if (fail === command) throw Error('fake-serial-echo ' + command);
    switch (command) {
      case 'show system info':
        body = xml ? identityXML.outerHTML : Object.entries(identity).map(([k,v]) => k + ': ' + v).join('\n');
        break;
      case 'show config diff':
      case 'run show config diff':
        diffCount++;
        body = pending ? (templateRace && diffCount > 1 ? '+ different pending change' : pending) :
          diffCount === dirty ? (dirtyPassword ? '+ phash fake-password-hash' : '+ fake-pending-change') : '';
        break;
      case 'show panorama-status': body = panoramaStatus; break;
      case 'set cli op-command-xml-output on': xml = true; break;
      case 'set cli op-command-xml-output off': xml = false; break;
      case systemRead: body = xml && (++readCount === 1 ? before.outerHTML : after.outerHTML); break;
      case vsysRead: body = xml && vsys.outerHTML; break;
      case 'show interface management': body = readCount === 1 ? 'Ip address: ' + ny + '\nNetmask: ' + mask : runtime; break;
      case 'set cli pager off':
      case 'set cli scripting-mode on':
      case 'set cli scripting-mode off':
      case 'delete network':
      case 'delete deviceconfig system route':
        break;
      case 'configure': prompt = 'admin@' + model + '#'; body = 'Entering configuration mode'; break;
      case 'load config from running-config.xml': pending = ''; body = 'Config loaded from running-config.xml'; break;
      case 'set system setting template enable': body = 'Template already enabled'; break;
      case 'set system setting template disable': body = templateFailure || 'Template disabled'; break;
      case 'set system setting shared-policy enable': body = 'Shared policy already enabled'; break;
      case 'set system setting shared-policy disable': body = 'Shared policy disabled'; break;
      case 'validate full': body = noChanges ? 'No configuration changes.' : 'Validate job enqueued with jobid 7'; break;
      case 'run show jobs id 7': body = '7 Validate FIN OK'; break;
      case 'commit':
      case 'commit force':
        body = 'Commit job 8 is in progress.';
        if (changeHost) prompt = 'admin@FW-BRU#';
        break;
      case 'run show jobs id 8': body = '8 Commit FIN OK'; break;
      case 'exit': prompt = prompt.replace('#','>'); break;
      default:
        if (!prepared.commands.includes(command)) throw Error('Unexpected console command');
    }
    return echo + (body ? body + '\n' : '') + (prompt.endsWith('#') ? '[edit]\n' : '') + prompt;
  };
  return {
    sent,
    stage:(options = {}, queue = prepared.commands) => stagePAN(queue, exchange, {
      expectedDevice, identityPrompt:model === 'PA-220' ? 'admin@PA-220>' : undefined,
      fullProfile:true, commitAfterStage:true, canCommit:() => true, management:prepared.management, ...options,
    }),
  };
}

const templateCommands = [
  'set system setting template enable', 'set system setting template disable',
  'set system setting shared-policy enable', 'set system setting shared-policy disable',
];

test('local PA-440 replaces the confirmed incomplete candidate, removes ZTP templates and commits once', async t => {
  const {stage,sent} = fixture(t, {model:'PA-440',version:'10.1.9-h3',ztp:'Disabled',templatePending:'+ pending route'});
  let confirmed = 0;
  await stage({recoverZtpTemplate:true,confirmTemplateRecovery:({device,dirty}) => {
    assert.equal(device.serial,'TEST000003'); assert.equal(dirty,true); confirmed++; return true;
  }});
  assert.equal(confirmed,1);
  assert.deepEqual(sent.filter(command => templateCommands.includes(command)),templateCommands);
  assert.equal(sent.filter(command => command === 'load config from running-config.xml').length,1);
  assert.ok(sent.indexOf('show panorama-status') < sent.indexOf('load config from running-config.xml'));
  assert.ok(sent.indexOf('load config from running-config.xml') < sent.indexOf(templateCommands[0]));
  assert.ok(sent.indexOf(templateCommands.at(-1)) < sent.indexOf('delete network'));
  assert.ok(sent.indexOf('validate full') < sent.indexOf('commit force'));
  assert.equal(sent.filter(command => /^commit/.test(command)).length,1);
});

test('template recovery respects Commit blokkeren', async t => {
  const {stage,sent} = fixture(t, {model:'PA-440',version:'10.1.9-h3',ztp:'Disabled'});
  const result = await stage({recoverZtpTemplate:true,confirmTemplateRecovery:() => true,commitAfterStage:false,canCommit:() => false});
  assert.equal(result.validated,true);
  assert.deepEqual(sent.filter(command => templateCommands.includes(command)),templateCommands);
  assert.ok(!sent.some(command => /^commit/.test(command)));
});

for (const options of [
  {panoramaStatus:'Panorama Server 1 : 192.0.2.1\nConnected : no'},
  {panoramaStatus:'Invalid syntax.'},
  {before:response(system({extra:[element('panorama',[element('local-panorama',[element('panorama-server','192.0.2.1')])])] }))},
  {ztp:'Unknown'},
]) test('template recovery blocks central or unknown management before mutating', async t => {
  const {stage,sent} = fixture(t, {model:'PA-440',version:'10.1.9-h3',ztp:'Disabled',...options});
  await assert.rejects(stage({recoverZtpTemplate:true,confirmTemplateRecovery:() => assert.fail('Unexpected confirmation')}));
  assert.ok(!sent.some(command => templateCommands.includes(command) || command.startsWith('load config') || command.startsWith('commit')));
});

test('template recovery cancellation preserves the candidate', async t => {
  const {stage,sent} = fixture(t, {model:'PA-440',version:'10.1.9-h3',ztp:'Disabled',templatePending:'+ partial config'});
  await assert.rejects(stage({recoverZtpTemplate:true,confirmTemplateRecovery:() => false}),{code:'PAN_TEMPLATE_CANCELLED'});
  assert.ok(!sent.some(command => templateCommands.includes(command) || command.startsWith('load config')));
});

test('template recovery preserves an open password change and detects an intervening candidate edit', async t => {
  const account = fixture(t, {model:'PA-440',version:'10.1.9-h3',ztp:'Disabled',templatePending:'+ phash fake-hash'});
  await assert.rejects(account.stage({recoverZtpTemplate:true,confirmTemplateRecovery:() => assert.fail('Unexpected confirmation')}),{code:'PAN_CANDIDATE'});
  assert.ok(!account.sent.some(command => command.startsWith('load config')));
  const race = fixture(t, {model:'PA-440',version:'10.1.9-h3',ztp:'Disabled',templatePending:'+ pending',templateRace:true});
  await assert.rejects(race.stage({recoverZtpTemplate:true,confirmTemplateRecovery:() => true}),{code:'PAN_CANDIDATE'});
  assert.ok(!race.sent.some(command => command.startsWith('load config')));
});

test('template recovery with an unconfirmed setting stops before upload or activation', async t => {
  const {stage,sent} = fixture(t, {model:'PA-440',version:'10.1.9-h3',ztp:'Disabled',templateFailure:'Server error : failed'});
  await assert.rejects(stage({recoverZtpTemplate:true,confirmTemplateRecovery:() => true}),{code:'PAN_TEMPLATE_RECOVERY'});
  assert.ok(!sent.includes('set system setting shared-policy enable'));
  assert.ok(!sent.some(command => command.startsWith('set deviceconfig system hostname') || command.startsWith('commit')));
});

function safeError(code) {
  return error => {
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /fake-|fixture\.agent|authpwd|privpwd|<response/);
    return true;
  };
}

for (const model of ['PA-220','PA-440']) {
  for (const address of [bru,ny]) {
    test(model + ' verifies active ' + address + '/24 and SNMPv3 after one validated commit', async t => {
      const version = address === bru ? '10.1.9' : '10.2.3';
      const {stage,sent} = fixture(t, {model, version, address, changeHost:address === bru});
      const result = await stage();
      assert.equal(result.managementVerified, true);
      assert.equal(result.jobId, '8');
      assert.doesNotMatch(JSON.stringify(result), /fake-|fixture\.agent/);
      assert.equal(sent.filter(line => line === 'commit').length,1);
      assert.ok(sent.indexOf('validate full') < sent.indexOf('commit'));
      assert.equal(sent.filter(line => line.startsWith(userPath)).length, 5);
      assert.ok(sent.includes(systemPath + 'ip-address ' + address));
      assert.ok(sent.indexOf('show config diff') < sent.indexOf('configure'));
      assert.ok(sent.indexOf('run show config diff') < sent.indexOf('load config from running-config.xml'));
      assert.deepEqual(sent.filter(line => line.startsWith('delete ')), ['delete deviceconfig system route','delete network']);
      assert.deepEqual(sent.slice(-5), ['set cli pager off','set cli op-command-xml-output on',systemRead,
        'set cli op-command-xml-output off','show interface management']);
    });
  }
}

test('management commands, IKE keys and private readbacks are classified for transcript suppression', () => {
  for (const line of [...commands(bru).slice(-5), systemRead, 'run show config diff', 'show deviceconfig system',
    'set network ike gateway fixture authentication pre-shared-key key "fake-ike"']) {
    assert.equal(isPrivatePANCommand(line), true);
  }
  assert.equal(isPrivatePANCommand('show interface management'), false);
  assert.equal(isPrivatePANCommand('validate full'), false);
});

test('wrong site, extra user, duplicate MGT, swapped or incomplete key commands fail before serial access', async t => {
  const {stage,sent} = fixture(t);
  for (const queue of [commands(ny), [...commands(ny).slice(0,-8), ...commands(bru).slice(-8)],
    ['set mgt-config users other permissions role-based superuser yes', ...commands(bru)],
    [systemPath + 'ip-address 192.0.2.9', ...commands(bru)], [userPath + 'view other', ...commands(bru)],
    commands(bru).slice(0,-1), commands(bru).toSpliced(-2,1,userPath + 'authpwd "fake-one" privpwd "fake-two"')]) {
    await assert.rejects(stage({},queue), safeError('PAN_INPUT'));
  }
  assert.deepEqual(sent, []);
});

for (const kind of ['security', 'nat', 'pbf']) {
  test('a missing ' + kind + ' group stops replacement before configure', async t => {
    const {stage,sent} = fixture(t, {activeRuleGroup:kind});
    await assert.rejects(stage(), error => safeError('PAN_CANDIDATE')(error) && error.message.includes(kind));
    assert.ok(sent.includes(vsysRead));
    assert.ok(!sent.includes('configure') && !sent.includes('delete rulebase') && !sent.includes('commit'));
  });
}

for (const dirty of [1,2]) {
  test('pending candidate at check ' + dirty + ' is never replaced or committed', async t => {
    const {stage,sent} = fixture(t, {dirty});
    await assert.rejects(stage(), safeError('PAN_CANDIDATE'));
    assert.ok(!sent.includes('load config from running-config.xml') && !sent.includes('commit'));
  });
}

for (const [model, version] of [['PA-220', '10.2.3'], ['PA-440', '10.1.3']]) {
  for (const address of [bru, ny]) {
    test(`${model} ${address}: ZTP blocks configuration before candidate access`, async t => {
      const {stage,sent} = fixture(t, {model,version,address,ztp:'In Progress'});
      await assert.rejects(stage(), error => error.code === 'PAN_ZTP' && /logs wissen/.test(error.message));
      assert.ok(!sent.includes('show config diff') && !sent.includes('configure') && !sent.includes('set system ztp disable'));
    });
    test(`${model} ${address}: pending first-login password gives private recovery guidance`, async t => {
      const {stage,sent} = fixture(t, {model,version,address,ztp:'Disabled',dirty:1,dirtyPassword:true});
      await assert.rejects(stage(), error => safeError('PAN_CANDIDATE')(error) && /wachtwoordwijziging.*commit/.test(error.message));
      assert.ok(!sent.includes('configure') && !sent.includes('commit'));
    });
  }
}

for (const [label, before] of Object.entries({
  'unrelated address':response(system({address:'192.0.2.22'})),
  'unexpected mask':response(system({netmask:'255.255.0.0'})),
  'duplicate IP':response(system({extra:[element('ip-address', ny)]})),
  'DHCP with static data':response(system({mode:'dhcp-client'})),
  'malformed system':{outerHTML:'<response>fake-private'},
  'error status':response(system(), 'error'),
  'v2c':response(system({version:'v2c', users:[]})),
  'different auth':response(system({users:[user({authproto:'SHA'})]})),
  'different encryption':response(system({users:[user({privproto:'DES'})]})),
  'different view':response(system({users:[user({view:'other'})]})),
  'other user sharing this view':response(system({users:[user({}, 'fixture.other')]})),
  'ambiguous user':response(system({users:[user(), user()]})),
})) {
  test('preflight refuses ' + label + ' before configuring', async t => {
    const {stage,sent} = fixture(t, {before});
    await assert.rejects(stage({confirmExistingSNMP:() => true}), safeError('PAN_MANAGEMENT'));
    assert.ok(!sent.includes('configure'));
    assert.equal(sent.at(-1),'set cli op-command-xml-output off');
  });
}

test('an omitted static type on factory config needs runtime IP and mask confirmation', async t => {
  const {stage,sent} = fixture(t, {before:system({mode:null})});
  assert.equal((await stage()).managementVerified, true);
  assert.ok(sent.indexOf('show interface management') < sent.indexOf('configure'));
});

test('an empty DHCP client may become static without deleting management settings', async t => {
  const {stage,sent} = fixture(t, {model:'PA-440', before:system({mode:'dhcp-client', address:null, netmask:null})});
  assert.equal((await stage()).managementVerified, true);
  assert.ok(sent.includes(systemPath + 'type static'));
  assert.ok(!sent.includes('delete deviceconfig system type'));
});

for (const acceptHostname of ['yes','no']) {
  test('only the recognised lab DHCP template is convertible, accept-dhcp-hostname ' + acceptHostname, async t => {
    const dhcp = element('dhcp-client', [
      element('send-hostname','yes'), element('send-client-id','no'),
      element('accept-dhcp-hostname',acceptHostname), element('accept-dhcp-domain','no'),
    ]);
    const {stage,sent} = fixture(t, {before:element('system',[element('type',[dhcp])])});
    if (acceptHostname === 'yes') {
      await assert.rejects(stage(), safeError('PAN_MANAGEMENT'));
      assert.ok(!sent.includes('configure'));
    } else assert.equal((await stage()).managementVerified, true);
  });
}

test('matching existing user still requires positive confirmation before replacing either key', async t => {
  const {stage,sent} = fixture(t, {before:response(system({users:[user()]}))});
  await assert.rejects(stage(), safeError('PAN_MANAGEMENT'));
  assert.ok(!sent.includes('configure'));
});

test('confirmed update preserves an independent user with a different view', async t => {
  const other = user({view:'independent'},'other');
  const {stage} = fixture(t, {
    before:response(system({users:[user(),other]})), after:response(system({address:bru,users:[other,user()]})),
  });
  let calls = 0;
  assert.equal((await stage({confirmExistingSNMP:() => { ++calls; return true; }})).managementVerified, true);
  assert.equal(calls,1);
});

for (const [label, options] of Object.entries({
  'wrong running IP':{after:system({users:[user()]})},
  'DHCP still active':{after:system({address:bru,mode:'dhcp-client',users:[user()]})},
  'missing user':{after:system({address:bru,users:[]})},
  'missing view':{after:system({address:bru,users:[user()],views:[]})},
  'missing authentication key':{after:system({address:bru,users:[user({authpwd:null})]})},
  'empty encryption key':{after:system({address:bru,users:[user({privpwd:''})]})},
  'lost independent user':{before:system({users:[user({view:'independent'},'other')]})},
  'mismatched runtime':{runtime:'Ip address: ' + ny + '\nNetmask: ' + mask},
  'missing runtime mask':{runtime:'Ip address: ' + bru},
  'interrupted readback':{fail:'show interface management'},
})) {
  test('does not claim activation or repeat commit after ' + label, async t => {
    const {stage,sent} = fixture(t, options);
    await assert.rejects(stage(), safeError('PAN_MANAGEMENT_VERIFY'));
    assert.equal(sent.filter(line => line === 'commit').length,1);
  });
}

test('staging only reports validation, without activation or running proof', async t => {
  const {stage,sent} = fixture(t);
  const result = await stage({commitAfterStage:false});
  assert.equal(result.validated,true);
  assert.equal(result.managementVerified,undefined);
  assert.ok(!sent.includes('commit') && !sent.includes('show interface management'));
});

test('commit block remains effective after validation', async t => {
  const {stage,sent} = fixture(t);
  await assert.rejects(stage({canCommit:() => false}), safeError('PAN_COMMIT_BLOCKED'));
  assert.ok(sent.includes('validate full') && !sent.includes('commit'));
});

test('even a no-change validation requires actual running evidence', async t => {
  const {stage,sent} = fixture(t, {noChanges:true});
  assert.equal((await stage()).managementVerified,true);
  assert.ok(!sent.includes('commit') && sent.includes('show interface management'));
});

test('transport errors containing a key are never repeated in public messages', async t => {
  const {stage,sent} = fixture(t, {fail:commands(bru).at(-2)});
  await assert.rejects(stage(), safeError('PAN_EXCHANGE'));
  assert.ok(!sent.includes('commit'));
});
