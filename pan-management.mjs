import {mgtAddressFor} from './pan-xml-mgt.mjs?v=20261204-panos-mgt-address';
import {panSiteIssue} from './pan-24fa.mjs?v=20261216-ny-loopback-1';

const system = 'set deviceconfig system ';
const snmp = system + 'snmp-setting access-setting version v3 ';
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,31}$/.test(value);
const passphrase = value => typeof value === 'string' && /^[a-zA-Z0-9._!@%+=#-]{8,64}$/.test(value);
const validProfile = data => data && identifier(data.user) && identifier(data.view) &&
  data.authproto === 'SHA-256' && data.privproto === 'AES' && passphrase(data.auth) && passphrase(data.priv);

export function boundPanSNMP(payload, device, capturedAt) {
  if (!validProfile(payload) || !device?.id || !mgtAddressFor(device.name) ||
      payload.id !== device.id || payload.name !== device.name ||
      typeof capturedAt !== 'string' || !Number.isFinite(Date.parse(capturedAt)) ||
      payload.capturedAt !== capturedAt) return null;
  const {name, user, view, authproto, privproto, auth, priv} = payload;
  return {name, capturedAt, user, view, authproto, privproto, auth, priv};
}

// The public SET source is previewed before any private fields are requested.
export function privatePANSource(commands) {
  return commands.some(line => /\b(?:authpwd|privpwd|pre-shared-key +key|snmp-setting +access-setting +version +\S+ +users?|community|phash|private-key|password|passphrase)\b/i.test(line));
}

export function managedSourceIssue(commands, device) {
  const issue = panSiteIssue(commands, device);
  if (issue) return issue;
  const managed = /^set +(?:mgt-config|deviceconfig +system +(?:type|ip-address|netmask|default-gateway|permitted-ip|service|snmp-setting))\b/i;
  const views = new Map();
  let selectedView;
  for (const line of commands) {
    if (!managed.test(line)) continue;
    const match = line.startsWith(snmp) && /^views ([\w.-]+) view ([\w.-]+) (oid \d+(?:\.\d+)+|option include|mask 0x[\da-fA-F]+)$/.exec(line.slice(snmp.length));
    if (!match) return 'De bron bevat afwijkende beheer- of SNMP-instellingen. Controleer de Configcache.';
    selectedView ??= match[1];
    const fields = views.get(match[2]) ?? new Set();
    const field = match[3].split(' ')[0];
    if (selectedView !== match[1] || fields.has(field)) return 'De SNMPv3-view is niet eenduidig.';
    fields.add(field);
    views.set(match[2], fields);
  }
  return views.size && [...views.values()].every(fields => fields.size === 3)
    ? null : 'De bron moet één volledige SNMPv3-view bevatten.';
}

// Only the temporary serial queue receives credentials. The preview, cached
// source and non-secret verification plan remain separate.
export function prepareManagedUpload(commands, device, capturedAt, data) {
  const issue = managedSourceIssue(commands, device);
  if (issue || !validProfile(data) || data.name !== device || !capturedAt || data.capturedAt !== capturedAt ||
      !commands.some(line => line.startsWith(snmp + 'views ' + data.view + ' view '))) {
    throw Object.assign(Error(issue || 'Het privéprofiel van Zabbix ontbreekt of past niet bij deze kopie. Open de actuele Configcache opnieuw via GNS3.'), {code:'PAN_PROFILE'});
  }
  const address = mgtAddressFor(device);
  const user = snmp + 'users ' + data.user + ' ';
  return {
    management:{address, username:data.user, view:data.view, authProto:data.authproto, privProto:data.privproto},
    commands:commands.concat([
      system + 'type static', system + 'ip-address ' + address, system + 'netmask 255.255.255.0',
      user + 'view ' + data.view, user + 'authproto ' + data.authproto, user + 'privproto ' + data.privproto,
      user + 'authpwd "' + data.auth + '"', user + 'privpwd "' + data.priv + '"',
    ]),
  };
}
