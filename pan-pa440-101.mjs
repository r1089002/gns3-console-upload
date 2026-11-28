export const PA440_101_TRAIN = '10.1';

// SHA-256 of each reviewed FW-NY target in upload order, with LF endings.
const reviewedCommandsHashes = new Set([
  'b85b9fb12c1b6c15de653a54bce201a998586f4fbd20103643bd49330ef655a6',
  'b3fd4e875bc934b7e4b166fd388de7c764548beebfd671720f469f5ebeb3e879',
]);
const vmMacSetting = /^set deviceconfig setting auto-mac-detect (?:yes|no)$/;
const explicitTunnelMode = /^set network tunnel ipsec [\w.-]+ ipsec-mode tunnel$/;

export async function preparePa440101(commands) {
  const translated = commands.filter(command => !vmMacSetting.test(command) && !explicitTunnelMode.test(command));
  const bytes = new TextEncoder().encode(translated.join('\n') + '\n');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return reviewedCommandsHashes.has(hash) ? translated : null;
}
