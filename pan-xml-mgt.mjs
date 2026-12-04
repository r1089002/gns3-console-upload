const managementAddresses = new Map([
  ['FW-NY', '192.168.1.1'],
  ['FW-BRU', '192.168.1.2'],
]);
export const MGT_LAPTOP_IP = '192.168.1.10';
const netmask = '255.255.255.0';
const systemCommand = 'set deviceconfig system';
const mgtError = () => Object.assign(new Error('De actieve MGT-instellingen konden niet worden bevestigd.'), {code:'PAN_MGT'});
const child = (parent, name) => Array.from(parent?.children ?? []).find(node => node.tagName === name);
const value = (parent, name) => child(parent, name)?.textContent.trim();

export function mgtAddressFor(firewall) {
  return managementAddresses.get(firewall);
}

function parseXml(text) {
  if (typeof text !== 'string' || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) return null;
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return doc.getElementsByTagName('parsererror').length ? null : doc;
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
  return Math.floor(ip / size) === Math.floor(ipv4(MGT_LAPTOP_IP) / size);
}

function interfaceValue(lines, pattern) {
  const matches = lines.map(line => pattern.exec(line)).filter(Boolean);
  if (matches.length !== 1) throw mgtError();
  return matches[0][1].trim();
}

export function readMGTProfile({device, interfaceLines, systemXml}, firewall) {
  const address = mgtAddressFor(firewall);
  if (!address) throw mgtError();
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
  };
}
