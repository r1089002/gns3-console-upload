import {mgtAddressFor} from './pan-xml-mgt.mjs?v=20261204-panos-mgt-address';

const sites = new Map([
  ['FW-BRU', {ethernet:'172.16.4.1/30', loopback:'10.4.6.66/32'}],
  ['FW-NY',  {ethernet:'172.16.3.6/30', loopback:'10.1.6.65/32'}],
]);
export const hostnameSetting = /^set +deviceconfig +system +(?:hostname|host-name)(?: +|$)/i;
const ethernetSetting = /^set +network +interface +ethernet +(?:"ethernet1\/1"|'ethernet1\/1'|ethernet1\/1) +layer3 +ip(?: +|$)/i;
const loopbackSetting = /^set +network +interface +loopback +units +(?:"loopback\.1"|'loopback\.1'|loopback\.1) +ip(?: +|$)/i;
const projectSetting = /^set network (?:interface .* (?:ip ["']?172\.16\.[1-4]\.|interface-management-profile CSN-)|virtual-router .* router-id 10\.[14]\.6\.)/i;
const unquote = value => value.replace(/^(["'])([^"']+)\1$/, '$2');

// The rack and standalone upload page require both addresses. The translator
// also handles isolated non-project fragments. Recognise project SET by its
// interface/routing paths even when one or both identity lines were removed.
export function panSiteIssue(commands, device, {fragment = false, singleLine = false} = {}) {
  const site = sites.get(device);
  if (!site) return 'Kies FW-BRU of FW-NY.';
  const names = [], ethernet = [], loopback = [];
  for (const command of commands) {
    if (hostnameSetting.test(command)) names.push(unquote(command.replace(hostnameSetting, '')));
    if (ethernetSetting.test(command)) ethernet.push(unquote(command.replace(ethernetSetting, '')));
    if (loopbackSetting.test(command)) loopback.push(unquote(command.replace(loopbackSetting, '')));
  }
  if (names.length > 1 || names.some(name => name.replace('_', '-').toUpperCase() !== device)) {
    return `Controleer de hostnaam. De geselecteerde firewall is ${device}.`;
  }
  if (fragment && !loopback.length && !commands.some(command => projectSetting.test(command.replace(/ +/g, ' ')))) return null;
  for (const [label, values, expected] of [['ethernet1/1', ethernet, site.ethernet], ['loopback.1', loopback, site.loopback]]) {
    if (singleLine && !values.length) continue;
    if (values.length !== 1 || values[0] !== expected) {
      return `${device} verwacht op ${label} precies één adres (${expected}). Controleer de site en de SET-bron.`;
    }
  }
  return null;
}

// Render only fixed instructions. Do not copy credentials or source lines to
// the checklist, and never pass the checklist to the serial command builder.
export function panManagementReview(commands, device) {
  const address = mgtAddressFor(device);
  if (!address) return [];
  const management = commands.some(line => /^set +deviceconfig +system +(?:type|ip-address|netmask|default-gateway)(?: +|$)/i.test(line));
  const snmp = /^set +deviceconfig +system +snmp-setting +access-setting +version +v3 +(views|users) +/i;
  const fields = new Set(commands.map(line => snmp.exec(line)?.[1]?.toLowerCase()));
  const via = device === 'FW-NY' ? 'Zabbix rechtstreeks via 172.16.1.1' : 'de externe SNMP-collector via 10.4.6.66';
  return [
    (management ? 'De bron bevat MGT-instellingen. Controleer die vóór verzending.' : 'Deze USB-lijst stelt geen MGT-adres in.') +
      ` Controleer op ${device} het lokale doel ${address}/24 en test HTTPS via de beheerpoort.`,
    (fields.has('users') ? 'De bron bevat SNMPv3-gebruikersregels. Controleer die vóór verzending.' :
      fields.has('views') ? 'USB bevat de SNMPv3-view, maar maakt geen gebruiker aan.' :
        'In de USB-lijst ontbreken de SNMPv3-view en de gebruiker.') +
      ' Vergelijk de lokale gebruiker, view, authenticatie en versleuteling met het privéprofiel. Vul ontbrekende gegevens apart op het toestel in.',
    `In GNS3 meet ${via}. Controleer op school de werkelijke meetroute en zoek in Zabbix naar nieuwe verkeersmetingen na activatie.`,
  ];
}
