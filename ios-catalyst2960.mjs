import {prepareIOSDns} from './ios-dns.mjs?v=20261218-cisco-dns-1';
import {compactParkingRanges} from './ios-parking-ranges.mjs?v=20261130-1';
import {makeSwitchAdminExplicit} from './ios-switch-admin.mjs?v=20261208-1';
import {physicalPeerDescription} from './ios-24fa-peers.mjs?v=20261215-24fa-2';

const FAST_ETHERNET = /^interface[ \t]+(?:FastEthernet|Fa)0\/([1-9]|1\d|2[0-4])[ \t]*$/i;
const GIGABIT_ETHERNET = /^interface[ \t]+(?:GigabitEthernet|Gi)0\/([12])[ \t]*$/i;
const BANNER = /^banner[ \t]+\S+[ \t]+(\^[A-Za-z@\[\\\]^_?]|.)(.*)$/i;
const PREAMBLE = /^(?:\s*!.*|\s*(?:Building configuration\.\.\.|Current configuration\s*:\s*\d+ bytes|show running-config)\s*)$/;
const SELF_SIGNED_PKI = /^crypto[ \t]+pki[ \t]+(trustpoint|certificate[ \t]+chain)[ \t]+(TP-self-signed-\d+)[ \t]*$/i;
const SELF_SIGNED_CERTIFICATE = /^[ \t]+certificate[ \t]+self-signed[ \t]+[\da-f]+(?:[ \t]+nvram:[\w./#-]+\.cer)?[ \t]*$/i;
const ACCESS_SWITCHES = new Set(['S-CHI', 'S-NY', 'SW-BRU-ACC1', 'SW-BRU-ACC2']);
// VLAN names in the reviewed 24Fa lab are kept in vlan.dat on the access switches.
const LAB_VLAN_NAMES = new Map([[10,'DATA'],[20,'Wireless'],[100,'MGMT'],[200,'SERVERS'],[999,'PARKING'],[1000,'NATIVE']]);
const LAB_VLANS = [...LAB_VLAN_NAMES.keys()];
const VLAN_DEFINITION = /^(?:no )?vlan (\d+(?:[-,]\d+)*)$/;
const PORT_VLAN = /^switchport (?:(?:access|voice|trunk native) vlan|trunk allowed vlan) (\d+(?:[-,]\d+)*)$/;
const NAMED_NTP_ACL = /^ntp\s+access-group\s+(peer|query-only|serve(?:-only)?)\s+([a-z][\w-]*)\s*$/i;
const STANDARD_ACL = /^ip\s+access-list\s+standard\s+(\S+)\s*$/i;
const ACL_REFERENCE = /\b(?:access-(?:class|group|list)|match ip address|distribute-list|snmp-server group)\b/i;
const GLOBAL_OMISSIONS = new Map([
  ['no ip cef', 'ipv4Cef'],
  ['no ipv6 cef', 'ipv6Cef'],
  ['ip forward-protocol nd', 'forwardProtocolNd'],
  ['line aux 0', 'auxiliaryLines'],
]);

const normalized = line => line.trim().replace(/[ \t]+/g, ' ').toLowerCase();

export function isCatalyst2960AccessSwitch(name) {
  return typeof name === 'string' && ACCESS_SWITCHES.has(name.trim().toUpperCase());
}

export function identifyCatalyst2960(reply) {
  const output = reply.replace(/\r\n?/g, '\n');
  const models = [...output.matchAll(/^[ \t]*Model number[ \t]*:[ \t]*(\S+)[ \t]*$/gmi)];
  const versions = [...output.matchAll(/^Cisco IOS Software[^\n]*?\bVersion[ \t]+(12\.2\(55\)SE\d*|15\.0\(2\)SE\d*)(?=[ \t,]|$)/gmi)];
  if (models.length !== 1 || !/^WS-C2960-24(?:TT|TC)-L$/i.test(models[0][1]) || versions.length !== 1) return null;
  const version = versions[0][1].toUpperCase();
  const legacy = version.startsWith('12.2');
  if (legacy && !/\(C2960-LANBASEK9-M\)/i.test(versions[0][0])) return null;
  return {version, legacy};
}

export function hasNamedNtpAcl(commands) {
  return commands.some(command => NAMED_NTP_ACL.test(command));
}

function splitStanzas(rawConfig) {
  const lines = rawConfig.split(/(\r\n|\n|\r)/);
  const stanzas = [];
  let stanza;
  let bannerDelimiter = null;

  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index];
    const newline = lines[index + 1] ?? '';

    if (!stanza || (!bannerDelimiter && /^\S/.test(line))) {
      stanza = [];
      stanzas.push(stanza);
    }
    stanza.push({ line, newline });

    if (bannerDelimiter) {
      if (line.includes(bannerDelimiter)) bannerDelimiter = null;
    } else if (stanza.length === 1) {
      const banner = BANNER.exec(line);
      if (banner && !banner[2].includes(banner[1])) bannerDelimiter = banner[1];
    }
  }
  return stanzas;
}

