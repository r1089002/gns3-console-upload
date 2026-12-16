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

// Only for the physical rack workflow. The VM profile must still show the
// original source, including snapshots from before the monitoring migration.
export function physicalPBFIssue(commands, device) {
  const prefix = 'set rulebase pbf rules ZBX-NY-LO-GRE ';
  const rules = commands.filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length));
  if (device !== 'FW-BRU') return rules.length ? 'De PBF-regel voor de Zabbix-loopback hoort alleen op FW-BRU.' : null;

  const problem = 'De PBF-regel voor SNMP naar FW-NY ontbreekt of wijkt af. Controleer de actuele Configcache van FW-BRU.';
  const source = /^set rulebase security rules S02-MONITOR source ([\d.]+)$/;
  const tunnel = /^set network interface tunnel units tunnel\.2 ip ((?:\d+\.){3})(\d+)\/30$/;
  const servers = commands.map(line => source.exec(line)).filter(Boolean);
  const local = commands.map(line => tunnel.exec(line)).filter(Boolean);
  if (servers.length !== 1 || local.length !== 1 ||
      !commands.includes('set service CSN-SNMP-UDP161 protocol udp port 161')) return problem;

  // The other usable host in the /30 is the GRE next hop.
  const octet = Number(local[0][2]);
  if (octet > 254 || ![1,2].includes(octet % 4)) return problem;
  const peer = local[0][1] + (octet % 4 === 1 ? octet + 1 : octet - 1);
  const target = sites.get('FW-NY').loopback.split('/')[0];
  const required = ['from zone TRUST', 'source ' + servers[0][1], 'destination ' + target,
    'service CSN-SNMP-UDP161', 'application any', 'action forward egress-interface tunnel.2',
    'action forward nexthop ip-address ' + peer];
  return rules.length === required.length && required.every(field => rules.includes(field)) ? null : problem;
}

export function panMonitoringReview(device) {
  const site = sites.get(device);
  if (!site) return '';
  const address = site.loopback.split('/')[0];
  const reader = device === 'FW-NY' ? 'Zabbix' : 'De externe SNMP-collector';
  const route = device === 'FW-NY' ? ' Controleer op FW-BRU de PBF-regel voor SNMP via GRE naar FW-NY.' : '';
  return `${reader} leest ${device} uit via loopback ${address}.${route} Kijk na activatie in Zabbix of de RX- en TX-waarden worden bijgewerkt.`;
}

// Render only fixed instructions. Do not copy credentials or source lines to
// the checklist, and never pass the checklist to the serial command builder.
export function panManagementReview(commands, device) {
  const address = mgtAddressFor(device);
  if (!address) return [];
  const management = commands.some(line => /^set +deviceconfig +system +(?:type|ip-address|netmask|default-gateway)(?: +|$)/i.test(line));
  const snmp = /^set +deviceconfig +system +snmp-setting +access-setting +version +v3 +(views|users) +/i;
  const fields = new Set(commands.map(line => snmp.exec(line)?.[1]?.toLowerCase()));
  return [
    (management ? 'De bron bevat MGT-instellingen. Controleer die vóór verzending.' : 'Deze USB-lijst stelt geen MGT-adres in.') +
      ` Controleer op ${device} het lokale doel ${address}/24 en test HTTPS via de beheerpoort.`,
    (fields.has('users') ? 'De bron bevat SNMPv3-gebruikersregels. Controleer die vóór verzending.' :
      fields.has('views') ? 'USB bevat de SNMPv3-view, maar maakt geen gebruiker aan.' :
        'In de USB-lijst ontbreken de SNMPv3-view en de gebruiker.') +
      ' Vergelijk de lokale gebruiker, view, authenticatie en versleuteling met het privéprofiel. Vul ontbrekende gegevens apart op het toestel in.',
    panMonitoringReview(device),
  ];
}
