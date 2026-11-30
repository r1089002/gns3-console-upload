const CORES = new Set(['SW-BRU-CORE1', 'SW-BRU-CORE2']);
const SOURCE_PORT = /^(?:GigabitEthernet|Gi)0\/0\/(\d+)$/i;
const ETHERNET = /\b(?:FastEthernet|GigabitEthernet|TenGigabitEthernet|Fa|Gi|Te)\d+(?:\/\d+){1,2}(?![\w/])/gi;
const BANNER = /^banner\s+\S+\s+(\^[A-Za-z@\[\]\\^_?]|.)(.*)$/i;
const PO1 = 'Port-channel1';
const PO1_MEMBERS = new Set([47, 48]);
const CHANNEL_GROUP = /^(?:no )?channel-group(?: |$)/;
const CATALYST_ABSENT_MODES = new Set(['control-plane', 'line aux 0']);
const PARKING_SETTINGS = ['switchport access vlan 999', 'switchport mode access', 'shutdown'];
const PARKING_RANGE_SETTINGS = new Set([
  ...PARKING_SETTINGS, 'switchport nonegotiate', 'speed auto', 'duplex auto', 'no lldp transmit', 'no lldp receive',
]);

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

function compactParkingRanges(lines, ports, member) {
  const groups = [];
  for (const {port, index} of ports) {
    let end = index + 1;
    while (end < lines.length && !/^\S/.test(lines[end])) end++;
    const settings = lines.slice(index + 1, end).join('\n').split('\n').map(line => line.trim()).filter(Boolean);
    if (!PARKING_SETTINGS.every(setting => settings.includes(setting)) ||
        settings.some(setting => !PARKING_RANGE_SETTINGS.has(setting) && !/^description[ \t]+\S/.test(setting))) continue;

    let next = end;
    while (next < lines.length && /^[ \t]*!?[ \t]*$/.test(lines[next])) next++;
    if (next < lines.length && !/^[^\s!]/.test(lines[next])) continue;
    const key = settings.join('\n');
    const previous = groups.at(-1);
    if (previous?.next === index && previous.last + 1 === port && previous.key === key) {
      Object.assign(previous, {last:port, end, next});
    } else {
      groups.push({first:port,last:port,start:index,end,next,key,settings});
    }
  }

  const ranges = [];
  for (const group of groups.reverse()) {
    const {first,last,start,end,settings} = group;
    if (first === last) continue;
    const command = `interface range GigabitEthernet${member}/0/${first} - ${last}`;
    const commandsSaved = (last - first) * (settings.length + 1) - 1;
    lines.splice(start, end - start, command, ...settings.map(setting => ' ' + setting), 'exit');
    ranges.unshift({command,commandsSaved});
  }
  return ranges;
}

export function prepareRack4Core(rawConfig, name, member = 1, {catalyst3750X48P = false} = {}) {
  if (!Number.isInteger(member) || member < 0 || member > 4) {
    throw Error('Kies een eerste poortcijfer van 0 tot en met 4.');
  }
  const lines = rawConfig.replace(/\r\n?/g, '\n').split('\n');
  let banner = null;
  let current = null;
  let negotiationChanges = 0;
  let omittedNoIPv6Cef = false;
  const omittedEmptySections = [];
  const hostnames = [];
  const interfaces = new Map();
  const physicalPorts = [];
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
      // Peer descriptions use the established Rack 4 labels, independently of the local member.
      return line.replace(/(SW-BRU-CORE[12][_\s-]+)(?:Gi|GigabitEthernet)0\/0\/(47-48|47|48)(?![\d/])/gi,
        (_, peer, ports) => peer + 'Gi1/0/' + ports);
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
        if (Number.isInteger(port)) physicalPorts.push({port,index});
      }
    } else if (/^\S/.test(line)) {
      current = null;
    }

    const command = line.trim().replace(/[ \t]+/g, ' ').toLowerCase();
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
  const parkingRanges = catalyst3750X48P ? compactParkingRanges(converted, physicalPorts, member) : [];
  return {config:converted.join('\n'), negotiationChanges, omittedEmptySections, omittedNoIPv6Cef, parkingRanges};
}