function pairedSelfSignedStanzas(stanzas) {
  const profiles = new Map();
  for (const stanza of stanzas) {
    const match = SELF_SIGNED_PKI.exec(stanza[0].line);
    if (!match) continue;
    const name = match[2].toLowerCase();
    if (!profiles.has(name)) profiles.set(name, { trustpoints: [], chains: [] });
    const profile = profiles.get(name);
    if (match[1].toLowerCase() === 'trustpoint') profile.trustpoints.push(stanza);
    else profile.chains.push(stanza);
  }

  const pairs = new Set();
  for (const { trustpoints, chains } of profiles.values()) {
    if (trustpoints.length !== 1 || chains.length !== 1) continue;
    const [trustpoint] = trustpoints;
    const [chain] = chains;
    const selfSignedEnrollment = trustpoint.some(({ line }) => /^[ \t]+enrollment[ \t]+selfsigned[ \t]*$/i.test(line));
    const firstChild = chain.slice(1).find(({ line }) => line.trim());
    const certificates = chain.filter(({ line }) => /^[ \t]+certificate[ \t]+/i.test(line));
    if (selfSignedEnrollment && certificates.length === 1 && SELF_SIGNED_CERTIFICATE.test(firstChild?.line ?? '')) {
      pairs.add(trustpoint);
      pairs.add(chain);
    }
  }
  return pairs;
}

function writeFastEthernet(stanza, changes, output, host) {
  const port = Number(FAST_ETHERNET.exec(stanza[0].line)[1]);
  let interfaceIndent = null;
  for (const { line, newline } of stanza) {
    const indent = /^[ \t]+/.exec(line)?.[0];
    const command = normalized(line);
    if (indent && command && !command.startsWith('!')) {
      interfaceIndent ??= indent;
      if (indent === interfaceIndent) {
        if (command.startsWith('description ')) {
          output.push(physicalPeerDescription(host, port, line), newline);
          continue;
        }
        switch (command) {
          case 'negotiation auto':
            changes.negotiation++;
            output.push(indent, 'speed auto', newline || '\n', indent, 'duplex auto', newline);
            continue;
          case 'spanning-tree portfast edge':
            changes.portfast++;
            output.push(indent, 'spanning-tree portfast', newline);
            continue;
          case 'switchport trunk encapsulation dot1q':
            changes.trunkEncapsulation++;
            continue;
        }
      }
    }
    output.push(line, newline);
  }
}

function addLabVlans(target, list) {
  for (const range of list.split(',')) {
    const [first, last = first] = range.split('-').map(Number);
    for (const vlan of LAB_VLANS) {
      if (vlan >= first && vlan <= last) target.add(vlan);
    }
  }
}

function missingLabVlans(stanzas) {
  const hostname = stanzas.map(([head]) => /^hostname (\S+)$/.exec(normalized(head.line))?.[1]).find(Boolean);
  if (!isCatalyst2960AccessSwitch(hostname)) return [];

  const declared = new Set();
  const referenced = new Set();
  for (const [head, ...body] of stanzas) {
    const header = normalized(head.line);
    const declaration = VLAN_DEFINITION.exec(header);
    if (declaration) addLabVlans(declared, declaration[1]);
    if (!header.startsWith('interface ')) continue;

    const svi = /^interface vlan(\d+)$/.exec(header);
    if (svi) addLabVlans(referenced, svi[1]);
    for (const {line} of body) {
      const vlan = PORT_VLAN.exec(normalized(line));
      if (vlan) addLabVlans(referenced, vlan[1]);
    }
  }
  return LAB_VLANS.filter(vlan => referenced.has(vlan) && !declared.has(vlan));
}

const aclRule = line => normalized(line)
  .replace(/^\d+ /, '')
  .replace(/^(permit|deny) host /, '$1 ')
  .replace(/ \(\d+ match(?:es)?\)$/, '');

function referencedNumbers(lines) {
  return new Set(lines.flatMap(line => ACL_REFERENCE.test(line)
    ? line.trim().split(/\s+/).filter(word => /^[1-9]\d?$/.test(word)).map(Number) : []));
}

