import {panosTrain, preparePAN} from './pan-upload-core.mjs?v=20261203-pa440-usb-1';

export const PA440_101_TRAIN = '10.1';

// Previous reviews used SHA-256 after the two version filters, with LF endings.
const reviewedCommandsHashes = new Map([
  ['FW-NY', new Set([
    'b85b9fb12c1b6c15de653a54bce201a998586f4fbd20103643bd49330ef655a6',
    'b3fd4e875bc934b7e4b166fd388de7c764548beebfd671720f469f5ebeb3e879',
  ])],
  ['FW-BRU', new Set([
    '281cafea02315d04d08b88182e0060d895306e1046117ddadc120f013b41ba39',
  ])],
]);

// Reviewed 11.2.5 cache snapshots after the December 1 port changes, before translation.
const currentSourceHashes = new Map([
  ['FW-NY', '162d8b16e18e7642b09eb81dbf92f0e983e5c30038fef583d77bb42b2b3a4a3d'],
  ['FW-BRU', 'f1c6f93c9a91129ea1c11c2ea29f167efc80d7edc6c99081fe445586f11613e8'],
]);
const schoolProfiles = [
  {id:'pan101', train:PA440_101_TRAIN},
  {id:'pan102', train:'10.2'},
];
const schoolModels = ['PA-440', 'PA-220'];
const vmMacSetting = /^set deviceconfig setting auto-mac-detect (?:yes|no)$/;
const explicitTunnelMode = /^set network tunnel ipsec [\w.-]+ ipsec-mode tunnel$/;
const emptySharedHeader = /^set shared (?:application|application-group|service|service-group)$/;
const interfaceDependent = /^set (?:deviceconfig system route service|network (?:ike gateway|tunnel (?:ipsec|gre))) /;
const routerMembership = /^set network virtual-router [\w.-]+ interface /;
const redistributionProfile = /^set network virtual-router [\w.-]+ protocol redist-profile /;
const lldpAddress = /^set network profiles lldp-profile [\w.-]+ option-tlvs management-address iplist [\w.-]+ /;
const lldpAssignment = /^set network interface ethernet \S+ layer3 lldp /;
const ikeIdType = /^(set network ike gateway [\w.-]+ (?:local|peer)-id) type ipaddr$/;
const ikeGateway = /^set network ike gateway ([\w.-]+) (.+)$/;

function filterPAN10Defaults(commands) {
  return commands.filter(command => !vmMacSetting.test(command) && !explicitTunnelMode.test(command));
}

async function hashCommands(commands) {
  const bytes = new TextEncoder().encode(commands.join('\n') + '\n');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function orderFwBru(commands) {
  const ordered = [];
  const afterInterfaces = [];
  const beforeRouterProtocols = [];
  for (const command of commands) {
    if (emptySharedHeader.test(command)) continue;
    if (interfaceDependent.test(command)) afterInterfaces.push(command);
    else if (routerMembership.test(command)) beforeRouterProtocols.push(command);
    else ordered.push(command);
  }
  // The reviewed FW-BRU snapshot declares its interfaces immediately before its zones.
  const firstZone = ordered.findIndex(command => command.startsWith('set zone '));
  ordered.splice(firstZone, 0, ...afterInterfaces);
  const firstRouterCommand = ordered.findIndex(command => command.startsWith('set network virtual-router '));
  ordered.splice(firstRouterCommand, 0, ...beforeRouterProtocols);
  return ordered;
}

async function reviewedPreviousCommands(commands, device) {
  const reviewed = reviewedCommandsHashes.get(device);
  if (!reviewed) return null;
  const translated = filterPAN10Defaults(commands);
  return reviewed.has(await hashCommands(translated)) ? translated : null;
}

export async function preparePa440101(commands, device) {
  const translated = await reviewedPreviousCommands(commands, device);
  if (!translated) return null;
  return device === 'FW-BRU' ? orderFwBru(translated) : translated;
}

function combineIkeIdentities(commands) {
  const combined = [];
  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index];
    const identity = ikeIdType.exec(command);
    if (!identity) {
      combined.push(command);
      continue;
    }
    const prefix = `${identity[1]} id `;
    const value = commands[index + 1];
    if (!value?.startsWith(prefix)) return null;
    // PAN-OS can require the ID type and value together when creating the identity.
    combined.push(`${command} id ${value.slice(prefix.length)}`);
    index += 1;
  }
  return combined;
}

