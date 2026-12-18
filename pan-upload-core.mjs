import {mgtAddressFor} from './pan-xml-mgt.mjs?v=20261204-panos-mgt-address';
import {managedSourceIssue} from './pan-management.mjs?v=20261216-ny-loopback-1';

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
export const PAN_CLEAN_SNAPSHOT = 'Clean-Install-Configuration';
const PAN_JOB_WAIT_MS = 15 * 60 * 1000;

function panError(code, message) {
  return Object.assign(new Error(message), {code});
}

function requireNoTemplateConflict(lines) {
  const conflict = lines?.find(line => /may need to override template object/i.test(line));
  if (!conflict) return;
  const object = /may need to override template object ([\w./:-]+) first\b/i.exec(conflict)?.[1];
  const detail = object ? `: Server error: set failed, may need to override template object ${object} first.` : '.';
  throw panError('PAN_TEMPLATE', `De firewall weigert een lokale wijziging aan een templateobject${detail} Controleer show panorama-status en show config pushed-template. Laat je beheerder de template beoordelen. Schakel template of shared policy alleen uit nadat je hebt bevestigd dat het toestel lokaal beheerd wordt. Er is geen commit gestart.`);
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
  // PAN-OS 10.2 on the PA-220 pads erase-line with three NULs on command redraws.
  // Keep other control bytes and still require the exact prompt and command in commandBody.
  return output.replace(/^\u001b\[K\u0000{3}(?=[\w.@-]+@[\w.-]+[>#][ \t]+\S)/gm, '')
    .replace(/\u001b\[[0-9;]*[Km]/g, '').split(/\r\n?|\n/)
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
    /^(?:[\w.-]+\s+login|login|username|(?:enter\s+)?(?:old\s+|new\s+|confirm\s+|retype\s+)?password)\s*:$/i.test(tail);
}

function checkAbort(signal) {
  if (signal?.aborted) throw panError('PAN_ABORTED', 'PAN-OS-overdracht afgebroken.');
}

async function readCommand(exchange, command, signal, step, timeoutMs, sensitive = false) {
  checkAbort(signal);
  let output;
  try {
    output = await exchange(command, {acceptAdditionalPrompt:acceptPrompt, signal, timeoutMs, sensitive});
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

export async function preparePANConsole(exchange, promptText, {signal, timeoutMs} = {}) {
  const prompt = panPrompt(promptText);
  if (prompt?.mode !== 'operational') {
    throw panError('PAN_PROMPT', 'Open de operationele PAN-OS-prompt (>) en probeer opnieuw.');
  }
  for (const command of ['set cli op-command-xml-output off', 'set cli pager off',
    'set cli terminal height 500', 'set cli terminal width 500']) {
    const response = await readCommand(exchange, command, signal, 'de terminalvoorbereiding', timeoutMs);
    // A terminal preference can return directly to the prompt without a command echo.
    if (response.prompt?.text !== prompt.text) {
      throw panError('PAN_TERMINAL', `De oorspronkelijke operationele prompt ontbreekt na “${command}”. Controleer de console.`);
    }
  }
}

const identityFields = {model:'model', version:'sw-version', hostname:'hostname', serial:'serial'};

export const PAN_ZTP_GUIDANCE = 'Zero Touch Provisioning (ZTP) is actief of nog niet afgerond. Gebruik standaardmodus voor handmatige configuratie. De opdracht set system ztp disable kan configuratie en logs wissen en het toestel herstarten. Voer die alleen bewust uit.';

export function panZtpBlocksConfiguration(device) {
  return typeof device?.ztp === 'string' && !/^disabled$/i.test(device.ztp);
}

export function canDisablePANZtp(device) {
  return validIdentity(device) && device.model.toUpperCase() === 'PA-440' &&
    /^(?:In Progress|Enabled)$/i.test(device.ztp ?? '');
}

const disableZtpCommand = 'set system ztp disable';
const disableZtpQuestion = /Are you sure you want to continue\?\s*\(y or n\)\s*:?$/i;

// The reset may disconnect the serial port immediately. A successful write of
// y is only a request to restart; standard mode must be checked after login.
export async function disablePANZtp(exchange, sendInput, {expectedDevice, signal, onRestart = () => {}} = {}) {
  checkAbort(signal);
  const {device, prompt} = await inspectPAN(exchange, signal);
  if (!canDisablePANZtp(expectedDevice) || !canDisablePANZtp(device) ||
      Object.keys(identityFields).some(field => device[field] !== expectedDevice[field])) {
    throw panError('PAN_ZTP', 'De PA-440 of ZTP-stand is intussen gewijzigd. Controleer het toestel opnieuw.');
  }
  const output = await exchange(disableZtpCommand, {
    signal, acceptAdditionalPrompt: reply => acceptPrompt(reply) || disableZtpQuestion.test(responseLines(reply).join(' ')),
  });
  checkAbort(signal);
  const lines = responseLines(output);
  const body = commandBody({lines}, disableZtpCommand, prompt)?.join(' ');
  if (!body || !disableZtpQuestion.test(body) || !/disable Zero Touch Provisioning\s*\(ZTP\)/i.test(body) ||
      !/remove all logs and configuration/i.test(body) || !/restart in standard mode/i.test(body)) {
    throw panError('PAN_ZTP', 'De verwachte ZTP-bevestiging ontbreekt. Controleer de fysieke console.');
  }
  onRestart(device);
  checkAbort(signal);
  await sendInput('y\r');
}

function requirePANStandardMode(device) {
  if (panZtpBlocksConfiguration(device)) throw panError('PAN_ZTP', PAN_ZTP_GUIDANCE);
}

function identityError() {
  return panError('PAN_IDENTITY', 'De identiteit van de aangesloten Palo Alto-firewall kon niet worden bevestigd.');
}

function validIdentity(device) {
  return typeof device?.model === 'string' && /^(?:PA-VM|PA-\d[A-Z0-9-]*)$/i.test(device.model) &&
    typeof device.version === 'string' && /^\d+\.\d+\.\d+(?:-[a-z0-9]+)*$/i.test(device.version) &&
    typeof device.hostname === 'string' && /^[\w.-]+$/.test(device.hostname) &&
    typeof device.serial === 'string' && /^[a-z0-9-]{3,64}$/i.test(device.serial) && /[1-9]/.test(device.serial);
}

function parsePANResultXml(output) {
  const start = output.indexOf('<response');
  const end = output.lastIndexOf('</response>');
  if (start < 0 || end < start || typeof DOMParser !== 'function') return null;
  const document = new DOMParser().parseFromString(output.slice(start, end + '</response>'.length), 'application/xml');
  return document.querySelector('parsererror') ? null : document.querySelector('response[status="success"] > result');
}

async function readPANXmlIdentity(exchange, prompt, signal, timeoutMs) {
  return withPANXmlOutput(exchange, prompt, signal, async () => {
    const reply = await readCommand(exchange, 'show system info', signal, 'de toestelcontrole via XML', timeoutMs);
    const result = parsePANResultXml(reply.output);
    const system = result?.firstElementChild;
    if (reply.prompt?.text !== prompt.text || result?.children.length !== 1 || system?.localName !== 'system') throw identityError();
    const fields = [...system.children];
    const device = Object.fromEntries(Object.entries(identityFields).map(([key, field]) => {
      const matches = fields.filter(node => node.localName === field);
      return [key, matches.length === 1 && !matches[0].children.length ? matches[0].textContent.trim() : undefined];
    }));
    const ztp = fields.filter(node => node.localName === 'zero-touch-provisioning');
    if (ztp.length) device.ztp = ztp.length === 1 && !ztp[0].children.length ? ztp[0].textContent.trim() : '';
    return device;
  }, {timeoutMs});
}

async function inspectPAN(exchange, signal, identityPrompt, {afterCommit = false} = {}) {
  if (identityPrompt !== undefined) {
    const prompt = panPrompt(identityPrompt);
    if (prompt?.mode !== 'operational') {
      throw panError('PAN_PROMPT', 'Open de operationele PAN-OS-prompt (>) en controleer de firewall opnieuw.');
    }
    // The PA-220 can re-enable paging and answer more slowly after a commit.
    const timeoutMs = afterCommit ? 60000 : undefined;
    if (afterCommit) {
      const pager = await readCommand(exchange, 'set cli pager off', signal, 'de paginering vóór de nacontrole', timeoutMs);
      if (pager.prompt?.text !== prompt.text || pager.lines.some(line => /^(?:Invalid syntax|Unknown command|Server error|Error:)/i.test(line))) {
        throw identityError();
      }
    }
    const device = await readPANXmlIdentity(exchange, prompt, signal, timeoutMs);
    if (!validIdentity(device) || device.hostname.toLowerCase() !== prompt.hostname.toLowerCase()) throw identityError();
    if (device.model.toUpperCase() !== 'PA-220') {
      throw panError('PAN_MODEL', `De PA220 uploader vereist een PA-220. De console meldt ${device.model}.`);
    }
    return {device, prompt};
  }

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
  if (fields.has('zero-touch-provisioning')) device.ztp = fields.get('zero-touch-provisioning');
  if (!validIdentity(device) || device.hostname.toLowerCase() !== response.prompt.hostname.toLowerCase()) throw identityError();
  return {device, prompt:response.prompt};
}

export async function identifyPAN(exchange, {signal, identityPrompt, afterCommit = false} = {}) {
  return (await inspectPAN(exchange, signal, identityPrompt, {afterCommit})).device;
}

// USB recovery and MGT inspection both require the same physical prompt after exit.
export async function inspectPANConsole(exchange, promptText, {model, signal, timeoutMs} = {}) {
  const initial = panPrompt(promptText);
  if (!initial) throw panError('PAN_PROMPT', 'Druk op Enter en meld je aan op de fysieke firewall.');
  const operational = initial.text.slice(0, -1) + '>';
  if (initial.mode === 'configuration') {
    const response = await readCommand(exchange, 'exit', signal, 'het terugkeren naar de operationele prompt');
    if (response.prompt?.text !== operational) throw identityError();
  }
  await preparePANConsole(exchange, operational, {signal, timeoutMs});
  const {device, prompt} = await inspectPAN(exchange, signal, model === 'PA-220' ? operational : undefined);
  if (prompt.text !== operational) throw identityError();
  if (device.model.toUpperCase() !== model) {
    throw panError('PAN_MODEL', `De uploader verwacht een ${model}. De console meldt een ${device.model}. Controleer het gekozen model.`);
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

async function withPANXmlOutput(exchange, prompt, signal, read, {timeoutMs} = {}) {
  const command = `${prompt.mode === 'configuration' ? 'run ' : ''}set cli op-command-xml-output`;
  const enabled = await readCommand(exchange, `${command} on`, signal, 'het instellen van XML-uitvoer', timeoutMs);
  if (enabled.prompt?.text !== prompt.text) throw identityError();
  let readError;
  try {
    return await read();
  } catch (error) {
    readError = error;
    throw error;
  } finally {
    // A serial timeout closes the session; a pager prompt is not a command prompt.
    // Preserve the actual read error instead of masking it with a second failure.
    if (!signal?.aborted && !['PAN_EXCHANGE', 'PAN_PAGER'].includes(readError?.code)) {
      try {
        const restored = await readCommand(exchange, `${command} off`, signal, 'het herstellen van de console-uitvoer', timeoutMs);
        if (restored.prompt?.text !== prompt.text) throw identityError();
      } catch (error) {
        if (!readError) throw error;
      }
    }
  }
}

export async function inspectPANManagement(exchange, promptText, {signal} = {}) {
  const {device, prompt} = await inspectPANConsole(exchange, promptText, {model:'PA-440', signal});
  const {body:interfaceLines} = await readPANOperational(exchange, 'show interface management', prompt, signal,
    'de uitlezing van de beheerpoort');
  const system = await withPANXmlOutput(exchange, prompt, signal, () =>
    readPANOperational(exchange, 'show config running xpath devices/entry/deviceconfig/system', prompt, signal,
      'de uitlezing van de actieve MGT-instellingen'));
  const systemXml = system.body.join('\n');
  return {device, interfaceLines, systemXml};
}

export async function readPA440RunningXML(exchange, promptText, {signal} = {}) {
  const {device, prompt} = await inspectPANConsole(exchange, promptText, {model:'PA-440', signal});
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

// Protect both the command echo and its reply. A config diff can contain keys
// even when the command itself contains no sensitive argument.
export function isPrivatePANCommand(command) {
  return /^\s*(?:run\s+)?show\s+(?:config|deviceconfig|mgt-config)(?:\s|$)/i.test(command) ||
    /\b(?:users?|snmp-setting|authpwd|privpwd|pre-shared-key|private-key|password|passphrase|phash|secret|community|login-banner)\b/i.test(command);
}

async function readPANAtPrompt(exchange, command, prompt, signal, step, {timeoutMs, scripting = false} = {}) {
  const response = await readCommand(exchange, command, signal, step, timeoutMs);
  if (response.prompt?.text !== prompt.text) return null;
  const body = commandBody(response, command, prompt) ?? (scripting ? response.lines : null);
  if (prompt.mode === 'configuration' && body?.at(-1) === '[edit]') body.pop();
  return body;
}

async function readCandidateDiff(exchange, prompt, signal, scripting = false) {
  const command = prompt.mode === 'configuration' ? 'run show config diff' : 'show config diff';
  const diff = await readPANAtPrompt(exchange, command, prompt, signal, 'de kandidaatcontrole', {timeoutMs:60000, scripting});
  if (diff?.length === 0 || diff?.join('\n') === 'No configuration changes.') return [];
  if (diff?.some(line => /^[+-]\s+\S/.test(line))) return diff;
  throw panError('PAN_CANDIDATE', 'De PAN-OS-kandidaatconfiguratie kon niet worden gecontroleerd.');
}

const pendingAccountGuidance = 'Controleer show config diff en show config list changes. Valideer en commit de bedoelde accountwijziging afzonderlijk, of verwerp ze bewust. Controleer daarna de kandidaat opnieuw.';

function pendingCandidateError(diff, message) {
  if (diff.some(line => /^[+-]\s+(?:phash|password)\b/i.test(line))) {
    return panError('PAN_CANDIDATE', `Er staat een wachtwoordwijziging in de kandidaat. ${pendingAccountGuidance}`);
  }
  return panError('PAN_CANDIDATE', message);
}

async function readPANVirtualSystem(exchange, prompt, signal) {
  const response = await readCommand(exchange, 'show config running xpath devices/entry/vsys/entry', signal,
    'het uitlezen van de bestaande projectconfiguratie', 120000);
  const xmlStart = response.output.indexOf('<response');
  const xmlEnd = response.output.lastIndexOf('</response>') + '</response>'.length;
  if (response.prompt?.text !== prompt.text || xmlStart < 0 || xmlEnd <= xmlStart) {
    throw panError('PAN_CANDIDATE', 'De firewall gaf geen volledige XML voor het bestaande virtuele systeem.');
  }
  const document = new DOMParser().parseFromString(response.output.slice(xmlStart, xmlEnd), 'application/xml');
  const result = document.querySelector('response[status="success"] > result');
  const entry = result?.firstElementChild;
  if (!document.querySelector('parsererror') && result?.children.length === 1 &&
      entry?.localName === 'entry' && entry.getAttribute('name') === 'vsys1') return entry;
  throw panError('PAN_CANDIDATE', 'Voor deze USB-vervanging is één virtueel systeem met de naam vsys1 vereist.');
}

function panObjectName(entry) {
  const name = entry?.getAttribute('name');
  if (!name || !/^[\w. -]+$/.test(name)) {
    throw panError('PAN_CANDIDATE', 'Een bestaand projectobject heeft een onverwachte naam.');
  }
  return name.includes(' ') ? `"${name}"` : name;
}

function removePANObjects(vsys, root, scope = '') {
  const entries = [...vsys.querySelectorAll(`:scope > ${root} > entry`)];
  const removals = [];
  while (entries.length) {
    const members = new Set(entries.flatMap(entry =>
      [...entry.querySelectorAll(':scope > static > member, :scope > members > member')].map(member => member.textContent.trim())));
    const index = entries.findIndex(entry => !members.has(entry.getAttribute('name')));
    if (index < 0) throw panError('PAN_CANDIDATE', 'De bestaande objectgroepen verwijzen naar elkaar.');
    removals.push(`delete ${scope}${root} ${panObjectName(entries.splice(index, 1)[0])}`);
  }
  return removals;
}

async function planPANReplacement(queue, exchange, prompt, signal) {
  if (!queue.some(command => command.startsWith('set zone '))) return [];
  const vsys = await withPANXmlOutput(exchange, prompt, signal, () => readPANVirtualSystem(exchange, prompt, signal));
  const commands = [];
  if (prompt.hostname === 'PA-440' && !queue.some(command => /^set deviceconfig system login-banner\b/.test(command))) {
    const system = await readPANCleanXML(exchange, prompt, signal, 'show config running xpath devices/entry/deviceconfig/system', 'system');
    if (cleanBannerHeadings.includes(system.querySelector(':scope > login-banner')?.textContent.split(/\r?\n/)[1])) {
      commands.push('delete deviceconfig system login-banner');
    }
  }
  // A partial export must never erase a complete set of active project rules.
  for (const kind of ['security', 'nat', 'pbf']) {
    if (vsys.querySelector(`:scope > rulebase > ${kind} > rules > entry`) &&
        !queue.some(line => line.startsWith(`set rulebase ${kind} rules `))) {
      throw panError('PAN_CANDIDATE', `De firewall heeft ${kind}-regels die volledig ontbreken in de upload. Controleer de Configcache-bron.`);
    }
  }
  if (vsys.querySelector(':scope > rulebase')) commands.push('delete rulebase');
  commands.push('delete deviceconfig system route', ...removePANObjects(vsys, 'zone'));
  if (vsys.querySelector(':scope > import > network > interface')) commands.push('delete import network interface');
  commands.push('delete network');
  for (const root of ['address-group', 'address', 'service-group', 'service', 'tag']) {
    commands.push(...removePANObjects(vsys, root));
  }
  return commands;
}

async function replaceCandidateFromRunning(exchange, prompt, signal, cleanup) {
  const loaded = await readPANAtPrompt(exchange, 'load config from running-config.xml', prompt, signal,
    'het laden van de actieve configuratie in de kandidaat', {timeoutMs:60000, scripting:true});
  if (loaded?.length !== 1 || loaded[0].replace(/\.$/, '') !== 'Config loaded from running-config.xml' ||
      (await readCandidateDiff(exchange, prompt, signal, true)).length !== 0) {
    throw panError('PAN_CANDIDATE', 'De actieve configuratie kon niet als uitgangspunt worden bevestigd.');
  }
  await clearPANProjectObjects(exchange, prompt, signal, cleanup);
}

async function clearPANProjectObjects(exchange, prompt, signal, cleanup) {
  for (const command of cleanup) {
    const reply = await readPANAtPrompt(exchange, command, prompt, signal,
      'het verwijderen van de bestaande projectconfiguratie', {scripting:true});
    requireNoTemplateConflict(reply);
    const alreadyAbsent = reply?.length === 1 && /^Object doesn't exist\.?$/i.test(reply[0]);
    if (reply?.length !== 0 && !alreadyAbsent) {
      throw panError('PAN_CANDIDATE', `De firewall weigerde “${command}”. Bekijk de console.`);
    }
  }
}

async function checkZtpTemplateRecovery(exchange, prompt, signal, device, diff, confirmTemplateRecovery) {
  if (device.model.toUpperCase() !== 'PA-440' || !/^disabled$/i.test(device.ztp ?? '')) {
    throw panError('PAN_TEMPLATE_RECOVERY', 'ZTP-templateherstel vereist een PA-440 met bevestigde ZTP-stand Disabled.');
  }
  if (diff.some(line => /^[+-]\s+(?:phash|password)\b/i.test(line))) {
    throw pendingCandidateError(diff, 'De kandidaat bevat een accountwijziging.');
  }
  const {body} = await readPANOperational(exchange, 'show panorama-status', prompt, signal, 'de controle van Panorama-beheer');
  // Some standalone PA-440 consoles return only an equals-sign separator.
  // A separator is not proof by itself: the running Panorama-server fields are checked below.
  const absent = body.every(line => line === prompt.text || line === `>${prompt.text}` ||
    /^(?:=+|No Panorama(?: server)? configured\.?|Panorama(?: server)? is not configured\.?|Panorama Server [12]\s*:\s*|Connected\s*:\s*no|HA state\s*:\s*(?:disconnected|unknown))$/i.test(line));
  if (!absent) throw panError('PAN_TEMPLATE_RECOVERY', 'Panorama-beheer is ingesteld of de status is onbekend. Templateherstel is geblokkeerd.');
  const system = await readManagementSystem(exchange, prompt, signal);
  const panorama = oneChild(system, 'panorama');
  const local = oneChild(panorama, 'local-panorama');
  const servers = [system, panorama, local].flatMap(parent => ['panorama-server', 'panorama-server-2'].map(name => fieldValue(parent, name)));
  if (servers.some(value => value && !/^(?:0\.0\.0\.0|none)$/i.test(value)) ||
      [system, panorama].some(parent => /cloud/i.test(fieldValue(parent, 'managed-by') ?? ''))) {
    throw panError('PAN_TEMPLATE_RECOVERY', 'De actieve configuratie bevat centraal beheer. Templateherstel is geblokkeerd.');
  }
  if (await confirmTemplateRecovery({device, dirty:diff.length > 0}) !== true) {
    throw panError('PAN_TEMPLATE_CANCELLED', 'ZTP-templateherstel geannuleerd. De kandidaat is behouden.');
  }
  checkAbort(signal);
  return system;
}

async function removeZtpTemplate(exchange, prompt, signal) {
  for (const [command, expected] of [
    ['set system setting template enable', /^Template (?:already )?enabled\.?$/i],
    ['set system setting template disable', /^Template (?:already )?disabled\.?$/i],
    ['set system setting shared-policy enable', /^Shared policy (?:already )?enabled\.?$/i],
    ['set system setting shared-policy disable', /^Shared policy (?:already )?disabled\.?$/i],
  ]) {
    const body = await readPANAtPrompt(exchange, command, prompt, signal, 'het herstellen van achtergebleven ZTP-templates', {timeoutMs:60000, scripting:true});
    if (body?.length !== 1 || !expected.test(body[0])) {
      throw panError('PAN_TEMPLATE_RECOVERY', 'De firewall bevestigde een templateherstelstap niet. Controleer de console voordat je opnieuw uploadt.');
    }
  }
}

async function resetCandidateAndRemoveZtpTemplate(exchange, operational, configuration, signal) {
  await replaceCandidateFromRunning(exchange, configuration, signal, []);
  const exited = await readCommand(exchange, 'exit', signal, 'het openen van de operationele prompt voor templateherstel');
  if (exited.prompt?.text !== operational.text) throw identityError();
  await removeZtpTemplate(exchange, operational, signal);
  return enterPANConfiguration(exchange, operational, signal, true);
}

async function withPANScripting(exchange, prompt, signal, run, {followCommit = false} = {}) {
  let currentPrompt = prompt.text;
  const trackedExchange = async (command, options) => {
    currentPrompt = null;
    const output = await exchange(command, options);
    currentPrompt = panPrompt(output)?.text;
    return output;
  };
  const setMode = async (mode, expectedPrompt = prompt.text) => {
    const reply = await readCommand(trackedExchange, `set cli scripting-mode ${mode}`, signal, 'het instellen van de scriptingmodus');
    if (reply.prompt?.text !== expectedPrompt || reply.lines.some(line => /^(?:Invalid syntax|Server error|Error:)/i.test(line))) {
      throw panError('PAN_TERMINAL', 'De firewall bevestigde de scriptingmodus niet.');
    }
  };
  await setMode('on');
  let complete = false;
  let result;
  let operationalPrompt = null;
  try {
    result = await run(trackedExchange);
    complete = true;
  } finally {
    const observed = panPrompt(currentPrompt);
    const knownPrompt = followCommit && result?.jobId && observed?.user === prompt.user
      ? `${observed.text.slice(0, -1)}>` : prompt.text;
    try {
      if (!signal?.aborted && currentPrompt === knownPrompt.slice(0, -1) + '#') {
        await readCommand(trackedExchange, 'exit', signal, 'het terugkeren naar de operationele prompt');
      }
      if (!signal?.aborted && currentPrompt === knownPrompt) {
        operationalPrompt = knownPrompt;
        await setMode('off', knownPrompt);
      }
    } catch (error) {
      if (complete && !result?.jobId) throw error;
    }
  }
  return followCommit ? {...result, operationalPrompt} : result;
}

async function validatePANProfile(exchange, prompt, signal, {queryTimeoutMs, onJob = () => {}} = {}) {
  const operation = 'de PAN-OS-validatie';
  const started = await readPANAtPrompt(exchange, 'validate full', prompt, signal, operation, {timeoutMs:60000, scripting:true});
  const id = started?.map(line => /^Validate job enqueued with jobid (\d{1,10})$/i.exec(line)?.[1]).find(Boolean);
  if (!id) {
    if (started?.some(line => /^(?:No configuration changes|There are no changes to validate)\.?$/i.test(line)) &&
        (await readCandidateDiff(exchange, prompt, signal, true)).length === 0) return false;
    throw panError('PAN_VALIDATION', 'De firewall heeft de start van de validatie niet bevestigd.');
  }

  const startedAt = performance.now();
  const deadline = startedAt + PAN_JOB_WAIT_MS;
  do {
    const output = await readPANAtPrompt(exchange, `run show jobs id ${id}`, prompt, signal, operation,
      {timeoutMs:queryTimeoutMs, scripting:true});
    const result = output?.map(line => /\b(\d+)\s+Validate\s+(PEND|ACT|FIN)\s+(PEND|OK|FAIL)\b/.exec(line))
      .find(row => row?.[1] === id);
    if (!result) throw panError('PAN_VALIDATION', `Het resultaat van validatiejob ${id} is niet te lezen.`);
    onJob({id, status:result[2], result:result[3], elapsedSeconds:Math.floor((performance.now() - startedAt) / 1000)});
    if (result[2] === 'FIN') {
      if (result[3] === 'OK') return true;
      throw panError('PAN_VALIDATION', `De firewall keurde de kandidaat af in validatiejob ${id}. Bekijk de fout in de console.`);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
    checkAbort(signal);
  } while (performance.now() < deadline);
  throw panError('PAN_VALIDATION', `Validatiejob ${id} is na 15 minuten nog bezig. Controleer het resultaat met show jobs id ${id} op de operationele prompt.`);
}

async function enterPANConfiguration(exchange, prompt, signal, scripting = false) {
  const command = 'configure';
  const reply = await readCommand(exchange, command, signal, 'het openen van de configuratiemodus');
  const entered = (commandBody(reply, command, prompt) ?? (scripting ? reply.lines : null))?.join('\n');
  if (reply.prompt?.text !== `${prompt.text.slice(0, -1)}#` ||
      (entered !== 'Entering configuration mode\n[edit]' && entered !== '[edit]')) {
    throw panError('PAN_CONFIGURE', 'De hoofdmodus voor PAN-OS-configuratie kon niet worden bevestigd.');
  }
  return reply.prompt;
}

async function loadPANCleanSnapshot(exchange, prompt, signal, device) {
  const load = name => readPANAtPrompt(exchange, `load config from ${name}`, prompt, signal,
    'het laden van de schone snapshot', {timeoutMs:60000});
  const missingSnapshot = () => {
    const action = device.model.toUpperCase() === 'PA-440' && panosTrain(device.version) === '10.1'
      ? 'Gebruik Maak blanco XML en wacht op bevestigde opslag en commit.'
      : 'Plaats eerst een betrouwbare, bij dit model en deze PAN-OS-versie passende schone snapshot.';
    return panError('PAN_SNAPSHOT', `De schone snapshot ${PAN_CLEAN_SNAPSHOT}.xml ontbreekt. ${action}`);
  };
  const listingCommand = 'load config from ?';
  const listingReply = await readCommand(exchange, listingCommand, signal, 'de controle van beschikbare snapshots', 60000);
  if (listingReply.prompt?.text !== prompt.text) {
    throw panError('PAN_SNAPSHOT', 'De firewall gaf de configuratieprompt niet terug na de bestandscontrole.');
  }
  const listing = commandBody(listingReply, listingCommand, prompt) ?? listingReply.lines;
  const recognized = listing.some(line => /^<value>\s+Filename\.?$/i.test(line));
  const xmlName = `${PAN_CLEAN_SNAPSHOT}.xml`;
  let name = PAN_CLEAN_SNAPSHOT;
  if (recognized) {
    name = [xmlName, PAN_CLEAN_SNAPSHOT].find(file => listing.some(line => line === file || line.startsWith(file + ' ') || line.startsWith(file + '\t')));
    if (!name) throw missingSnapshot();
  }
  const missing = reply => reply?.some(line => /\b(?:file(?: .+)? (?:not found|does not exist)|no such file)\b/i.test(line));
  let reply = await load(name);
  requireNoTemplateConflict(reply);
  if (missing(reply) && !recognized) {
    name = xmlName;
    reply = await load(name);
    requireNoTemplateConflict(reply);
  }
  if (missing(reply)) throw missingSnapshot();
  const loaded = reply?.length === 1 && /^Config loaded from (\S+?)\.?$/i.exec(reply[0])?.[1];
  if (loaded !== name && !(name === PAN_CLEAN_SNAPSHOT && loaded === `${name}.xml`)) {
    throw panError('PAN_SNAPSHOT', `De firewall bevestigde het laden van ${PAN_CLEAN_SNAPSHOT} niet. Bekijk de console.`);
  }
}

async function commitPANCandidate(exchange, prompt, signal, {scripting = false, commandTimeoutMs = PAN_JOB_WAIT_MS, onJob = () => {}, allowNoChanges = false, force = false} = {}) {
  const initialPrompt = prompt.text;
  // The committed configuration can change the hostname on this same serial session.
  const read = async (command, timeoutMs) => {
    const reply = await readCommand(exchange, command, signal, 'de PAN-OS-commit', timeoutMs);
    if (reply.prompt?.mode !== 'configuration' || reply.prompt.user !== prompt.user) return null;
    const body = commandBody(reply, command, prompt) ?? commandBody(reply, command, reply.prompt) ??
      (scripting ? reply.lines : null);
    prompt = reply.prompt;
    return body;
  };
  const started = await read(force ? 'commit force' : 'commit', commandTimeoutMs);
  const id = started?.map(line => /^Commit job (\d{1,10}) is in progress\b/i.exec(line)?.[1] ??
    /^Commit job enqueued with jobid (\d{1,10})\.?$/i.exec(line)?.[1]).find(Boolean);
  const resultLines = started?.filter(line => line !== '[edit]');
  if (!id && allowNoChanges && prompt.text === initialPrompt && resultLines?.length === 1 &&
      /^(?:There are no changes to commit|No changes to commit|No configuration changes)\.?$/i.test(resultLines[0])) {
    if ((await readCandidateDiff(exchange, prompt, signal, scripting)).length === 0) return null;
    throw panError('PAN_COMMIT', 'PAN-OS meldt geen commitwijzigingen, maar de kandidaat wijkt nog af. Controleer de firewall.');
  }
  if (!id) throw panError('PAN_COMMIT', 'De firewall gaf geen herkenbare commitjob terug. Controleer de commitstatus in de console.');

  const startedAt = performance.now();
  const deadline = startedAt + PAN_JOB_WAIT_MS;
  do {
    const output = await read(`run show jobs id ${id}`);
    const row = output?.map(line => /\b(\d+)\s+Commit\s+(PEND|ACT|FIN)\s+(PEND|OK|FAIL)\b/.exec(line))
      .find(result => result?.[1] === id);
    if (!row) throw panError('PAN_COMMIT', `Het resultaat van commitjob ${id} is niet te lezen.`);
    onJob({id, status:row[2], result:row[3], elapsedSeconds:Math.floor((performance.now() - startedAt) / 1000)});
    if (row[2] === 'FIN') {
      if (row[3] === 'OK') return id;
      throw panError('PAN_COMMIT', `Commitjob ${id} is mislukt. Bekijk de fout in de console.`);
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  } while (performance.now() < deadline);
  throw panError('PAN_COMMIT', `Commitjob ${id} is na 15 minuten nog bezig. Controleer het resultaat met show jobs id ${id} op de operationele prompt.`);
}

function requirePANCommitPermission(canCommit) {
  if (!canCommit()) throw panError('PAN_COMMIT_BLOCKED', 'Bevestig de activering om deze commit vrij te geven.');
}

export async function clearPANConfig(exchange, {identityPrompt, expectedDevice, canCommit = () => false, signal, onStage = () => {}} = {}) {
  requirePANCommitPermission(canCommit);
  const expected = {...expectedDevice};
  if (!validIdentity(expected)) throw identityError();
  const {device, prompt} = await inspectPAN(exchange, signal, identityPrompt);
  if (Object.keys(identityFields).some(field => device[field] !== expected[field])) throw identityError();
  requirePANStandardMode(device);

  let currentPrompt = prompt;
  let operationalPrompt = null;
  let jobId = null;
  const send = async (command, options) => {
    currentPrompt = null;
    const output = await exchange(command, options);
    currentPrompt = panPrompt(output);
    return output;
  };
  try {
    const configuration = await enterPANConfiguration(send, prompt, signal);
    requirePANCommitPermission(canCommit);
    onStage('load');
    await loadPANCleanSnapshot(send, configuration, signal, device);
    for (const command of ['show deviceconfig system', 'show network interface ethernet']) {
      const body = await readPANAtPrompt(send, command, configuration, signal, 'de controle van de geladen snapshot', {timeoutMs:60000});
      if (!body || body.some(line => /^(?:Invalid syntax|Unknown command|Server error|Error:)/i.test(line))) {
        throw panError('PAN_SNAPSHOT', `De firewall bevestigde “${command}” niet. Bekijk de console.`);
      }
    }
    // A standard PAN-OS commit validates syntax and semantics before activation.
    // Loading an existing recovery snapshot needs only that one job.
    requirePANCommitPermission(canCommit);
    checkAbort(signal);
    onStage('commit');
    jobId = await commitPANCandidate(send, configuration, signal, {allowNoChanges:true, onJob:job => onStage('commit', job)});
  } finally {
    if (!signal?.aborted && currentPrompt?.mode === 'configuration' && currentPrompt.user === prompt.user) {
      // Leaving configuration mode is best effort. It cannot change the job outcome.
      const expectedPrompt = `${currentPrompt.text.slice(0, -1)}>`;
      const exited = await readCommand(send, 'exit', signal, 'het terugkeren naar de operationele prompt').catch(() => null);
      if (exited?.prompt?.text === expectedPrompt) operationalPrompt = expectedPrompt;
    }
  }
  return {jobId, operationalPrompt};
}

const cleanObjectRoots = ['application-group', 'service-group', 'address-group', 'application', 'service',
  'address', 'schedule', 'tag', 'external-list'];
const cleanSystemValues = {hostname:'PA-440', 'ip-address':'192.168.1.1', netmask:'255.255.255.0'};
const cleanServices = {'disable-http':'yes', 'disable-https':'no', 'disable-telnet':'yes', 'disable-ssh':'yes'};
const cleanBannerHeading = `Deze Palo Alto staat nu op een ${PAN_CLEAN_SNAPSHOT}.xml`;
const cleanBannerHeadings = [cleanBannerHeading, 'Deze Palo Alto staat nu op een clean config template'];

export function makePANCleanBanner(labPassword) {
  if (typeof labPassword !== 'string' || !/^[A-Za-z0-9._!@%+=#-]{1,64}$/.test(labPassword)) {
    throw panError('PAN_BANNER', 'Vul het gewenste admin-labwachtwoord in (1–64 tekens, zonder spaties).');
  }
  const border = '#'.repeat(61);
  return [border, cleanBannerHeading, '', 'login: admin', `wachtwoord: ${labPassword}`, '',
    'Gelieve deze clean config terug te zetten als jullie klaar zijn:', '',
    `1. load config from ${PAN_CLEAN_SNAPSHOT}.xml`, '2. commit', '', border].join('\n');
}

async function setPANCleanScriptingMode(exchange, prompt, signal, mode) {
  const reply = await readCommand(exchange, `run set cli scripting-mode ${mode}`, signal, 'de scriptingmodus voor de schone configuratie', 60000);
  if (reply.prompt?.text !== prompt.text || reply.lines.some(line => /^(?:Invalid syntax|Server error|Error:)/i.test(line))) {
    throw panError('PAN_TERMINAL', 'De firewall bevestigde de scriptingmodus niet.');
  }
  // A PAN-OS mode change can reset terminal paging and size.
  for (const command of ['run set cli pager off', 'run set cli terminal height 500', 'run set cli terminal width 500']) {
    const prepared = await readCommand(exchange, command, signal, 'de console-instellingen voor de schone configuratie', 60000);
    if (prepared.prompt?.text !== prompt.text || prepared.lines.some(line => /^(?:Invalid syntax|Server error|Error:)/i.test(line))) {
      throw panError('PAN_TERMINAL', 'De firewall bevestigde de console-instellingen niet.');
    }
  }
}

async function writePANCleanBanner(exchange, prompt, signal, banner) {
  await setPANCleanScriptingMode(exchange, prompt, signal, 'off');
  // PAN-OS interactive CLI accepts a literal newline when CR is escaped with Ctrl-V.
  const command = `set deviceconfig system login-banner "${banner.replace(/\n/g, '\x16\r')}"`;
  const reply = await readCommand(exchange, command, signal, 'het instellen van de loginbanner', 60000, true);
  if (reply.prompt?.text !== prompt.text || reply.lines.some(line => /^(?:Invalid syntax|Server error|Error:)/i.test(line))) {
    throw panError('PAN_BANNER', 'De firewall bevestigde de loginbanner niet. Controleer de kandidaat.');
  }
  await setPANCleanScriptingMode(exchange, prompt, signal, 'on');
}

async function writePANCleanAdminPassword(exchange, prompt, signal, password) {
  const rejected = () => panError('PAN_PASSWORD', 'De firewall bevestigde het nieuwe admin-wachtwoord niet. De snapshot is niet opgeslagen.');
  const tail = reply => responseLines(reply.output).at(-1) || '';
  await setPANCleanScriptingMode(exchange, prompt, signal, 'off');
  const started = await readCommand(exchange, 'set mgt-config users admin password', signal, 'het instellen van het admin-wachtwoord', 60000, true);
  if (!/^Enter password\s*:$/i.test(tail(started))) throw rejected();
  const first = await readCommand(exchange, password, signal, 'de invoer van het admin-wachtwoord', 60000, true);
  if (!/^Confirm password\s*:$/i.test(tail(first))) throw rejected();
  const confirmed = await readCommand(exchange, password, signal, 'de bevestiging van het admin-wachtwoord', 60000, true);
  if (confirmed.prompt?.text !== prompt.text || confirmed.lines.some(line => line !== '[edit]' && line !== password)) {
    throw rejected();
  }
  await setPANCleanScriptingMode(exchange, prompt, signal, 'on');
}
const removableSystemRoots = ['default-gateway', 'timezone', 'update-schedule', 'update-server',
  'device-telemetry', 'snmp-setting', 'ntp-servers', 'dns-setting', 'domain', 'permitted-ip', 'ipv6-address', 'ipv6-default-gateway'];

async function readPANCleanXML(exchange, prompt, signal, command, rootTag) {
  return withPANXmlOutput(exchange, prompt, signal, async () => {
    const prefix = prompt.mode === 'configuration' ? 'run ' : '';
    const reply = await readCommand(exchange, prefix + command, signal, 'de controle van de configuratie voor Clean config', 150000, true);
    if (reply.prompt?.text !== prompt.text) {
      throw panError('PAN_CANDIDATE', 'De firewall gaf geen volledige configuratie terug.');
    }
    const wire = reply.output.replace(/\u001b\[[0-9;]*[Km]/g, '');
    const wrapped = wire.includes('<response');
    const start = wrapped ? wire.indexOf('<response') : rootTag === 'config' ? wire.search(/<config(?=[\s>])/) : -1;
    const closing = wrapped ? '</response>' : '</config>';
    const end = wire.lastIndexOf(closing);
    if (start < 0 || end < start) throw panError('PAN_CANDIDATE', 'De firewall gaf geen volledige configuratie terug.');
    const xml = wire.slice(start, end + closing.length);
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw panError('PAN_CANDIDATE', 'De firewall gaf geen leesbare configuratie terug.');
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    const root = wrapped ? document.querySelector(`response[status="success"] > result > ${rootTag}`) : document.documentElement;
    if (!root || document.querySelector('parsererror')) {
      throw panError('PAN_CANDIDATE', 'De firewall gaf geen leesbare configuratie terug.');
    }
    return root;
  }, {timeoutMs:60000});
}

function planPANCleanBuild(config, banner) {
  const shapeError = () => panError('PAN_CANDIDATE', 'De kandidaat bevat onderdelen buiten de ondersteunde structuur voor een schone PA-440.');
  const children = (parent, allowed) => {
    const elements = [...parent?.children ?? []];
    const names = elements.map(element => element.localName);
    if (names.some(name => !allowed.includes(name)) || new Set(names).size !== names.length) throw shapeError();
    return Object.fromEntries(elements.map(element => [element.localName, element]));
  };
  const soleEntry = (parent, name) => {
    const entries = [...parent?.children ?? []];
    if (entries.length !== 1 || entries[0].localName !== 'entry' || entries[0].getAttribute('name') !== name) throw shapeError();
    return entries[0];
  };

  if (panosTrain(config.getAttribute('version')) !== '10.1') throw shapeError();
  const root = children(config, ['mgt-config', 'shared', 'devices']);
  const device = children(soleEntry(root.devices, 'localhost.localdomain'), ['network', 'deviceconfig', 'vsys']);
  const deviceconfig = children(device.deviceconfig, ['system', 'setting']);
  const system = children(deviceconfig.system, [...Object.keys(cleanSystemValues), 'type', 'service', 'route', 'login-banner', 'ack-login-banner', ...removableSystemRoots]);
  const services = children(system.service, [...Object.keys(cleanServices), 'disable-icmp', 'disable-snmp']);
  const management = children(root['mgt-config'], ['users', 'password-complexity']);
  const admin = soleEntry(management.users, 'admin');
  const adminHash = admin.querySelector(':scope > phash')?.textContent.trim();
  if (!adminHash || admin.querySelector(':scope > permissions > role-based > superuser')?.textContent.trim() !== 'yes') {
    throw panError('PAN_CANDIDATE', 'Een lokaal admin-account met superuserrechten is vereist voor deze snapshot.');
  }
  const vsys = soleEntry(device.vsys, 'vsys1');
  const virtual = children(vsys, ['rulebase', 'zone', 'import', ...cleanObjectRoots]);
  const shared = children(root.shared, ['botnet', 'log-settings', ...cleanObjectRoots]);
  const imported = children(children(virtual.import, ['network']).network, ['interface']);
  for (const [area, roots] of [[virtual, ['zone', ...cleanObjectRoots]], [shared, cleanObjectRoots]]) {
    for (const field of roots) {
      if ([...area[field]?.children ?? []].some(entry => entry.localName !== 'entry')) throw shapeError();
    }
  }

  const commands = [];
  if (virtual.rulebase?.children.length) commands.push('delete rulebase');
  commands.push(...removePANObjects(vsys, 'zone'));
  if (imported.interface?.children.length) commands.push('delete import network interface');
  if (system.route?.children.length || system.route?.textContent.trim()) commands.push('delete deviceconfig system route');
  const network = device.network;
  const emptyEthernet = network?.querySelector(':scope > interface > ethernet');
  const networkIsClean = Boolean(emptyEthernet && !emptyEthernet.children.length &&
    emptyEthernet.parentElement.children.length === 1 && [...network.children].every(node =>
      node === emptyEthernet.parentElement || (node.localName === 'virtual-router' && !node.children.length)));
  if (!networkIsClean) {
    if (network) commands.push('delete network');
    // De PA-440 vereist interface en ethernet, ook wanneer er geen poorten zijn geconfigureerd.
    commands.push('set network virtual-router default', 'set network interface', 'delete network virtual-router default',
      'set network interface ethernet ethernet1/1 link-state down', 'delete network interface ethernet ethernet1/1');
  }
  for (const field of cleanObjectRoots) {
    commands.push(...removePANObjects(vsys, field));
    if (root.shared) commands.push(...removePANObjects(root.shared, field, 'shared '));
  }
  if (shared.botnet?.children.length) commands.push('delete shared botnet');
  if (shared['log-settings']?.children.length) commands.push('delete shared log-settings');
  if (deviceconfig.setting?.children.length) commands.push('delete deviceconfig setting');
  if (management['password-complexity']?.children.length) commands.push('delete mgt-config password-complexity');
  for (const field of removableSystemRoots) {
    if (system[field]?.children.length || system[field]?.textContent.trim()) commands.push(`delete deviceconfig system ${field}`);
  }
  if (system.type?.children.length !== 1 || system.type.firstElementChild?.localName !== 'static') {
    commands.push('set deviceconfig system type static');
  }
  for (const [field, value] of Object.entries(cleanSystemValues)) {
    if (system[field]?.textContent.trim() !== value) commands.push(`set deviceconfig system ${field} ${value}`);
  }
  for (const field of ['disable-icmp', 'disable-snmp']) {
    if (services[field]) commands.push(`delete deviceconfig system service ${field}`);
  }
  for (const [field, value] of Object.entries(cleanServices)) {
    if (services[field]?.textContent.trim() !== value) commands.push(`set deviceconfig system service ${field} ${value}`);
  }
  return {commands, users:management.users, bannerPresent:Boolean(system['login-banner']),
    bannerMatches:system['login-banner']?.textContent.replace(/\r\n?/g, '\n') === banner};
}

function samePANUsers(left, right) {
  return left.outerHTML.replace(/>\s+</g, '><') === right.outerHTML.replace(/>\s+</g, '><');
}

function onlyPANAdminPasswordChanged(candidate, running) {
  const copy = candidate.cloneNode(true);
  const password = copy.querySelector(':scope > entry[name="admin"] > phash');
  const active = running.querySelector(':scope > entry[name="admin"] > phash');
  if (!password?.textContent.trim() || !active?.textContent.trim() || password.textContent === active.textContent) return false;
  password.textContent = active.textContent;
  return samePANUsers(copy, running);
}

// Recheck a saved snapshot through read-only commands, including after a lost
// serial connection or reopening the uploader. Never load the snapshot here.
export async function verifyPANCleanSnapshot(exchange, promptText, {signal} = {}) {
  const {device, prompt} = await inspectPANConsole(exchange, promptText, {model:'PA-440', signal, timeoutMs:60000});
  if (panosTrain(device.version) !== '10.1') throw panError('PAN_MODEL', 'Controleer blanco XML vereist een PA-440 met PAN-OS 10.1.');
  requirePANStandardMode(device);
  const name = `${PAN_CLEAN_SNAPSHOT}.xml`;
  const snapshot = await readPANCleanXML(exchange, prompt, signal, `show config saved ${name}`, 'config');
  const banner = snapshot.querySelector(':scope > devices > entry > deviceconfig > system > login-banner')?.textContent.replace(/\r\n?/g, '\n');
  const password = banner?.match(/^wachtwoord: ([A-Za-z0-9._!@%+=#-]{1,64})$/m)?.[1];
  if (!password || makePANCleanBanner(password) !== banner) throw panError('PAN_SNAPSHOT', 'De opgeslagen blanco XML bevat geen herkenbare volledige loginbanner.');
  const saved = planPANCleanBuild(snapshot, banner);
  if (saved.commands.length || !saved.bannerMatches) throw panError('PAN_SNAPSHOT', 'De opgeslagen XML voldoet niet aan het blanco profiel.');
  if (device.hostname.toUpperCase() !== 'PA-440') {
    throw panError('PAN_PASSWORD_VERIFY', `${name} is opgeslagen. De actieve hostnaam is nog ${device.hostname}; de blanco configuratie is niet bevestigd als actief.`);
  }
  const running = planPANCleanBuild(await readPANCleanXML(exchange, prompt, signal, 'show config running', 'config'), banner);
  if (running.commands.length || !running.bannerMatches || !samePANUsers(running.users, saved.users)) {
    throw panError('PAN_PASSWORD_VERIFY', `${name} is opgeslagen. De actieve configuratie of het admin-account wijkt nog af.`);
  }
  const current = await inspectPAN(exchange, signal);
  if (current.prompt.text !== prompt.text || Object.keys(identityFields).some(field => current.device[field] !== device[field])) throw identityError();
  return {name, device:current.device, operationalPrompt:prompt.text};
}

export async function buildPANCleanConfig(exchange, {
  expectedDevice, labAdminPassword, canCommit = () => false, signal, onStage = () => {},
  recoverZtpTemplate = false, confirmTemplateRecovery = () => false,
} = {}) {
  requirePANCommitPermission(canCommit);
  const expected = {...expectedDevice};
  if (!validIdentity(expected)) throw identityError();
  const {device, prompt} = await inspectPAN(exchange, signal);
  if (Object.keys(identityFields).some(field => device[field] !== expected[field])) throw identityError();
  requirePANStandardMode(device);
  if (device.model.toUpperCase() !== 'PA-440' || panosTrain(device.version) !== '10.1') {
    throw panError('PAN_MODEL', 'Maak blanco XML vereist een PA-440 met PAN-OS 10.1.');
  }
  const banner = makePANCleanBanner(labAdminPassword);
  const readCandidate = async (send, from) => planPANCleanBuild(await readPANCleanXML(send, from, signal, 'show config candidate', 'config'), banner);
  const candidateXml = await readPANCleanXML(exchange, prompt, signal, 'show config candidate', 'config');
  let original = recoverZtpTemplate ? null : planPANCleanBuild(candidateXml, banner);
  const candidateUsers = original?.users ?? candidateXml.querySelector(':scope > mgt-config > users');
  const runningUsers = await readPANCleanXML(exchange, prompt, signal, 'show config running xpath mgt-config/users', 'users');
  if (!candidateUsers || !samePANUsers(runningUsers, candidateUsers)) {
    const reason = candidateUsers && onlyPANAdminPasswordChanged(candidateUsers, runningUsers)
      ? 'Het admin-wachtwoord staat nog gewijzigd in de kandidaat.'
      : 'Het admin-account of een andere accountinstelling is gewijzigd in de kandidaat.';
    throw panError('PAN_CANDIDATE', `${reason} ${pendingAccountGuidance}`);
  }
  const initialDiff = recoverZtpTemplate ? await readCandidateDiff(exchange, prompt, signal) : [];
  if (recoverZtpTemplate) {
    await checkZtpTemplateRecovery(exchange, prompt, signal, device, initialDiff, confirmTemplateRecovery);
  }
  let intendedUsers;
  const activated = await withPANScripting(exchange, prompt, signal, async send => {
    requirePANCommitPermission(canCommit);
    let configuration = await enterPANConfiguration(send, prompt, signal, true);
    if (recoverZtpTemplate) {
      const currentDiff = await readCandidateDiff(send, configuration, signal, true);
      if (currentDiff.join('\n') !== initialDiff.join('\n')) {
        throw pendingCandidateError(currentDiff, 'De kandidaat is intussen gewijzigd. Controleer die wijzigingen eerst op de firewall.');
      }
      onStage('template-recovery');
      configuration = await resetCandidateAndRemoveZtpTemplate(send, prompt, configuration, signal);
      original = await readCandidate(send, configuration);
      if (!samePANUsers(original.users, runningUsers)) {
        throw panError('PAN_CANDIDATE', 'Het admin-account is na templateherstel gewijzigd. Controleer de kandidaat.');
      }
    }
    onStage('build');
    for (const command of original.commands) {
      const reply = await readPANAtPrompt(send, command, configuration, signal, 'het bouwen van de schone kandidaat', {scripting:true});
      requireNoTemplateConflict(reply);
      if (reply?.length !== 0) {
        throw panError('PAN_CANDIDATE', `De firewall bevestigde “${command}” niet. Bekijk de console.`);
      }
    }
    if (!original.bannerMatches) {
      if (original.bannerPresent) {
        const deleted = await readPANAtPrompt(send, 'delete deviceconfig system login-banner', configuration, signal,
          'het vervangen van de bestaande loginbanner', {scripting:true});
        requireNoTemplateConflict(deleted);
        if (deleted?.length !== 0) throw panError('PAN_BANNER', 'De bestaande loginbanner kon niet worden vervangen. De snapshot is niet opgeslagen.');
      }
      await writePANCleanBanner(send, configuration, signal, banner);
    }
    const result = original.commands.length || !original.bannerMatches ? await readCandidate(send, configuration) : original;
    if (!result.bannerMatches) throw panError('PAN_BANNER', 'De loginbanner ontbreekt of wijkt af in de kandidaat. De snapshot is niet opgeslagen.');
    if (result.commands.length || !samePANUsers(result.users, original.users)) {
      throw panError('PAN_CANDIDATE', 'De kandidaat bevat nog projectinstellingen of het admin-account is gewijzigd.');
    }
    // Change the real account only after the clean settings and banner have been checked.
    requirePANCommitPermission(canCommit);
    onStage('password');
    await writePANCleanAdminPassword(send, configuration, signal, labAdminPassword);
    const updated = await readCandidate(send, configuration);
    if (updated.commands.length || !updated.bannerMatches || !onlyPANAdminPasswordChanged(updated.users, original.users)) {
      throw panError('PAN_PASSWORD', 'De gewijzigde admin-wachtwoordhash of de schone kandidaat kon niet worden bevestigd. De snapshot is niet opgeslagen.');
    }
    intendedUsers = updated.users;
    onStage('validate');
    const changes = await validatePANProfile(send, configuration, signal, {onJob:job => onStage('validate', job)});
    if (!changes) throw panError('PAN_PASSWORD', 'De firewall meldt geen wijziging ondanks de nieuwe admin-wachtwoordhash. De snapshot is niet opgeslagen.');
    requirePANCommitPermission(canCommit);
    onStage('save');
    const name = `${PAN_CLEAN_SNAPSHOT}.xml`;
    const saved = await readPANAtPrompt(send, `save config to ${name}`, configuration, signal,
      'het opslaan van de schone snapshot', {timeoutMs:60000, scripting:true});
    if (saved?.length !== 1 || saved[0].replace(/\.$/, '') !== `Config saved to ${name}`) {
      throw panError('PAN_SNAPSHOT', 'De firewall heeft de opslag van de schone snapshot niet bevestigd. Bekijk de console.');
    }
    requirePANCommitPermission(canCommit);
    checkAbort(signal);
    onStage('commit');
    return {name, jobId:await commitPANCandidate(send, configuration, signal, {scripting:true, onJob:job => onStage('commit', job), force:recoverZtpTemplate})};
  }, {followCommit:true});
  // Only report the new password as persisted when the active user hash matches the saved candidate.
  const operational = panPrompt(activated.operationalPrompt);
  const commitEvidence = {name:activated.name, jobId:activated.jobId, operationalPrompt:activated.operationalPrompt};
  try {
    if (!activated.jobId || operational?.mode !== 'operational' || operational.hostname.toUpperCase() !== 'PA-440') {
      throw panError('PAN_PASSWORD', 'De commit is uitgevoerd, maar het opgeslagen admin-account kon niet worden teruggelezen.');
    }
    onStage('password-verify', {id:activated.jobId});
    // Commit can reset terminal paging and XML output; restore the preferences
    // with an extended deadline before attempting to read the new admin hash.
    await preparePANConsole(exchange, operational.text, {signal, timeoutMs:60000});
    const activeUsers = await readPANCleanXML(exchange, operational, signal, 'show config running xpath mgt-config/users', 'users');
    if (!samePANUsers(activeUsers, intendedUsers)) {
      throw panError('PAN_PASSWORD', 'De actieve admin-instellingen verschillen van de opgeslagen kandidaat. Controleer het toestel voordat je uitlogt.');
    }
  } catch (error) {
    // The commit can have changed the hostname; preserve its confirmed prompt for recovery.
    throw Object.assign(error, {commitEvidence, operationalPrompt:activated.operationalPrompt});
  }
  return activated;
}

const managementMask = '255.255.255.0';
const managementError = () => panError('PAN_MANAGEMENT', 'De actieve MGT- en SNMPv3-instellingen zijn niet eenduidig. Controleer ze op het toestel.');

// The eight local commands must describe exactly the management plan checked
// below. Never let a second MGT or user definition in the source bypass it.
function checkedManagementPlan(queue, {address, username, view, authProto, privProto}) {
  const system = 'set deviceconfig system ';
  const snmp = system + 'snmp-setting access-setting version v3 ';
  const user = snmp + 'users ' + username + ' ';
  const expected = [
    system + 'type static', system + 'ip-address ' + address, system + 'netmask ' + managementMask,
    user + 'view ' + view, user + 'authproto ' + authProto, user + 'privproto ' + privProto,
  ];
  const source = queue.slice(0, -8);
  const site = ['FW-BRU', 'FW-NY'].find(name => mgtAddressFor(name) === address);
  const privateField = (line, field) => {
    const prefix = user + field + ' ';
    return line?.startsWith(prefix) && /^"(?:[^"\\]|\\.)+"$/.test(line.slice(prefix.length));
  };
  if (!site || managedSourceIssue(source, site) ||
      ![username, view].every(value => typeof value === 'string' && /^[\w.-]+$/.test(value)) ||
      authProto !== 'SHA-256' || privProto !== 'AES' ||
      expected.some((line, index) => line !== queue.at(index - 8)) ||
      !privateField(queue.at(-2), 'authpwd') || !privateField(queue.at(-1), 'privpwd') ||
      !source.some(line => line.startsWith(snmp + 'views ' + view + ' view '))) {
    throw panError('PAN_INPUT', 'De USB-opdrachten komen niet overeen met het gekozen MGT- en SNMPv3-profiel.');
  }
  return {address, username, view, authProto, privProto};
}

function oneChild(parent, name) {
  const children = [...parent?.children ?? []].filter(node => node.localName === name);
  if (children.length > 1) throw managementError();
  return children[0];
}

function fieldValue(parent, name) {
  const field = oneChild(parent, name);
  if (field?.children.length) throw managementError();
  return field?.textContent.trim();
}

async function readManagementSystem(exchange, prompt, signal) {
  const {body} = await withPANXmlOutput(exchange, prompt, signal, () =>
    readPANOperational(exchange, 'show config running xpath devices/entry/deviceconfig/system', prompt, signal,
      'de controle van MGT en SNMPv3', 60000), {timeoutMs:60000});
  const xml = body.join('\n');
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml) || typeof DOMParser !== 'function') throw managementError();
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (document.querySelector('parsererror')) throw managementError();
  if (root?.localName === 'system') return root;
  const result = oneChild(root, 'result');
  const system = oneChild(result, 'system');
  if (root?.localName !== 'response' || root.getAttribute('status') !== 'success' ||
      result?.children.length !== 1 || !system) throw managementError();
  return system;
}

async function checkManagementInterface(exchange, prompt, signal, address) {
  const {body} = await readPANOperational(exchange, 'show interface management', prompt, signal,
    'de controle van de actieve beheerpoort', 60000);
  for (const [pattern, expected] of [[/^Ip address:\s*(.*)$/i, address], [/^Netmask:\s*(.*)$/i, managementMask]]) {
    const matches = body.map(line => pattern.exec(line)).filter(Boolean);
    if (matches.length !== 1 || matches[0][1].trim() !== expected) throw managementError();
  }
}

function standardDHCP(mode) {
  if (mode.localName !== 'dhcp-client') return false;
  if (!mode.children.length) return !mode.textContent.trim();
  // The lab's DHCP template spells out all four options. Do not silently
  // discard a custom client ID, a DHCP-provided hostname or unknown options.
  const options = {'send-hostname':'yes', 'send-client-id':'no', 'accept-dhcp-hostname':'no', 'accept-dhcp-domain':'no'};
  return mode.children.length === Object.keys(options).length &&
    Object.entries(options).every(([name, value]) => fieldValue(mode, name) === value);
}

function checkManagementAddress(system, target, afterCommit) {
  const type = oneChild(system, 'type');
  const mode = type?.children[0];
  const address = fieldValue(system, 'ip-address');
  const mask = fieldValue(system, 'netmask');
  const gateway = fieldValue(system, 'default-gateway');
  const factoryAddress = mgtAddressFor('FW-NY');
  // Only an uncustomised DHCP client may be switched to static automatically.
  if (!afterCommit && type?.children.length === 1 && standardDHCP(mode) && !address && !mask && !gateway) return;
  if ((type && (type.children.length !== 1 || mode.localName !== 'static')) ||
      (address !== target && (afterCommit || address !== factoryAddress)) ||
      mask !== managementMask || gateway === target) {
    throw panError('PAN_MANAGEMENT', 'Het bestaande MGT-adres, masker of de adresmodus wijkt af. Controleer de beheerpoort vóór de upload.');
  }
  return address;
}

function snmpState(system, plan, afterCommit) {
  const access = oneChild(oneChild(system, 'snmp-setting'), 'access-setting');
  const version = oneChild(access, 'version');
  const v3 = oneChild(version, 'v3');
  if (version?.children.length && (version.children.length !== 1 || !v3)) {
    throw panError('PAN_MANAGEMENT', 'Er is al een andere SNMP-versie ingesteld. Controleer de bestaande toegang op de firewall.');
  }
  const users = new Map();
  for (const entry of oneChild(v3, 'users')?.children ?? []) {
    const name = entry.getAttribute('name');
    const view = fieldValue(entry, 'view');
    if (entry.localName !== 'entry' || !name || !view || users.has(name)) throw managementError();
    if (name !== plan.username && (name.toLowerCase() === plan.username.toLowerCase() || view === plan.view)) {
      throw panError('PAN_MANAGEMENT', 'Een andere SNMPv3-gebruiker deelt de gekozen naam of view. Controleer eerst de bestaande toegang.');
    }
    users.set(name, entry);
  }
  const existing = users.get(plan.username);
  users.delete(plan.username);
  if (existing && (fieldValue(existing, 'view') !== plan.view || fieldValue(existing, 'authproto') !== plan.authProto ||
      fieldValue(existing, 'privproto') !== plan.privProto)) {
    throw panError('PAN_MANAGEMENT', 'De bestaande SNMPv3-gebruiker heeft een andere view of beveiligingsinstelling. Controleer het profiel.');
  }
  if (afterCommit) {
    const views = [...oneChild(v3, 'views')?.children ?? []];
    if (views.filter(entry => entry.localName === 'entry' && entry.getAttribute('name') === plan.view).length !== 1 ||
        !fieldValue(existing, 'authpwd') || !fieldValue(existing, 'privpwd')) throw managementError();
  }
  return {otherUsers:users, existing:Boolean(existing)};
}

async function preflightManagement(exchange, prompt, signal, plan, confirmExistingSNMP, checkedSystem) {
  const system = checkedSystem ?? await readManagementSystem(exchange, prompt, signal);
  const address = checkManagementAddress(system, plan.address, false);
  if (!oneChild(system, 'type')) await checkManagementInterface(exchange, prompt, signal, address);
  const {otherUsers, existing} = snmpState(system, plan, false);
  if (existing && await confirmExistingSNMP() !== true) {
    throw panError('PAN_MANAGEMENT', 'De SNMPv3-gebruiker bestaat al. De sleutels zijn niet vervangen.');
  }
  return otherUsers;
}

async function verifyManagement(exchange, result, signal, plan, previousUsers) {
  try {
    const prompt = panPrompt(result.operationalPrompt);
    if (prompt?.mode !== 'operational') throw managementError();
    // Paging can be reset by a PA-220 commit. Restore it before reading XML.
    const pager = await readCommand(exchange, 'set cli pager off', signal, 'de paginering vóór de beheercontrole', 60000);
    if (pager.prompt?.text !== prompt.text) throw managementError();
    const system = await readManagementSystem(exchange, prompt, signal);
    checkManagementAddress(system, plan.address, true);
    const {otherUsers} = snmpState(system, plan, true);
    if (otherUsers.size !== previousUsers.size) throw managementError();
    for (const [name, entry] of previousUsers) {
      if (!entry.isEqualNode(otherUsers.get(name))) throw managementError();
    }
    await checkManagementInterface(exchange, prompt, signal, plan.address);
  } catch {
    checkAbort(signal);
    const status = result.jobId ? 'Commitjob ' + result.jobId + ' is geslaagd.' : 'PAN-OS meldde geen wijzigingen.';
    throw panError('PAN_MANAGEMENT_VERIFY', status + ' De actieve beheerpoort en SNMPv3 zijn niet volledig bevestigd. Controleer het toestel vóór een nieuwe upload.');
  }
}

export async function stagePAN(commands, exchange, {
  identityPrompt, expectedDevice, requiredTrain, requiredModel, signal, onProgress = () => {},
  fullProfile = false, validateAfterStage = false, onReplace = () => {}, onValidation = () => {},
  commitAfterStage = false, canCommit = () => false, onCommit = () => {},
  management, confirmExistingSNMP = () => false,
  recoverZtpTemplate = false, confirmTemplateRecovery = () => false, onTemplateRecovery = () => {},
} = {}) {
  if (!Array.isArray(commands) || !commands.length) throw panError('PAN_INPUT', 'Voeg minstens één PAN-OS-set-opdracht toe.');
  const queue = Array.from(commands, (command, index) => checkedCommand(command, index + 1));
  checkInputSize(queue.join('\n'));
  const plan = management ? checkedManagementPlan(queue, management) : null;
  const expected = {...expectedDevice};
  if (!validIdentity(expected)) throw panError('PAN_IDENTITY', 'Controleer eerst de aangesloten Palo Alto-firewall.');

  const {device, prompt} = await inspectPAN(exchange, signal, identityPrompt);
  if (Object.keys(identityFields).some(field => device[field] !== expected[field])) {
    throw panError('PAN_IDENTITY', 'De aangesloten firewall komt niet meer overeen met de gecontroleerde firewall.');
  }
  requirePANStandardMode(device);

  if (requiredTrain !== undefined && (!requiredTrain || panosTrain(device.version) !== requiredTrain)) {
    throw panError('PAN_VERSION', `Dit profiel vereist PAN-OS ${requiredTrain}. De fysieke firewall draait PAN-OS ${device.version}.`);
  }
  if (requiredModel !== undefined && device.model.toUpperCase() !== requiredModel) {
    throw panError('PAN_MODEL', `Het Configcache-profiel vereist een ${requiredModel}. De aangesloten firewall is een ${device.model}.`);
  }

  if (plan && (!['PA-220', 'PA-440'].includes(device.model.toUpperCase()) || !['10.1', '10.2'].includes(panosTrain(device.version)))) {
    throw panError('PAN_MANAGEMENT', 'Dit beheerprofiel vereist een PA-220 of PA-440 met PAN-OS 10.1 of 10.2.');
  }
  if (recoverZtpTemplate && (!fullProfile || !plan)) {
    throw panError('PAN_TEMPLATE_RECOVERY', 'Templateherstel vereist een volledig lokaal PA-440-profiel.');
  }
  const initialDiff = !fullProfile || plan ? await readCandidateDiff(exchange, prompt, signal) : [];
  const checkedSystem = recoverZtpTemplate
    ? await checkZtpTemplateRecovery(exchange, prompt, signal, device, initialDiff, confirmTemplateRecovery) : null;
  if (!recoverZtpTemplate && initialDiff.length) {
    throw pendingCandidateError(initialDiff, 'Er staan al wijzigingen in de candidate. Bekijk ze in de console.');
  }
  const previousUsers = plan && await preflightManagement(exchange, prompt, signal, plan, confirmExistingSNMP, checkedSystem);
  const cleanup = fullProfile ? await planPANReplacement(queue, exchange, prompt, signal) : [];
  const scripting = fullProfile || validateAfterStage || commitAfterStage || Boolean(plan);
  const configurationPrompt = `${prompt.text.slice(0, -1)}#`;
  const apply = async send => {
    let configuration = await enterPANConfiguration(send, prompt, signal, scripting);
    // A confirmation dialog can leave time for a second admin to edit the candidate.
    if (plan) {
      const diff = await readCandidateDiff(send, configuration, signal, true);
      if (diff.join('\n') !== initialDiff.join('\n')) throw pendingCandidateError(diff, 'De kandidaat is intussen gewijzigd. Controleer die wijzigingen eerst op de firewall.');
    }
    if (fullProfile) {
      onReplace();
      if (recoverZtpTemplate) {
        onTemplateRecovery();
        configuration = await resetCandidateAndRemoveZtpTemplate(send, prompt, configuration, signal);
        // Loading running-config again here would discard the template changes.
        await clearPANProjectObjects(send, configuration, signal, cleanup);
      } else await replaceCandidateFromRunning(send, configuration, signal, cleanup);
    }
    for (const [index, command] of queue.entries()) {
      const response = await readCommand(send, command, signal, `opdracht ${index + 1} van ${queue.length}`);
      const body = commandBody(response, command, configuration) ?? (scripting ? response.lines : null);
      requireNoTemplateConflict(body);
      if (response.prompt?.text !== configurationPrompt || body?.join('\n') !== '[edit]') {
        throw panError('PAN_COMMAND', `PAN-OS-opdracht ${index + 1} van ${queue.length} werd niet bevestigd. Controleer de kandidaat in de console.`);
      }
      onProgress(index + 1, queue.length);
      checkAbort(signal);
    }
    if (!scripting) return {count:queue.length};
    onValidation();
    // On the PA-220 a job status reply can outlast the normal serial deadline.
    const isPA220 = device.model.toUpperCase() === 'PA-220';
    const validationOptions = {queryTimeoutMs:isPA220 ? 60000 : undefined, onJob:onValidation};
    const validated = await validatePANProfile(send, configuration, signal, validationOptions);
    if (!commitAfterStage || !validated) return {count:queue.length, validated};
    requirePANCommitPermission(canCommit);
    checkAbort(signal);
    onCommit();
    const jobId = await commitPANCandidate(send, configuration, signal,
      {scripting:true, onJob:onCommit, force:recoverZtpTemplate});
    return {count:queue.length, validated, jobId};
  };
  if (!scripting) return apply(exchange);
  const result = await withPANScripting(exchange, prompt, signal, apply, {followCommit:commitAfterStage});
  if (plan && commitAfterStage) {
    await verifyManagement(exchange, result, signal, plan, previousUsers);
    return {...result, managementVerified:true};
  }
  return result;
}
