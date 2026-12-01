export const PA440_101_TRAIN = '10.1';

// SHA-256 of reviewed command lists after the two version filters, with LF endings.
const reviewedCommandsHashes = new Map([
  ['FW-NY', new Set([
    'b85b9fb12c1b6c15de653a54bce201a998586f4fbd20103643bd49330ef655a6',
    'b3fd4e875bc934b7e4b166fd388de7c764548beebfd671720f469f5ebeb3e879',
  ])],
  ['FW-BRU', new Set([
    '281cafea02315d04d08b88182e0060d895306e1046117ddadc120f013b41ba39',
  ])],
]);
const vmMacSetting = /^set deviceconfig setting auto-mac-detect (?:yes|no)$/;
const explicitTunnelMode = /^set network tunnel ipsec [\w.-]+ ipsec-mode tunnel$/;
const emptySharedHeader = /^set shared (?:application|application-group|service|service-group)$/;
const interfaceDependent = /^set (?:deviceconfig system route service|network (?:ike gateway|tunnel (?:ipsec|gre))) /;
const routerMembership = /^set network virtual-router [\w.-]+ interface /;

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

export async function preparePa440101(commands, device) {
  const reviewed = reviewedCommandsHashes.get(device);
  if (!reviewed) return null;
  const translated = commands.filter(command => !vmMacSetting.test(command) && !explicitTunnelMode.test(command));
  const bytes = new TextEncoder().encode(translated.join('\n') + '\n');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (!reviewed.has(hash)) return null;
  return device === 'FW-BRU' ? orderFwBru(translated) : translated;
}
