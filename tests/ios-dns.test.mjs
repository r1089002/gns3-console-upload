import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareC8200L} from '../ios-c8200l.mjs';
import {prepareCatalyst2960} from '../ios-catalyst2960.mjs';
import {prepareRack4Core} from '../ios-rack4-core.mjs';
import {prepareIOSDns} from '../ios-dns.mjs';
import {prepareRunning} from '../upload-core.mjs';

const dns = ['ip domain-list allsafe.test','ip domain-list csn.lab','ip domain-lookup source-interface Vlan100','ip domain-name csn.lab','ip name-server 10.4.5.65'];
const management = ['interface Vlan100',' ip address 10.4.5.1 255.255.255.192','!'];
const trunk = [' switchport trunk allowed vlan 10,20,100,200,1000',' switchport trunk native vlan 1000',' switchport mode trunk'];
const parking = [' switchport access vlan 999',' switchport mode access',' shutdown'];
const config = lines => [...lines,'end',''].join('\n');

function checkBinding(commands, spelling, name) {
 const binding = commands.indexOf(`${spelling} source-interface ${name}`);
 const iface = commands.indexOf(`interface ${name}`);
 assert.ok(iface >= 0 && binding > iface, `${name} must exist before its DNS binding`);
 assert.equal(commands[binding-1], 'exit');
 assert.ok(commands.includes(spelling));
 assert.ok(commands.includes('ip name-server 10.4.5.65'));
}

test('C8200L maps and defers the DNS binding until its physical subinterface exists', () => {
 const raw = config(['version 15.9','hostname R-NY','ip domain list allsafe.test','ip domain list csn.lab','ip domain lookup source-interface GigabitEthernet0/1.100','ip domain name csn.lab','ip name-server 10.4.5.65','interface GigabitEthernet0/1',' speed auto',' duplex auto','!','interface GigabitEthernet0/1.100',' encapsulation dot1Q 100',' ip address 10.1.5.62 255.255.255.192','!','ntp source GigabitEthernet0/1.100']);
 const translated = prepareC8200L(raw).config;
 const {commands} = prepareRunning(translated,{excludeVersionHeader:true});
 checkBinding(commands,'ip domain lookup','GigabitEthernet0/0/1.100');
 assert.ok(!commands.some(line=>line.includes('source-interface GigabitEthernet0/1.100')));
 assert.ok(commands.includes('ntp source GigabitEthernet0/0/1.100'));
 assert.equal(prepareC8200L(translated).config,translated);
});

test('2960 adds the six reviewed names, activates and checks the management SVI, and defers DNS on both IOS versions', () => {
 const raw = config(['version 15.2','hostname SW-BRU-ACC2',...dns,...Array.from({length:24},(_,i)=>[`interface FastEthernet0/${i+1}`,...(i>=22?trunk:parking),'!']).flat(),...management]);
 for (const legacy of [false,true]) {
  const result=prepareCatalyst2960(raw,{compactRanges:true,...(legacy?{legacyAcls:{lists:'Switch#',references:'Switch#'}}:{})});
  const {commands}=prepareRunning(result.config,{excludeVersionHeader:legacy});
  for(const [id,name] of [[10,'DATA'],[20,'Wireless'],[100,'MGMT'],[200,'SERVERS'],[999,'PARKING'],[1000,'NATIVE']]){
   assert.deepEqual(commands.slice(commands.indexOf(`vlan ${id}`),commands.indexOf(`vlan ${id}`)+3),[`vlan ${id}`,`name ${name}`,'exit']);
  }
  checkBinding(commands,'ip domain-lookup','Vlan100');
  assert.ok(commands.slice(commands.indexOf('interface Vlan100'),commands.indexOf('ip domain-lookup source-interface Vlan100')).includes('no shutdown'));
  assert.equal(result.interfaceAdmin.Vlan100,true);
  assert.equal(Object.keys(result.interfaceAdmin).length,25);
 }
 const custom=raw.replace('interface FastEthernet0/1','vlan 100\n name Custom\n!\ninterface FastEthernet0/1').replace(' ip address 10.4.5.1 255.255.255.192',' ip address 10.4.5.1 255.255.255.192\n shutdown');
 const disabled=prepareCatalyst2960(custom,{compactRanges:true});
 assert.match(disabled.config,/vlan 100\n name Custom/);
 assert.equal(disabled.interfaceAdmin.Vlan100,false);
});

test('all core member choices defer the DNS binding and preserve named VLANs', () => {
 const raw=config(['version 15.2','hostname SW-BRU-CORE1',...dns,'vlan 100',' name MGMT','!','interface Port-channel1',...trunk,'!',...Array.from({length:48},(_,i)=>[`interface GigabitEthernet0/0/${i+1}`,...(i>=46?[...trunk,' channel-group 1 mode active']:parking),'!']).flat(),...management]);
 for(const member of [0,1,2,3,4]) for(const catalyst3750X48P of [false,true]) {
  const {config:translated}=prepareRack4Core(raw,'SW-BRU-CORE1',member,{catalyst3750X48P,legacyPo1Label:false});
  const {commands}=prepareRunning(translated,{excludeVersionHeader:true});
  checkBinding(commands,'ip domain-lookup','Vlan100');
  assert.ok(commands.includes('name MGMT'));
 }
});

test('DNS normalization preserves explicit disabled lookup, banners and partial fragments', () => {
 const raw=config(['version 15.0','hostname R-Provider','no ip domain lookup','ip domain name csn.lab']);
 assert.equal(prepareIOSDns(raw),raw);
 const existing=config(['version 15.0','hostname SW-BRU-ACC1','ip domain-lookup','ip name-server 10.4.5.65','banner motd ^C','ip domain-lookup source-interface Vlan999','^C',...management,'ip domain-lookup source-interface Vlan100']);
 assert.equal(prepareIOSDns(existing),existing);
 assert.equal(prepareIOSDns('interface Vlan100\n description partial\n'),'interface Vlan100\n description partial\n');
 assert.throws(()=>prepareIOSDns(config(['version 15.0','hostname SW-BRU-ACC2',...dns])),/DNS-broninterface Vlan100/);
});
