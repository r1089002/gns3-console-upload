export const PAN_INPUT_MAX_BYTES = 2 * 1024 * 1024;
export const PAN_PAGER_PROMPT = /^\u0007*(?:--More--|\(END\)|lines \d+-\d+)[ \t]*$/i;

// PAN-OS 11.2 configuration roots for a firewall, including multi-vsys output.
const configRoots = new Set([
  'address', 'address-group', 'application', 'application-filter', 'application-group', 'application-tag',
  'authentication-object', 'captive-portal', 'cloud-identity-engine', 'device-object', 'deviceconfig',
  'disable-inspect', 'display-name', 'dns-proxy', 'dynamic-user-group', 'email-scheduler', 'external-list',
  'global-protect', 'group-mapping', 'import', 'iptag-include-exclude-list', 'ipuser-include-exclude-list',
  'log-settings', 'mgt-config', 'network', 'pdf-summary-report', 'profile-group', 'profiles',
  'redistribution-agent', 'redistribution-collector', 'region', 'report-group', 'reports', 'route',
  'rulebase', 'schedule', 'sdwan-interface-profile', 'service', 'service-group', 'setting', 'shared', 'tag',
  'threats', 'ts-agent', 'url-admin-override', 'url-content-types', 'user-context-segment', 'user-id-collector',
  'user-id-ssl-auth', 'vm-info-source', 'vsys', 'x-authenticated-user', 'zone',
]);
const operationalBranches = {
  application: new Set([
    'dump-unknown', 'cache', 'supernode', 'heuristics', 'use-cache-for-identification', 'use-simple-appsigs',
    'use-appid-cache-ssl-sni', 'notify-user', 'dump', 'traceroute',
  ]),
  'global-protect': new Set(['arg-maxlen', 'satellite-serialnumberip-auth', 'global-protect-portal', 'redirect']),
};
const unsafeInput = /[\p{C}\p{Zl}\p{Zp}]|[^\S ]/u;
const placeholder = /<[^<>]+>|\$\{|\{\{|\*{3,}|\b(?:masked|redacted|placeholder|change[-_]?me|replace[-_]?me|todo)\b/i;
const interactivePassword = /^set +mgt-config +users +(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^ ]+) +password(?: |$)/;
const promptPattern = /^([\w.@-]+)@([\w.-]+)(?:\([\w-]+\))?([>#])$/;

function panError(code, message) {
  return Object.assign(new Error(message), {code});
}

function inputError(line) {
  return panError('PAN_INPUT', `Regel ${line} bevat geen ondersteunde, volledig ingevulde PAN-OS-set-opdracht.`);
}

function checkInputSize(text) {
  if (text.length > PAN_INPUT_MAX_BYTES || new TextEncoder().encode(text).byteLength > PAN_INPUT_MAX_BYTES) {
    throw panError('PAN_INPUT', 'De PAN-OS-invoer is groter dan 2 MiB.');
  }
}

function validArguments(command) {
  let quote = '';
  let escaped = false;
  for (const character of command) {
    // The serial CLI interprets a question mark as help in interactive mode.
    if (character === '?' || (!quote && ';|<>#'.includes(character))) return false;
    if (escaped) {
      escaped = false;
    } else if (character === '\\') {
      escaped = true;
    } else if (character === quote) {
      quote = '';
    } else if (!quote && (character === '"' || character === "'")) {
      quote = character;
    }
  }
  return !quote && !escaped;
}

function checkedCommand(line, number) {
  if (typeof line !== 'string' || unsafeInput.test(line)) throw inputError(number);
  const command = line.trim();
  const path = /^set +([a-z][a-z0-9-]*) +(\S+)/.exec(command);
  if (!path || !configRoots.has(path[1]) || operationalBranches[path[1]]?.has(path[2]) ||
      placeholder.test(command) || interactivePassword.test(command) || !validArguments(command)) throw inputError(number);
  return command;
}

export function preparePAN(text) {
  if (typeof text !== 'string') throw panError('PAN_INPUT', 'Plak de voorbereide PAN-OS-set-opdrachten als tekst.');
  checkInputSize(text);
  const commands = [];
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (unsafeInput.test(line)) throw inputError(index + 1);
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) commands.push(checkedCommand(trimmed, index + 1));
  }
  if (!commands.length) throw panError('PAN_INPUT', 'Voeg minstens één PAN-OS-set-opdracht toe.');
  return commands;
}

function responseLines(output) {
  if (typeof output !== 'string') return [];
  return output.replace(/\u001b\[[0-9;]*[Km]/g, '').split(/\r\n?|\n/)
    .map(line => line.replace(/^[ \t]+|[ \t]+$/g, '')).filter(Boolean);
}

function parsePrompt(line) {
  const text = line?.replace(/^\u0007+/, '') ?? '';
  const match = promptPattern.exec(text);
  if (!match) return null;
  return {mode:match[3] === '>' ? 'operational' : 'configuration', hostname:match[2], user:match[1], text};
}

export function panPrompt(output) {
  return parsePrompt(responseLines(output).at(-1));
}

function acceptPrompt(output) {
  const tail = responseLines(output).at(-1) ?? '';
  return Boolean(parsePrompt(tail)) || PAN_PAGER_PROMPT.test(tail) ||
    /^(?:[\w.-]+\s+login|login|username|(?:enter\s+)?(?:old\s+|new\s+|confirm\s+|retype\s+)?password):$/i.test(tail);
}

function checkAbort(signal) {
  if (signal?.aborted) throw panError('PAN_ABORTED', 'PAN-OS-overdracht afgebroken.');
}

async function readCommand(exchange, command, signal, step, timeoutMs) {
  checkAbort(signal);
  let output;
  try {
    output = await exchange(command, {acceptAdditionalPrompt:acceptPrompt, signal, timeoutMs});
  } catch (error) {
    checkAbort(signal);
    const problem = error?.code === 'SERIAL_TIMEOUT' ? 'Er kwam geen tijdig antwoord' : 'De seriële communicatie werd onderbroken';
    throw panError('PAN_EXCHANGE', `${problem} tijdens ${step}.`);
  }
  checkAbort(signal);
  const lines = responseLines(output);
  const tail = lines.pop() ?? '';
  if (PAN_PAGER_PROMPT.test(tail)) {
    throw panError('PAN_PAGER', `De firewall wacht tijdens ${step} op de volgende pagina.`);
  }
  return {prompt:parsePrompt(tail), lines, output};
}

function commandBody(response, command, before) {
  const prompt = before?.text;
  for (const [index, line] of response.lines.entries()) {
    const echo = prompt && line.startsWith(prompt) ? line.slice(prompt.length).replace(/^[ \t]+/, '') : line;
    if (echo === command) return response.lines.slice(index + 1);
    // The physical CLI can redraw partial input before echoing the full command.
    if (!echo || !command.startsWith(echo)) break;
  }
  return null;
}

export async function preparePANConsole(exchange, promptText, {signal} = {}) {
  const prompt = panPrompt(promptText);
  if (prompt?.mode !== 'operational') {
    throw panError('PAN_PROMPT', 'Open de operationele PAN-OS-prompt (>) en probeer opnieuw.');
  }
  for (const command of ['set cli pager off', 'set cli terminal height 500', 'set cli terminal width 500']) {
    const response = await readCommand(exchange, command, signal, 'de terminalvoorbereiding');
    // A terminal preference can return directly to the prompt without a command echo.
    if (response.prompt?.text !== prompt.text) {
      throw panError('PAN_TERMINAL', `De oorspronkelijke operationele prompt ontbreekt na “${command}”. Controleer de console.`);
    }
  }
}

const identityFields = {model:'model', version:'sw-version', hostname:'hostname', serial:'serial'};

function identityError() {
  return panError('PAN_IDENTITY', 'De identiteit van de aangesloten Palo Alto-firewall kon niet worden bevestigd.');
}

function validIdentity(device) {
  return typeof device?.model === 'string' && /^(?:PA-VM|PA-\d[A-Z0-9-]*)$/i.test(device.model) &&
    typeof device.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9]+)*$/i.test(device.version) &&
    typeof device.hostname === 'string' && /^[\w.-]+$/.test(device.hostname) &&
    typeof device.serial === 'string' && /^[a-z0-9-]{3,64}$/i.test(device.serial) && /[1-9]/.test(device.serial);
}

async function inspectPAN(exchange, signal) {
  const command = 'show system info';
  const response = await readCommand(exchange, command, signal, 'de toestelcontrole');
  if (response.prompt?.mode !== 'operational') {
    throw panError('PAN_PROMPT', 'Open de operationele PAN-OS-prompt (>) en controleer de firewall opnieuw.');
  }
  const info = commandBody(response, command, response.prompt);
  if (!info) throw identityError();
  const fields = new Map();
  for (const line of info) {
    const match = /^([a-z0-9_-]+):[ \t]*(.*)$/.exec(line);
    if (!match || fields.has(match[1]) || /^(?:error|warning|failure)$/.test(match[1])) throw identityError();
    fields.set(match[1], match[2]);
  }
  const device = Object.fromEntries(Object.entries(identityFields).map(([key, field]) => [key, fields.get(field)]));
  if (!validIdentity(device) || device.hostname.toLowerCase() !== response.prompt.hostname.toLowerCase()) throw identityError();
  return {device, prompt:response.prompt};
}

export async function identifyPAN(exchange, {signal} = {}) {
  return (await inspectPAN(exchange, signal)).device;
}

async function inspectPA440Console(exchange, promptText, signal) {
  const initial = panPrompt(promptText);
  if (!initial) throw panError('PAN_PROMPT', 'Druk op Enter en meld je aan op de fysieke firewall.');
  const operational = initial.text.slice(0, -1) + '>';
  if (initial.mode === 'configuration') {
    const response = await readCommand(exchange, 'exit', signal, 'het terugkeren naar de operationele prompt');
    if (response.prompt?.text !== operational) throw identityError();
  }
  await preparePANConsole(exchange, operational, {signal});
  const {device, prompt} = await inspectPAN(exchange, signal);
  if (prompt.text !== operational) throw identityError();
  if (device.model.toUpperCase() !== 'PA-440') {
    throw panError('PAN_MODEL', `XML via MGT verwacht een PA-440. De console meldt een ${device.model}.`);
  }

  return {device, prompt};
}

async function readPANOperational(exchange, command, prompt, signal, step, timeoutMs) {
  const response = await readCommand(exchange, command, signal, step, timeoutMs);
  const body = commandBody(response, command, prompt);
  if (response.prompt?.text !== prompt.text || !body ||
      body.some(line => /^(?:Invalid syntax|Unknown command|Server error|Error:)/i.test(line))) {
    throw panError('PAN_MGT', `De firewall gaf geen bevestigd antwoord tijdens ${step}.`);
  }
  return {body, output:response.output};
}

async function withPANXmlOutput(exchange, prompt, signal, read) {
  const enabled = await readCommand(exchange, 'set cli op-command-xml-output on', signal, 'het instellen van XML-uitvoer');
  if (enabled.prompt?.text !== prompt.text) throw identityError();
  try {
    return await read();
  } finally {
    if (!signal?.aborted) {
      const restored = await readCommand(exchange, 'set cli op-command-xml-output off', signal, 'het herstellen van de console-uitvoer');
      if (restored.prompt?.text !== prompt.text) throw identityError();
    }
  }
}

export async function inspectPANManagement(exchange, promptText, {signal} = {}) {
  const {device, prompt} = await inspectPA440Console(exchange, promptText, signal);
  const {body:interfaceLines} = await readPANOperational(exchange, 'show interface management', prompt, signal,
    'de uitlezing van de beheerpoort');
  const system = await withPANXmlOutput(exchange, prompt, signal, () =>
    readPANOperational(exchange, 'show config running xpath devices/entry/deviceconfig/system', prompt, signal,
      'de uitlezing van de actieve MGT-instellingen'));
  const systemXml = system.body.join('\n');
  return {device, interfaceLines, systemXml};
}

export async function readPA440RunningXML(exchange, promptText, {signal} = {}) {
  const {device, prompt} = await inspectPA440Console(exchange, promptText, signal);
  if (panosTrain(device.version) !== '10.1') {
    throw panError('PAN_VERSION', `Dit downloadprofiel gebruikt PAN-OS 10.1. De PA-440 draait ${device.version}.`);
  }
  const {output} = await withPANXmlOutput(exchange, prompt, signal, () =>
    readPANOperational(exchange, 'show config running', prompt, signal, 'de uitlezing van de actieve XML', 150000));
  const wire = output.replace(/\u001b\[[0-9;]*[Km]/g, '');
  const start = /<config(?=[\s>])/.exec(wire);
  const end = wire.lastIndexOf('</config>');
  if (!start || end <= start.index) throw panError('PAN_XML', 'Geen volledige running-config-XML ontvangen.');
  const current = await inspectPAN(exchange, signal);
  if (current.prompt.text !== prompt.text || Object.keys(identityFields).some(key => current.device[key] !== device[key])) {
    throw identityError();
  }
  return {device, xml:wire.slice(start.index, end + '</config>'.length)};
}

export function panosTrain(version) {
  if (typeof version !== 'string' || version.length > 32) return null;
  return /^(\d{1,3}\.\d{1,3})(?:\.\d+(?:-[a-z0-9]+)*)?$/i.exec(version)?.[1] ?? null;
}

export function isPANCommitCommand(input) {
  const [verb, argument] = input.replaceAll('?', '').trim().toLowerCase().split(/[\s;|]+/, 2);
  const command = verb && 'run'.startsWith(verb) ? argument : verb;
  return Boolean(command) && ('commit'.startsWith(command) || command === 'commit-all');
}

async function readPANAtPrompt(exchange, command, prompt, signal, step, timeoutMs) {
  const response = await readCommand(exchange, command, signal, step, timeoutMs);
  if (response.prompt?.text !== prompt.text) return null;
  const body = commandBody(response, command, prompt);
  if (prompt.mode === 'configuration' && body?.at(-1) === '[edit]') body.pop();
  return body;
}

async function readCandidateDiff(exchange, prompt, signal) {
  const command = prompt.mode === 'configuration' ? 'run show config diff' : 'show config diff';
  const diff = await readPANAtPrompt(exchange, command, prompt, signal, 'de kandidaatcontrole', 60000);
  if (diff?.length === 0 || diff?.join('\n') === 'No configuration changes.') return [];
  if (diff?.some(line => /^[+-]\s+\S/.test(line))) return diff;
  throw panError('PAN_CANDIDATE', 'De PAN-OS-kandidaatconfiguratie kon niet worden gecontroleerd.');
}

async function readPANConfigSection(exchange, path, tag, prompt, signal) {
  const response = await readCommand(exchange, `show config running xpath ${path}`, signal,
    'het controleren van de bestaande poorten', 60000);
  const xmlStart = response.output.indexOf('<response');
  const xmlEnd = response.output.lastIndexOf('</response>') + '</response>'.length;
  if (response.prompt?.text !== prompt.text || xmlStart < 0 || xmlEnd <= xmlStart) {
    throw panError('PAN_PORTS', 'De firewall gaf geen volledige XML voor de bestaande poortinstellingen.');
  }
  const document = new DOMParser().parseFromString(response.output.slice(xmlStart, xmlEnd), 'application/xml');
  const result = document.querySelector('response[status="success"] > result');
  if (!result || document.querySelector('parsererror')) {
    throw panError('PAN_PORTS', 'De bestaande poortinstellingen konden niet worden gelezen.');
  }
  if (!result.children.length && !result.textContent.trim()) return null;
  if (result.children.length === 1 && result.firstElementChild.localName === tag) return result.firstElementChild;
  throw panError('PAN_PORTS', 'De firewall gaf een onverwachte indeling voor de bestaande poorten.');
}

function panObjectName(entry) {
  const name = entry?.getAttribute('name');
  if (!name || !/^[\w. -]+$/.test(name)) {
    throw panError('PAN_PORTS', 'Een bestaande NAT- of BGP-verwijzing heeft een onverwachte objectnaam.');
  }
  return name.includes(' ') ? `"${name}"` : name;
}

async function planPANAddressReferences(queue, addresses, exchange, prompt, signal) {
  const isRetired = node => Boolean(node && addresses.has(node.textContent.trim().split('/')[0]));
  const changes = [];
  const nat = await readPANConfigSection(exchange, 'devices/entry/vsys/entry/rulebase/nat', 'nat', prompt, signal);
  for (const ip of nat?.querySelectorAll('rules > entry > source-translation interface-address > ip') ?? []) {
    if (!isRetired(ip)) continue;
    if (!queue.some(command => command.startsWith('set rulebase nat rules '))) {
      throw panError('PAN_PORTS', 'Een bestaande NAT-regel gebruikt een oud poortadres en het doelprofiel bevat geen NAT-regels.');
    }
    changes.push(`delete rulebase nat rules ${panObjectName(ip.closest('rules > entry'))}`);
  }
  const routers = await readPANConfigSection(exchange, 'devices/entry/network/virtual-router', 'virtual-router', prompt, signal);
  for (const group of routers?.querySelectorAll('entry > protocol > bgp > peer-group > entry') ?? []) {
    const peers = [...group.querySelectorAll(':scope > peer > entry')];
    const retired = peers.filter(peer => isRetired(peer.querySelector(':scope > local-address > ip')));
    if (!retired.length) continue;
    const router = panObjectName(group.closest('virtual-router > entry'));
    if (!queue.some(command => command.startsWith(`set network virtual-router ${router} protocol bgp peer-group `))) {
      throw panError('PAN_PORTS', 'Een bestaande BGP-peer gebruikt een oud poortadres buiten de router van het doelprofiel.');
    }
    const path = `delete network virtual-router ${router} protocol bgp peer-group ${panObjectName(group)}`;
    if (retired.length === peers.length) changes.push(path);
    else for (const peer of retired) changes.push(`${path} peer ${panObjectName(peer)}`);
  }
  return [...new Set(changes)];
}

async function planPANPortChanges(queue, exchange, prompt, signal) {
  const portZones = new Map();
  const portIPs = new Map();
  for (const command of queue) {
    const zone = /^set zone ([\w.-]+) network layer3 (?:\[ *([^\]]+)\]|([\w./-]+))$/.exec(command);
    if (zone) {
      for (const port of (zone[2] ?? zone[3]).trim().split(/ +/)) {
        if (!/^[\w./-]+$/.test(port) || (portZones.has(port) && portZones.get(port) !== zone[1])) {
          throw panError('PAN_PORTS', 'De verzendlijst bevat een ongeldige of dubbele zonetoewijzing.');
        }
        portZones.set(port, zone[1]);
      }
    }
    const ip = /^set network interface ethernet (ethernet\d+\/\d+) layer3 ip ((?:\d{1,3}\.){3}\d{1,3}\/\d{1,2})$/.exec(command);
    if (ip) {
      if (!portIPs.has(ip[1])) portIPs.set(ip[1], new Set());
      portIPs.get(ip[1]).add(ip[2]);
    }
  }
  if (!portZones.size && !portIPs.size) return [];

  return withPANXmlOutput(exchange, prompt, signal, async () => {
    const changes = [];
    const retired = new Set();
    const ipChanges = [];
    if (portZones.size) {
      const zones = await readPANConfigSection(exchange, 'devices/entry/vsys/entry/zone', 'zone', prompt, signal);
      for (const member of zones?.querySelectorAll('entry > network > layer3 > member') ?? []) {
        const port = member.textContent.trim();
        const current = member.closest('zone > entry').getAttribute('name');
        if (!portZones.has(port) || current === portZones.get(port)) continue;
        if (!/^[\w.-]+$/.test(current ?? '')) {
          throw panError('PAN_PORTS', 'Een bestaande zone op een projectpoort heeft een onverwachte naam.');
        }
        changes.push(`delete zone ${current} network layer3 ${port}`);
      }
    }
    if (portIPs.size) {
      const ethernet = await readPANConfigSection(exchange, 'devices/entry/network/interface/ethernet', 'ethernet', prompt, signal);
      for (const entry of ethernet?.querySelectorAll('entry > layer3 > ip > entry') ?? []) {
        const port = entry.closest('ethernet > entry').getAttribute('name');
        const desired = portIPs.get(port);
        const ip = entry.getAttribute('name');
        if (!desired || desired.has(ip)) continue;
        if (!/^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(ip ?? '')) {
          throw panError('PAN_PORTS', 'Een bestaande IPv4-toewijzing op een projectpoort heeft een onverwachte indeling.');
        }
        retired.add(ip.split('/')[0]);
        ipChanges.push(`delete network interface ethernet ${port} layer3 ip ${ip}`);
      }
    }
    const references = retired.size ? await planPANAddressReferences(queue, retired, exchange, prompt, signal) : [];
    return [...references, ...changes, ...ipChanges];
  });
}

async function replaceCandidateFromRunning(exchange, prompt, signal, originalDiff, onSnapshot) {
  // PAN-OS 10.1.3 limits the whole filename, including the extension, to 32 characters.
  const date = new Date().toISOString().slice(2, 10).replaceAll('-', '');
  const snapshot = `before-upload-${date}-${crypto.randomUUID().slice(0, 7)}.xml`;
  const saved = await readPANAtPrompt(exchange, `save config to ${snapshot}`, prompt, signal,
    'het maken van de herstelkopie', 60000);
  if (saved?.length !== 1 || saved[0].replace(/\.$/, '') !== `Config saved to ${snapshot}`) {
    throw panError('PAN_SNAPSHOT', 'De firewall heeft de herstelkopie niet bevestigd.');
  }
  onSnapshot(snapshot);

  const currentDiff = await readCandidateDiff(exchange, prompt, signal);
  if (currentDiff.join('\n') !== originalDiff.join('\n')) {
    throw panError('PAN_CANDIDATE_CHANGED', 'De kandidaat is tijdens het maken van de herstelkopie gewijzigd.');
  }

  const loaded = await readPANAtPrompt(exchange, 'load config from running-config.xml', prompt, signal,
    'het laden van de actieve configuratie in de candidate', 60000);
  if (loaded?.length !== 1 || loaded[0].replace(/\.$/, '') !== 'Config loaded from running-config.xml' ||
      (await readCandidateDiff(exchange, prompt, signal)).length !== 0) {
    throw panError('PAN_CANDIDATE', 'De actieve configuratie kon niet als uitgangspunt worden bevestigd.');
  }
}

async function validatePANProfile(exchange, prompt, signal) {
  const operation = 'de PAN-OS-validatie';
  const started = await readPANAtPrompt(exchange, 'validate full', prompt, signal, operation, 60000);
  const id = started?.map(line => /^Validate job enqueued with jobid (\d{1,10})$/i.exec(line)?.[1]).find(Boolean);
  if (!id) {
    if (started?.some(line => /^(?:No configuration changes|There are no changes to validate)\.?$/i.test(line)) &&
        (await readCandidateDiff(exchange, prompt, signal)).length === 0) return false;
    throw panError('PAN_VALIDATION', 'De firewall heeft de start van de validatie niet bevestigd.');
  }

  const deadline = performance.now() + 180000;
  do {
    const output = await readPANAtPrompt(exchange, `run show jobs id ${id}`, prompt, signal, operation);
    const result = output?.map(line => /\b(\d+)\s+Validate\s+(PEND|ACT|FIN)\s+(PEND|OK|FAIL)\b/.exec(line))
      .find(row => row?.[1] === id);
    if (!result) throw panError('PAN_VALIDATION', `Het resultaat van validatiejob ${id} is niet te lezen.`);
    if (result[2] === 'FIN') {
      if (result[3] === 'OK') return true;
      throw panError('PAN_VALIDATION', `De firewall keurde de kandidaat af in validatiejob ${id}. Bekijk de fout in de console.`);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
    checkAbort(signal);
  } while (performance.now() < deadline);
  throw panError('PAN_VALIDATION', `Validatiejob ${id} is nog bezig. Bekijk het resultaat in de console.`);
}

export async function stagePAN(commands, exchange, {
  expectedDevice, requiredTrain, requiredModel, signal, onProgress = () => {},
  fullProfile = false, onSnapshot = () => {}, onValidation = () => {},
} = {}) {
  if (!Array.isArray(commands) || !commands.length) throw panError('PAN_INPUT', 'Voeg minstens één PAN-OS-set-opdracht toe.');
  const queue = Array.from(commands, (command, index) => checkedCommand(command, index + 1));
  checkInputSize(queue.join('\n'));
  const expected = {...expectedDevice};
  if (!validIdentity(expected)) throw panError('PAN_IDENTITY', 'Controleer eerst de aangesloten Palo Alto-firewall.');

  const {device, prompt} = await inspectPAN(exchange, signal);
  if (Object.keys(identityFields).some(field => device[field] !== expected[field])) {
    throw panError('PAN_IDENTITY', 'De aangesloten firewall komt niet meer overeen met de gecontroleerde firewall.');
  }

  if (requiredTrain !== undefined && (!requiredTrain || panosTrain(device.version) !== requiredTrain)) {
    throw panError('PAN_VERSION', `Dit profiel vereist PAN-OS ${requiredTrain}. De fysieke firewall draait PAN-OS ${device.version}.`);
  }
  if (requiredModel !== undefined && device.model.toUpperCase() !== requiredModel) {
    throw panError('PAN_MODEL', `Het Configcache-profiel vereist een ${requiredModel}. De aangesloten firewall is een ${device.model}.`);
  }

  const candidateDiff = await readCandidateDiff(exchange, prompt, signal);
  if (candidateDiff.length && !fullProfile) {
    throw panError('PAN_CANDIDATE', 'Er staan al wijzigingen in de candidate. Bekijk ze in de console.');
  }
  const portChanges = fullProfile ? await planPANPortChanges(queue, exchange, prompt, signal) : [];

  const configurationPrompt = `${prompt.text.slice(0, -1)}#`;
  const configure = await readCommand(exchange, 'configure', signal, 'het openen van de configuratiemodus');
  const entered = commandBody(configure, 'configure', prompt)?.join('\n');
  if (configure.prompt?.text !== configurationPrompt ||
      (entered !== 'Entering configuration mode\n[edit]' && entered !== '[edit]')) {
    throw panError('PAN_CONFIGURE', 'De hoofdmodus voor PAN-OS-configuratie kon niet worden bevestigd.');
  }

  if (candidateDiff.length) {
    await replaceCandidateFromRunning(exchange, configure.prompt, signal, candidateDiff, onSnapshot);
  } else if (portChanges.length && (await readCandidateDiff(exchange, configure.prompt, signal)).length) {
    throw panError('PAN_CANDIDATE_CHANGED', 'De kandidaat is tijdens de poortcontrole gewijzigd.');
  }

  for (const command of portChanges) {
    const reply = await readPANAtPrompt(exchange, command, configure.prompt, signal, 'het voorbereiden van de projectpoorten');
    if (reply?.length !== 0) {
      throw panError('PAN_PORTS', 'Een bestaande poortinstelling kon niet worden vervangen. Bekijk de fout in de console.');
    }
  }

  for (const [index, command] of queue.entries()) {
    const response = await readCommand(exchange, command, signal, `opdracht ${index + 1} van ${queue.length}`);
    if (response.prompt?.text !== configurationPrompt || commandBody(response, command, configure.prompt)?.join('\n') !== '[edit]') {
      throw panError('PAN_COMMAND', `PAN-OS-opdracht ${index + 1} van ${queue.length} werd niet bevestigd. Controleer de kandidaat in de console.`);
    }
    onProgress(index + 1, queue.length);
    checkAbort(signal);
  }
  if (fullProfile) {
    onValidation();
    return {count:queue.length, validated:await validatePANProfile(exchange, configure.prompt, signal)};
  }
  return {count:queue.length};
}
