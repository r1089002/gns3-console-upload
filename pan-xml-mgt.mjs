import { PAN_INPUT_MAX_BYTES, panosTrain } from './pan-upload-core.mjs?v=20261201-mgt-1';

const address = '192.168.1.1';
const laptop = '192.168.1.2';
const netmask = '255.255.255.0';
export const MGT_URL = `https://${address}/`;
const systemCommand = 'set deviceconfig system';
const mgtFields = [
  'type', 'ip-address', 'netmask', 'default-gateway', 'ipv6-address', 'ipv6-default-gateway',
  'permitted-ip', 'service', 'speed-duplex', 'ssl-tls-service-profile',
];

const xmlError = message => Object.assign(new Error(message), {code:'PAN_XML'});
const mgtError = () => Object.assign(new Error('De actieve MGT-instellingen konden niet worden bevestigd.'), {code:'PAN_MGT'});
const child = (parent, name) => Array.from(parent?.children ?? []).find(node => node.tagName === name);
const value = (parent, name) => child(parent, name)?.textContent.trim();

function parseXml(text) {
  if (typeof text !== 'string' || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) return null;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.getElementsByTagName('parsererror').length ? null : doc;
}

export function isPA440RunningXml(text, firmware) {
  const root = parseXml(text)?.documentElement;
  return root?.tagName === 'config' && panosTrain(root.getAttribute('version')) === panosTrain(firmware) &&
    Boolean(child(child(root, 'devices'), 'entry'));
}

function ipv4(value) {
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value ?? '')) return null;
  const octets = value.split('.').map(Number);
  return octets.every(n => n <= 255) ? octets.reduce((total, n) => total * 256 + n, 0) : null;
}

function permitsLaptop(entry) {
  const [host, prefix = '32', ...extra] = (entry.getAttribute('name') ?? '').split('/');
  const ip = ipv4(host);
  if (ip === null || !/^\d{1,2}$/.test(prefix) || Number(prefix) > 32 || extra.length) return false;
  const size = 2 ** (32 - Number(prefix));
  return Math.floor(ip / size) === Math.floor(ipv4(laptop) / size);
}

function interfaceValue(lines, pattern) {
  const matches = lines.map(line => pattern.exec(line)).filter(Boolean);
  if (matches.length !== 1) throw mgtError();
  return matches[0][1].trim();
}

export function readMGTProfile({device, interfaceLines, systemXml}) {
  const link = interfaceValue(interfaceLines, /^Runtime link speed\/duplex\/state:\s*[^/]+\/[^/]+\/(up|down)$/i).toLowerCase();
  const ip = interfaceValue(interfaceLines, /^Ip address:\s*(.*)$/i);
  const mask = interfaceValue(interfaceLines, /^Netmask:\s*(.*)$/i);
  const root = parseXml(systemXml)?.documentElement;
  const system = root?.tagName === 'system' ? root :
    root?.tagName === 'response' && root.getAttribute('status') === 'success' ? child(child(root, 'result'), 'system') : null;
  if (!system) throw mgtError();
  const disabled = value(child(system, 'service'), 'disable-https');
  if (disabled !== undefined && !['yes', 'no'].includes(disabled)) throw mgtError();
  const https = disabled !== 'yes';
  const permitted = Array.from(child(system, 'permitted-ip')?.children ?? []);
  const laptopAllowed = !permitted.length || permitted.some(entry => entry.tagName === 'entry' && permitsLaptop(entry));
  const type = child(system, 'type');
  if (type?.children.length && !child(type, 'static') && !child(type, 'dhcp-client')) throw mgtError();
  const standard = ip === address && mask === netmask && !child(type, 'dhcp-client');
  const commands = [];
  if (!standard) {
    commands.push(`${systemCommand} type static`, `${systemCommand} ip-address ${address} netmask ${netmask}`);
  }
  if (!https) commands.push(`${systemCommand} service disable-https no`);
  return {
    device, link, ip:ipv4(ip) !== null && ip !== '0.0.0.0' ? ip : '', mask, https, laptopAllowed,
    ready:standard && https && laptopAllowed,
    commands:laptopAllowed ? commands : [],
    fields:mgtFields.map(name => [name, child(system, name)]),
  };
}

export function prepareMGTXml(text, target, profile) {
  if (typeof text !== 'string' || text.length > PAN_INPUT_MAX_BYTES ||
      new TextEncoder().encode(text).byteLength > PAN_INPUT_MAX_BYTES) {
    throw xmlError('Kies een XML-bestand van maximaal 2 MiB.');
  }
  const doc = parseXml(text);
  const root = doc?.documentElement;
  const devices = child(root, 'devices');
  const entry = child(devices, 'entry');
  const system = child(child(entry, 'deviceconfig'), 'system');
  const users = child(child(root, 'mgt-config'), 'users');
  const version = root?.getAttribute('version');
  const train = panosTrain(version);
  if (root?.tagName !== 'config' || !train || devices?.children.length !== 1 || !system ||
      !child(child(entry, 'vsys'), 'entry') || !child(users, 'entry')) {
    throw xmlError('Kies een volledige PAN-OS-configuratie-XML met toestel, vsys en beheerders.');
  }
  if (!profile) throw xmlError('Controleer eerst de fysieke PA-440 via USB.');
  if (train !== panosTrain(profile.device.version)) {
    throw xmlError(`De XML is van PAN-OS ${train}. De PA-440 draait PAN-OS ${profile.device.version}.`);
  }
  const hostname = value(system, 'hostname');
  if (hostname?.toUpperCase() !== target) {
    const source = /^[a-z0-9.-]{1,63}$/i.test(hostname ?? '') ? hostname : 'een onbekend toestel';
    throw xmlError(`De XML hoort bij ${source}. Geselecteerd is ${target}.`);
  }
  const placeholder = /^(?:\[?(?:MASKED|REDACTED|PRIVATE|AFGESCHERMD)\]?|\*{3,}|\{\{.+\}\}|\$\{.+\}|<[^<>]+>)$/i;
  if (Array.from(root.getElementsByTagName('*')).some(node => !node.children.length && placeholder.test(node.textContent.trim()))) {
    throw xmlError('De XML bevat afgeschermde of oningevulde waarden. Kies een bruikbare kopie van deze PA-440.');
  }
  if (!profile.ready) throw xmlError('Controleer de actieve standaardinstellingen van MGT voordat je de XML klaarzet.');

  for (const [name, current] of profile.fields) {
    for (const old of Array.from(system.children).filter(node => node.tagName === name)) old.remove();
    if (current) system.append(doc.importNode(current, true));
  }
  const type = child(system, 'type') ?? system.appendChild(doc.createElement('type'));
  if (!child(type, 'static')) type.append(doc.createElement('static'));
  for (const [key, setting] of [['ip-address', address], ['netmask', netmask]]) {
    const node = child(system, key) ?? system.appendChild(doc.createElement(key));
    node.textContent = setting;
  }
  return new XMLSerializer().serializeToString(doc);
}