function readNumberedAcls(text) {
  const lists = new Map();
  let rules = null;
  for (const line of text.split(/[\r\n]+/)) {
    const header = /^\s*(Standard|Extended) IP access list (\S+)\s*$/i.exec(line);
    if (header) {
      const numbered = /^[1-9]\d?$/.test(header[2]);
      rules = numbered && header[1].toLowerCase() === 'standard' ? [] : null;
      if (numbered) lists.set(Number(header[2]), rules);
    } else if (rules && /^\s+\S/.test(line)) {
      rules.push(aclRule(line));
    } else if (/^\S/.test(line)) {
      rules = null;
    }
  }
  return lists;
}

function prepareLegacyNtp(stanzas, {lists, references}) {
  if ([lists, references].some(reply => typeof reply !== 'string' ||
      /(?:^|[\r\n])\s*%\s*(?:Invalid|Incomplete|Ambiguous|Error|Authorization|Unrecognized)/i.test(reply))) {
    throw Error('De bestaande ACL’s op de fysieke Catalyst konden niet worden uitgelezen.');
  }
  const definitions = new Map();
  const bindings = new Map();
  const existing = readNumberedAcls(lists);
  const inUse = referencedNumbers(references.split(/[\r\n]+/));
  const sourceNumbers = referencedNumbers(stanzas.flatMap(stanza => stanza.map(({line}) => line)));
  const allocated = new Set();
  for (const binding of stanzas) {
    const match = NAMED_NTP_ACL.exec(binding[0].line);
    if (!match) continue;
    const [, role, name] = match;
    let replacement = definitions.get(name);
    if (!replacement) {
      const matches = stanzas.filter(([head]) => STANDARD_ACL.exec(head.line)?.[1] === name);
      const rules = matches[0]?.slice(1).filter(({line}) => line.trim() && normalized(line) !== 'exit');
      if (matches.length !== 1 || !rules?.length || rules.some(({line}) => !/^\s+(?:\d+\s+)?(?:permit|deny|remark)\s+\S/i.test(line))) {
        throw Error(`De standaard-ACL ${name} voor NTP kon niet eenduidig worden vertaald voor IOS 12.2.`);
      }
      const [definition] = matches;
      const expected = rules.map(({line}) => aclRule(line)).join('\n');
      const reusable = Array.from(existing).find(([number, current]) => !sourceNumbers.has(number) &&
        !allocated.has(number) && current?.join('\n') === expected)?.[0];
      const number = reusable ?? Array.from({length:99}, (_, i) => 99 - i).find(value =>
        !existing.has(value) && !inUse.has(value) && !sourceNumbers.has(value) && !allocated.has(value));
      if (number === undefined) throw Error('Er is geen vrij standaard-ACL-nummer voor NTP op dit toestel.');
      allocated.add(number);
      const keepNamed = stanzas.some(stanza => stanza !== definition && NAMED_NTP_ACL.exec(stanza[0].line)?.[2] !== name &&
        stanza.some(({line}) => ACL_REFERENCE.test(line) && line.trim().split(/\s+/).includes(name)));
      replacement = {definition, rules, number, reuse:reusable !== undefined, keepNamed};
      definitions.set(name, replacement);
    }
    bindings.set(binding, `ntp access-group ${role.toLowerCase()} ${replacement.number}`);
  }
  return {bindings, definitions:new Map(Array.from(definitions.values(), entry => [entry.definition, entry])), numbers:[...allocated]};
}

function compactAccessParking(config, changes, hostname) {
  const original = {config, changes, parkingRanges: []};
  if (!isCatalyst2960AccessSwitch(hostname)) return original;

  const stanzas = splitStanzas(config);
  const ports = new Map();
  const gigabit = new Set();
  const interfaces = [];
  let index = 0;
  for (const stanza of stanzas) {
    const header = stanza[0].line;
    if (/^(?:interface range|(?:no|default) interface)\b/.test(normalized(header))) return original;
    const match = FAST_ETHERNET.exec(header);
    if (match) {
      const port = Number(match[1]);
      if (ports.has(port)) return original;
      const entry = {port,index,name:`FastEthernet0/${port}`};
      ports.set(port,entry);
      interfaces.push(entry);
    }
    const uplink = GIGABIT_ETHERNET.exec(header);
    if (uplink) {
      if (gigabit.has(uplink[1])) return original;
      gigabit.add(uplink[1]);
      interfaces.push({index,name:`GigabitEthernet0/${uplink[1]}`});
    }
    if (/^interface[ \t]+Vlan100[ \t]*$/i.test(header)) interfaces.push({index,name:'Vlan100'});
    index += stanza.length;
  }

  const lines = stanzas.flatMap(stanza => stanza.map(({line}) => line));
  const interfaceAdmin = ports.size === 24 ? makeSwitchAdminExplicit(lines,interfaces) : undefined;
  const parkingRanges = compactParkingRanges(lines, ports.values(), 'FastEthernet0/');
  const newline = stanzas[0][0].newline || '\n';
  if (!interfaceAdmin && !parkingRanges.length) return original;
  return {config:lines.join(newline), changes, parkingRanges, ...(interfaceAdmin ? {interfaceAdmin} : {})};
}

