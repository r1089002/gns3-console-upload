import {panosTrain, preparePAN} from './pan-upload-core.mjs?v=20261203-panos-overwrite-ready';

export const PA440_101_TRAIN = '10.1';

const projectFirewalls = new Set(['FW-NY', 'FW-BRU']);
const schoolProfiles = [
  {id:'pan101', train:PA440_101_TRAIN},
  {id:'pan102', train:'10.2'},
];
const schoolModels = ['PA-440', 'PA-220'];
const vmMacSetting = /^set deviceconfig setting auto-mac-detect (?:yes|no)$/;
const explicitTunnelMode = /^set network tunnel ipsec [\w.-]+ ipsec-mode tunnel$/;
const ipsecMode = /^set network tunnel ipsec \S+ ipsec-mode /;
const hostnameSetting = 'set deviceconfig system hostname ';
const emptySharedHeader = /^set shared (?:application|application-group|service|service-group)$/;
const interfaceDependent = /^set (?:deviceconfig system route service|network (?:ike gateway|tunnel (?:ipsec|gre))) /;
const routerMembership = /^set network virtual-router [\w.-]+ interface /;
const redistributionProfile = /^set network virtual-router [\w.-]+ protocol redist-profile /;
const routingPrerequisite = /^set network virtual-router (?:[\w.-]+|"[^"]+") protocol (?:bgp (?:router-id|local-as)|ospf router-id) /;
const lldpAddress = /^set network profiles lldp-profile [\w.-]+ option-tlvs management-address iplist [\w.-]+ /;
const lldpAssignment = /^set network interface ethernet \S+ layer3 lldp /;
const ikeIdType = /^(set network ike gateway [\w.-]+ (?:local|peer)-id) type ipaddr$/;
const ikeGateway = /^set network ike gateway ([\w.-]+) (.+)$/;

function filterPAN10Defaults(commands) {
  return commands.filter(command => !vmMacSetting.test(command) && !explicitTunnelMode.test(command));
}

export async function preparePa440101(commands, device) {
  return projectFirewalls.has(device) ? translateSchoolCommands(validatedCommands(commands), device) : null;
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

  // PAN-OS SET exports declare the interface sections before the zones.
  const firstZone = ordered.findIndex(command => command.startsWith('set zone '));
  if (firstZone < 0) return null;
  ordered.splice(firstZone, 0, ...managementAddressInterfaces, ...managementAddressValues,
    ...lldpAssignments, ...afterInterfaces);
  const firstRouterCommand = ordered.findIndex(command => command.startsWith('set network virtual-router '));
  if (firstRouterCommand < 0) return null;
  const remaining = ordered.splice(firstRouterCommand);
  // Configcache can list activation before the fields PAN-OS needs to enable routing.
  ordered.push(...routerInterfaces, ...redistributionProfiles,
    ...remaining.filter(command => routingPrerequisite.test(command)),
    ...remaining.filter(command => !routingPrerequisite.test(command)));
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

function translateSchoolCommands(source, device) {
  if (!source || source.some(command =>
    (command.startsWith(hostnameSetting) &&
      command.slice(hostnameSetting.length).replace(/^["']|["']$/g, '').toUpperCase() !== device) ||
    (ipsecMode.test(command) && !explicitTunnelMode.test(command)))) return null;
  return orderSchoolCommands(filterPAN10Defaults(source));
}

function missingVpnGateway(commands) {
  const entries = (commands ?? []).map(command => ikeGateway.exec(command))
    .filter(match => match?.[1] === 'IKE-NY-BRU');
  if (entries.length && !entries.some(match => match[2].startsWith('authentication '))) return 'IKE-NY-BRU';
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
  const firstIdentity = commands.findIndex(line => line.startsWith(`${prefix}local-id `) ||
    line.startsWith(`${prefix}peer-id `));
  // PAN-OS interprets the ID according to the authentication already set on the gateway.
  return commands.toSpliced(firstIdentity < 0 ? position + 1 : firstIdentity, 0, command);
}

export async function preparePANUploadProfiles(commands, deviceName, sourceTrain) {
  const train = panosTrain(sourceTrain);
  const source = train && projectFirewalls.has(deviceName) ? validatedCommands(commands) : null;
  // Both school trains use legacy routing and the implicit IPsec tunnel mode.
  const translated = train === '11.2' ? translateSchoolCommands(source, deviceName) : null;
  const vpnGateway = missingVpnGateway(translated);

  return [
    ...schoolProfiles.map(({id, train:targetTrain}) => ({
      id,
      label:`PAN-OS ${targetTrain} · PA-440 / PA-220`,
      train:targetTrain,
      models:[...schoolModels],
      commands:translated?.slice() ?? null,
      vpnGateway,
      note:translated ? 'Controleer de poort- en zonetoewijzing van deze Configcache-kopie.'
        : `Deze Configcache-kopie kan niet worden vertaald naar PAN-OS ${targetTrain}.`,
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
