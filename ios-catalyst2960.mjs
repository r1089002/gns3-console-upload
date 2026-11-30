import {compactParkingRanges} from './ios-parking-ranges.mjs?v=20261130-1';

const FAST_ETHERNET = /^interface[ \t]+(?:FastEthernet|Fa)0\/([1-9]|1\d|2[0-4])[ \t]*$/i;
const BANNER = /^banner[ \t]+\S+[ \t]+(\^[A-Za-z@\[\\\]^_?]|.)(.*)$/i;
const PREAMBLE = /^(?:\s*!.*|\s*(?:Building configuration\.\.\.|Current configuration\s*:\s*\d+ bytes|show running-config)\s*)$/;
const SELF_SIGNED_PKI = /^crypto[ \t]+pki[ \t]+(trustpoint|certificate[ \t]+chain)[ \t]+(TP-self-signed-\d+)[ \t]*$/i;
const SELF_SIGNED_CERTIFICATE = /^[ \t]+certificate[ \t]+self-signed[ \t]+[\da-f]+(?:[ \t]+nvram:[\w./#-]+\.cer)?[ \t]*$/i;
const ACCESS_SWITCHES = new Set(['S-CHI', 'S-NY', 'SW-BRU-ACC1', 'SW-BRU-ACC2']);
const LAB_VLANS = [10, 20, 100, 200, 999, 1000];
const VLAN_DEFINITION = /^(?:no )?vlan (\d+(?:[-,]\d+)*)$/;
const PORT_VLAN = /^switchport (?:(?:access|voice|trunk native) vlan|trunk allowed vlan) (\d+(?:[-,]\d+)*)$/;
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

function writeFastEthernet(stanza, changes, output) {
  let interfaceIndent = null;
  for (const { line, newline } of stanza) {
    const indent = /^[ \t]+/.exec(line)?.[0];
    const command = normalized(line);
    if (indent && command && !command.startsWith('!')) {
      interfaceIndent ??= indent;
      if (indent === interfaceIndent) {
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

function compactAccessParking(config, changes, hostname) {
  const original = {config, changes, parkingRanges: []};
  if (!isCatalyst2960AccessSwitch(hostname)) return original;

  const stanzas = splitStanzas(config);
  const ports = new Map();
  let index = 0;
  for (const stanza of stanzas) {
    const header = stanza[0].line;
    if (/^(?:interface range|(?:no|default) interface)\b/.test(normalized(header))) return original;
    const match = FAST_ETHERNET.exec(header);
    if (match) {
      const port = Number(match[1]);
      if (ports.has(port)) return original;
      ports.set(port, {port, index});
    }
    index += stanza.length;
  }

  const lines = stanzas.flatMap(stanza => stanza.map(({line}) => line));
  const parkingRanges = compactParkingRanges(lines, ports.values(), 'FastEthernet0/');
  const newline = stanzas[0][0].newline || '\n';
  return parkingRanges.length ? {config:lines.join(newline), changes, parkingRanges} : original;
}

export function prepareCatalyst2960(rawConfig, {compactRanges = false} = {}) {
  const changes = {
    version: 0, ipv4Cef: 0, ipv6Cef: 0, forwardProtocolNd: 0,
    sshCipherPolicies: 0, auxiliaryLines: 0, selfSignedPki: 0, emptyControlPlane: 0,
    negotiation: 0, portfast: 0, trunkEncapsulation: 0, vlanDeclarations: 0,
  };
  const stanzas = splitStanzas(rawConfig);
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
      for (const vlan of missingVlans) output.push(`vlan ${vlan}`, separator, ' exit', separator, '!', separator);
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
      writeFastEthernet(stanza, changes, output);
    } else {
      for (const child of stanza) output.push(child.line, child.newline);
    }
  }
  const config = output.join('');
  if (!compactRanges) return {config, changes};
  const hostnames = stanzas.flatMap(([head]) => /^hostname (\S+)$/.exec(normalized(head.line))?.[1] ?? []);
  return compactAccessParking(config, changes, hostnames.length === 1 ? hostnames[0] : null);
}