function orderSchoolCommands(commands) {
  const ordered = [];
  const managementAddressInterfaces = [];
  const managementAddressValues = [];
  const lldpAssignments = [];
  const afterInterfaces = [];
  const routerInterfaces = [];
  const redistributionProfiles = [];
  for (const command of commands) {
    if (emptySharedHeader.test(command)) continue;
    const lldpPath = lldpAddress.exec(command);
    if (lldpPath) {
      const field = command.slice(lldpPath[0].length);
      (field.startsWith('interface ') ? managementAddressInterfaces : managementAddressValues).push(command);
    } else if (lldpAssignment.test(command)) lldpAssignments.push(command);
    else if (interfaceDependent.test(command)) afterInterfaces.push(command);
    else if (routerMembership.test(command)) routerInterfaces.push(command);
    else if (redistributionProfile.test(command)) redistributionProfiles.push(command);
    else ordered.push(command);
  }

  // The reviewed snapshots declare their interfaces immediately before their zones.
  const firstZone = ordered.findIndex(command => command.startsWith('set zone '));
  if (firstZone < 0) return null;
  ordered.splice(firstZone, 0, ...managementAddressInterfaces, ...managementAddressValues,
    ...lldpAssignments, ...afterInterfaces);
  const firstRouterCommand = ordered.findIndex(command => command.startsWith('set network virtual-router '));
  if (firstRouterCommand < 0) return null;
  ordered.splice(firstRouterCommand, 0, ...routerInterfaces, ...redistributionProfiles);
  return combineIkeIdentities(ordered);
}

function validatedCommands(commands) {
  if (!Array.isArray(commands) || !commands.every(command => typeof command === 'string')) return null;
  try {
    const prepared = preparePAN(commands.join('\n'));
    if (prepared.length === commands.length && prepared.every((command, index) => command === commands[index])) {
      return prepared;
    }
  } catch {
    // Invalid input never becomes a selectable profile.
  }
  return null;
}

function missingVpnGateway(commands) {
  const entries = (commands ?? []).map(command => ikeGateway.exec(command)).filter(Boolean);
  const names = new Set(entries.map(match => match[1]));
  if (names.size !== 1 || entries.some(match => match[2].startsWith('authentication '))) return undefined;
  return entries[0][1];
}

export function preparePANProfileCommands({commands, vpnGateway}, key) {
  if (!vpnGateway) return commands;
  const prefix = `set network ike gateway ${vpnGateway} `;
  const position = commands.findLastIndex(command => command.startsWith(prefix));
  const keyError = message => Object.assign(Error(message), {code:'PAN_IKE_KEY'});
  const invalid = () => keyError('De VPN-sleutel kan niet via deze CLI worden ingevoerd. Gebruik XML via MGT.');
  if (typeof key !== 'string' || !key.trim()) throw keyError(`Vul eerst de VPN-sleutel voor ${vpnGateway} in.`);
  if (position < 0 || !/^[\w.-]+$/.test(vpnGateway) || key.length > 255 || /[^\x20-\x7e]/.test(key)) throw invalid();
  const quoted = key.replace(/["\\]/g, '\\$&');
  let command;
  try {
    [command] = preparePAN(`${prefix}authentication pre-shared-key key "${quoted}"`);
  } catch {
    throw invalid();
  }
  return commands.toSpliced(position + 1, 0, command);
}

export async function preparePANUploadProfiles(commands, deviceName, sourceTrain) {
  const train = panosTrain(sourceTrain);
  const currentHash = currentSourceHashes.get(deviceName);
  const source = train && currentHash ? validatedCommands(commands) : null;
  let reviewed = null;
  let current = false;
  if (source && train === '11.2') {
    current = await hashCommands(source) === currentHash;
    reviewed = current ? filterPAN10Defaults(source) : await reviewedPreviousCommands(source, deviceName);
  }
  // Both school trains use legacy routing and the implicit IPsec tunnel mode.
  const translated = reviewed ? orderSchoolCommands(reviewed) : null;
  const vpnGateway = missingVpnGateway(translated);
  const physicalNote = (current ? '' : 'Oudere cachekopie met de toenmalige poortindeling. ') +
    'Controleer de poort- en zonetoewijzing op de firewall.';

  return [
    ...schoolProfiles.map(({id, train:targetTrain}) => ({
      id,
      label:`PAN-OS ${targetTrain} · PA-440 / PA-220`,
      train:targetTrain,
      models:[...schoolModels],
      commands:translated?.slice() ?? null,
      vpnGateway,
      note:translated ? physicalNote : `Deze cachekopie heeft nog geen beoordeelde vertaling naar PAN-OS ${targetTrain}.`,
    })),
    {
      id:'native',
      label:train ? `PAN-OS ${train} · PA-VM (bron)` : 'PAN-OS · PA-VM (bron)',
      train,
      models:['PA-VM'],
      commands:source,
      note:'Gebruikt de oorspronkelijke cacheopdrachten op een PA-VM met dezelfde PAN-OS-reeks.',
    },
  ];
}
