import {prepareIOSDns} from './ios-dns.mjs?v=20261218-cisco-dns-1';
import {compactParkingRanges} from './ios-parking-ranges.mjs?v=20261130-1';
import {makeSwitchAdminExplicit} from './ios-switch-admin.mjs?v=20261208-1';
import {physicalPeerDescription} from './ios-24fa-peers.mjs?v=20261215-24fa-2';

const CORES = new Set(['SW-BRU-CORE1', 'SW-BRU-CORE2']);
const SOURCE_PORT = /^(?:GigabitEthernet|Gi)0\/0\/(\d+)$/i;
const ETHERNET = /\b(?:FastEthernet|GigabitEthernet|TenGigabitEthernet|Fa|Gi|Te)\d+(?:\/\d+){1,2}(?![\w/])/gi;
const BANNER = /^banner\s+\S+\s+(\^[A-Za-z@\[\]\\^_?]|.)(.*)$/i;
const PO1 = 'Port-channel1';
const PO1_MEMBERS = new Set([47, 48]);
const CHANNEL_GROUP = /^(?:no )?channel-group(?: |$)/;
const CATALYST_ABSENT_MODES = new Set(['control-plane', 'line aux 0']);

export function isRack4CoreName(value) {
  return typeof value === 'string' && CORES.has(value.trim().toUpperCase());
}

export function isCatalyst3750X48P(reply) {
  const models = [...reply.matchAll(/^[ \t]*Model number[ \t]*:[ \t]*(\S+)[ \t]*\r?$/gmi)];
  return models.length > 0 && models.every(([,model]) => /^WS-C3750X-48P(?:-[ELS])?$/i.test(model));
}

function targetPort(source, member) {
  const match = SOURCE_PORT.exec(source);
  const number = Number(match?.[1]);
  if (!Number.isInteger(number) || number < 1 || number > 48) {
    throw Error('Rack 4 verwacht een R5-bron met interfaces Gi0/0/1 t/m Gi0/0/48.');
  }
  return `GigabitEthernet${member}/0/${number}`;
}

function hasOnlySetting(commands, setting, value) {
  const matching = commands.filter(command => {
    const positive = command.replace(/^no /, '');
    return positive === setting || positive.startsWith(setting + ' ');
  });
  return matching.length === 1 && matching[0] === `${setting} ${value}`;
}

function isPo1Trunk(commands) {
  return commands && !commands.includes('no switchport') && !commands.includes('shutdown') &&
    hasOnlySetting(commands, 'switchport mode', 'trunk') &&
    hasOnlySetting(commands, 'switchport trunk native vlan', '1000') &&
    hasOnlySetting(commands, 'switchport trunk allowed vlan', '10,20,100,200,1000');
}

function validateLayout(interfaces) {
  if (!isPo1Trunk(interfaces.get(PO1))) {
    throw Error('Rack 4 verwacht Port-channel1 als actieve trunk met native VLAN 1000 en VLAN 10, 20, 100, 200 en 1000.');
  }
  if (interfaces.size !== 49) {
    throw Error('Rack 4 verwacht 48 unieke fysieke interfaceblokken van Gi0/0/1 t/m Gi0/0/48.');
  }
  for (const [port, commands] of interfaces) {
    const hasChannel = commands.some(command => CHANNEL_GROUP.test(command));
    if (PO1_MEMBERS.has(port)) {
      if (!isPo1Trunk(commands) || !hasOnlySetting(commands, 'channel-group', '1 mode active')) {
        throw Error(`Rack 4 verwacht Gi0/0/${port} als actieve LACP-trunk in Port-channel1.`);
      }
    } else if (hasChannel) {
      throw Error('Rack 4 verwacht LACP uitsluitend op Gi0/0/47 en Gi0/0/48.');
    }
    if (typeof port === 'number' && port >= 25 && port <= 46 && (
      commands.includes('no switchport') || !commands.includes('shutdown') || commands.includes('no shutdown') ||
      !hasOnlySetting(commands, 'switchport mode', 'access') || !hasOnlySetting(commands, 'switchport access vlan', '999')
    )) {
      throw Error(`Rack 4 verwacht Gi0/0/${port} als uitgeschakelde accesspoort in parkeer-VLAN 999.`);
    }
  }
}

function hasModeSettings(lines, headerIndex) {
  for (let index = headerIndex + 1; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim() || /^[ \t]+!/.test(line)) continue;
    return /^[ \t]/.test(line);
  }
  return false;
}