export function prepareCatalyst2960(rawConfig, {compactRanges = false, legacyAcls} = {}) {
  const changes = {
    version: 0, ipv4Cef: 0, ipv6Cef: 0, forwardProtocolNd: 0,
    sshCipherPolicies: 0, auxiliaryLines: 0, selfSignedPki: 0, emptyControlPlane: 0,
    negotiation: 0, portfast: 0, trunkEncapsulation: 0, vlanDeclarations: 0,
  };
  const stanzas = splitStanzas(rawConfig);
  const legacyNtp = legacyAcls ? prepareLegacyNtp(stanzas, legacyAcls) : null;
  const hostnames = stanzas.flatMap(([head]) => /^hostname (\S+)$/.exec(normalized(head.line))?.[1] ?? []);
  const host = hostnames.length === 1 ? hostnames[0] : null;
  const missingVlans = missingLabVlans(stanzas);
  const vlanInsertion = missingVlans.length && stanzas.find(([head]) => {
    const command = normalized(head.line);
    return VLAN_DEFINITION.test(command) || command.startsWith('interface ');
  });
  const selfSigned = pairedSelfSignedStanzas(stanzas);
  const output = [];
  let beforeHeader = true;

  changes.selfSignedPki = selfSigned.size / 2;
  changes.vlanDeclarations = missingVlans.length;
  for (const stanza of stanzas) {
    const { line, newline } = stanza[0];
    const command = normalized(line);
    const global = /^\S/.test(line);
    const sshCipherPolicy = global && /^ip ssh (?:server|client) algorithm encryption(?: |$)/.test(command);
    const emptyControlPlane = global && command === 'control-plane' && stanza.slice(1).every(child => !child.line.trim());
    const omission = sshCipherPolicy ? 'sshCipherPolicies' : emptyControlPlane ? 'emptyControlPlane'
      : global ? GLOBAL_OMISSIONS.get(command) : undefined;

    if (stanza === vlanInsertion) {
      const separator = newline || '\n';
      // Leave each VLAN submode before entering the next; preserve existing names and state.
      for (const vlan of missingVlans) output.push(`vlan ${vlan}`, separator, ` name ${LAB_VLAN_NAMES.get(vlan)}`, separator, ' exit', separator, '!', separator);
    }

    const ntpAcl = legacyNtp?.definitions.get(stanza);
    const ntpBinding = legacyNtp?.bindings.get(stanza);
    if (ntpAcl) {
      const separator = newline || '\n';
      if (ntpAcl.keepNamed) {
        for (const child of stanza) output.push(child.line, child.newline);
        if (!ntpAcl.reuse && !stanza.some(child => normalized(child.line) === 'exit')) output.push(' exit', separator);
      }
      if (!ntpAcl.reuse) {
        output.push(`ip access-list standard ${ntpAcl.number}`, separator);
        for (const rule of ntpAcl.rules) output.push(rule.line, rule.newline || separator);
        output.push(' exit', separator);
      }
      continue;
    }
    if (ntpBinding) {
      output.push(ntpBinding, newline);
      for (const child of stanza.slice(1)) output.push(child.line, child.newline);
      continue;
    }

    if (beforeHeader && command && !PREAMBLE.test(line)) {
      beforeHeader = false;
      if (/^version[ \t]+15\.2[ \t]*$/i.test(line)) {
        changes.version++;
        output.push(line.replace('15.2', '15.0'), newline);
        for (const child of stanza.slice(1)) output.push(child.line, child.newline);
        continue;
      }
    }

    if (omission || selfSigned.has(stanza)) {
      if (omission) changes[omission]++;
      const body = stanza.slice(1);
      const keep = omission && omission !== 'auxiliaryLines' ? body : body.filter(child => !child.line.trim());
      for (const child of keep) output.push(child.line, child.newline);
    } else if (FAST_ETHERNET.test(line)) {
      writeFastEthernet(stanza, changes, output, host);
    } else {
      for (const child of stanza) output.push(child.line, child.newline);
    }
  }
  const config = output.join('');
  const legacy = legacyNtp ? {numberedNtpAcls:legacyNtp.numbers} : {};
  if (!compactRanges) return {config:prepareIOSDns(config), changes, ...legacy};
  const compact = compactAccessParking(config, changes, host);
  return {...compact, config:prepareIOSDns(compact.config), ...legacy};
}