export function prepareRack4Core(rawConfig, name, member = 1, {catalyst3750X48P = false, legacyPo1Label = true} = {}) {
  if (!Number.isInteger(member) || member < 0 || member > 4) {
    throw Error('Kies een eerste poortcijfer van 0 tot en met 4.');
  }
  const lines = rawConfig.replace(/\r\n?/g, '\n').split('\n');
  let banner = null;
  let current = null;
  let negotiationChanges = 0;
  let omittedNoIPv6Cef = false;
  const omittedEmptySections = [];
  const recoveryCommands = [];
  const hostnames = [];
  const interfaces = new Map();
  const ports = [];
  const converted = lines.map((line, index) => {
    if (banner) {
      if (line.includes(banner)) banner = null;
      return line;
    }
    const marker = BANNER.exec(line);
    if (marker) {
      current = null;
      if (!marker[2].includes(marker[1])) banner = marker[1];
      return line;
    }
    if (/^\s*(?:!|remark\b)/i.test(line)) {
      if (line.startsWith('!')) current = null;
      return line;
    }
    if (/^\s*description\b/i.test(line)) {
      if (!current) return line;
      // Retain the old stand-alone Rack 4 convention only for its Po1_ labels.
      // The upload page always uses physical labels, including in its preview.
      if (legacyPo1Label && PO1_MEMBERS.has(current.port) && /^\s+description Po1_SW-BRU-CORE[12]_Gi0\/0\/47-48$/i.test(line)) {
        return line.replace('_Gi0/0/', '_Gi1/0/');
      }
      return physicalPeerDescription(name, current.port, line);
    }

    const hostname = /^hostname\s+(\S+)\s*$/i.exec(line);
    if (hostname) hostnames.push(hostname[1].toUpperCase());

    if (/^(?:interface\s+range|(?:no|default)\s+interface)(?:\s|$)/i.test(line)) {
      throw Error('Rack 4 verwacht een opgeslagen R5-config met afzonderlijke interfaceblokken.');
    }
    const header = /^interface\s+(\S+)\s*$/i.exec(line);
    if (header) {
      const source = header[1];
      const port = source.toLowerCase() === 'port-channel1' ? PO1 : Number(SOURCE_PORT.exec(source)?.[1]);
      current = null;
      if (port === PO1 || Number.isInteger(port)) {
        if (interfaces.has(port)) throw Error('Rack 4 weigert dubbele interfaceblokken in de R5-bron.');
        current = {port, commands:[]};
        interfaces.set(port, current.commands);
        ports.push({port,index,name:port === PO1 ? PO1 : targetPort(source,member)});
      }
    } else if (/^\S/.test(line)) {
      current = null;
    }

    const command = line.trim().replace(/[ \t]+/g, ' ').toLowerCase();
    if (name.trim().toUpperCase() === 'SW-BRU-CORE2' && /^\S/.test(line) && command.startsWith('errdisable recovery ')) {
      recoveryCommands.push({index, command});
    }
    if (catalyst3750X48P && /^\S/.test(line)) {
      if (CATALYST_ABSENT_MODES.has(command)) {
        if (hasModeSettings(lines, index)) {
          throw Error(`De bron bevat instellingen onder ${command}. Dit Rack 4-profiel ondersteunt die modus niet op de Catalyst 3750-X.`);
        }
        omittedEmptySections.push(command);
        return '';
      }
      if (command === 'no ipv6 cef') {
        omittedNoIPv6Cef = true;
        return '';
      }
    }
    if (CHANNEL_GROUP.test(command) && !current) {
      throw Error('Rack 4 verwacht LACP uitsluitend op Gi0/0/47 en Gi0/0/48.');
    }
    const indent = /^[ \t]+(?=\S)/.exec(line)?.[0];
    if (indent && current) {
      current.commands.push(command);
      if (catalyst3750X48P && Number.isInteger(current.port) && command === 'negotiation auto') {
        negotiationChanges++;
        return `${indent}speed auto\n${indent}duplex auto`;
      }
    }
    return line.replace(ETHERNET, port => targetPort(port, member));
  });
  if (banner || !isRack4CoreName(name) || hostnames.length !== 1 || hostnames[0] !== name.trim().toUpperCase()) {
    throw Error('Rack 4 vereist de actuele configuratie van SW-BRU-CORE1 of SW-BRU-CORE2.');
  }
  validateLayout(interfaces);
  const omittedRecovery = [];
  if (recoveryCommands.some(({command}) => command === 'errdisable recovery cause pagp-flap')) {
    // The global interval is shared by other errdisable causes. Keep it when another cause is enabled.
    const anotherCause = recoveryCommands.some(({command}) => command.startsWith('errdisable recovery cause ') && command !== 'errdisable recovery cause pagp-flap');
    for (const {index, command} of recoveryCommands) {
      if (command === 'errdisable recovery cause pagp-flap' || (!anotherCause && command === 'errdisable recovery interval 60')) {
        converted[index] = '';
        omittedRecovery.push(command);
      }
    }
  }
  const interfaceAdmin = makeSwitchAdminExplicit(converted,ports);
  const physicalPorts = ports.filter(({port}) => Number.isInteger(port));
  const parkingRanges = catalyst3750X48P ? compactParkingRanges(converted, physicalPorts, `GigabitEthernet${member}/0/`) : [];
  return {config:prepareIOSDns(converted.join('\n')), negotiationChanges, omittedEmptySections, omittedNoIPv6Cef, omittedRecovery, parkingRanges, interfaceAdmin};
}
