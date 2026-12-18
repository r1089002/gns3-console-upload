import { SOURCE_ORIGINS } from './upload-settings.mjs?v=20261028-3';
import { SerialSession } from './upload-serial.mjs?v=20261201-cisco-upload-1';
import { celebrateUpload } from './upload-confetti.mjs?v=20261128-1';
import { boundPanSNMP } from './pan-management.mjs?v=20261216-ny-loopback-1';
import { boundSNMPCredentials, createSNMPEnvelope } from './upload-private-snmp.mjs?v=20261130-snmp-1';

const $ = id => document.getElementById(id);
const rackStatus = $('rack-status');
const previous = $('use-previous');
const firewallUploader = $('rackFirewallUploader');
const token = /^[a-f0-9]{32}$/;
const launch = new URLSearchParams(location.search).get('launch');
const deviceId = /^[a-f0-9-]{36}$/;
const hostname = /^[a-z0-9][a-z0-9.-]{0,79}$/i;
const normalize = name => name.toUpperCase() === 'R-CHI' ? 'R-CHI1' : name.toUpperCase();
const errors = {
  cache_updating:'Configcache haalt een nieuwere kopie op. Klik opnieuw op het toestel om het nog eens te proberen.',
  cache_set_unavailable:'Configcache heeft voor dit toestel nog geen USB-config beschikbaar.',
  cache_empty:'Configcache heeft voor dit toestel nog geen opgeslagen configuratie.',
  unsupported_node:'Configcache herkent dit brontoestel momenteel niet. Kies een ander toestel of probeer opnieuw.',
  access_denied:'Meld je opnieuw aan bij GNS3 om de config op te halen.',
  invalid_token:'Meld je opnieuw aan bij GNS3 om de config op te halen.',
  timeout:'GNS3 antwoordde niet op tijd. Klik opnieuw op het toestel.',
};

let origin, ticket, current, assetTimer, requestTimer, usb, closing = false;
let privatePanSNMP = false;
let privateSNMP = false, privateIKE = false, panosXML = false, panosXML101 = false;
const devices = new Map();
const buttons = new Map();

function rackIsValid(rack) {
  if (!rack || !Number.isInteger(rack.width) || !Number.isInteger(rack.height) ||
      rack.width < 1 || rack.width > 5000 || rack.height < 1 || rack.height > 5000 ||
      !Number.isInteger(rack.visibleHeight) || rack.visibleHeight < 1 || rack.visibleHeight > rack.height ||
      typeof rack.image !== 'string' || rack.image.length > 2500000 ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(rack.image) ||
      !Array.isArray(rack.entries) || rack.entries.length < 1 || rack.entries.length > 30) return false;
  const ids = new Set();
  for (const entry of rack.entries) {
    if (!entry || !deviceId.test(entry.id) || ids.has(entry.id) || !hostname.test(entry.name) ||
        ![null, 'cisco', 'panos'].includes(entry.kind) ||
        ![entry.x, entry.y, entry.width, entry.height].every(Number.isFinite) ||
        entry.x < 0 || entry.y < 0 || entry.width < 1 || entry.height < 1 ||
        entry.x + entry.width > rack.width || entry.y + entry.height > rack.visibleHeight) return false;
    ids.add(entry.id);
  }
  return true;
}

function portOpen() {
  return usb && usb.session.opened && usb.session.writer && !usb.session.closing;
}

function canSelect() {
  return !closing && !current?.handlers?.isBusy() && !usb?.session.busy;
}

function updateButtons() {
  const enabled = canSelect();
  for (const [id, button] of buttons) {
    button.disabled = !enabled;
    button.setAttribute('aria-pressed', String(id === current?.entry.id));
  }
  previous.disabled = !enabled;
  $('rack-firewall-profile').hidden = current?.entry.kind !== 'panos';
  firewallUploader.disabled = !enabled || Boolean(current?.pending);
}

function renderRack(rack) {
  $('rack-picture').style.setProperty('--rack-visible-ratio', rack.width + ' / ' + rack.visibleHeight);
  $('rack-image').src = rack.image;
  for (const entry of rack.entries) {
    if (!entry.kind) continue;
    devices.set(entry.id, entry);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rack-device';
    button.dataset.device = entry.id;
    button.setAttribute('aria-label', entry.name);
    button.title = entry.name;
    button.style.setProperty('--rack-x', `${100 * entry.x / rack.width}%`);
    button.style.setProperty('--rack-y', `${100 * entry.y / rack.height}%`);
    button.style.setProperty('--rack-width', `${100 * entry.width / rack.width}%`);
    button.style.setProperty('--rack-height', `${100 * entry.height / rack.height}%`);
    button.addEventListener('click', event => { if (event.isTrusted) select(entry); });
    buttons.set(entry.id, button);
    $('rack-devices').append(button);
  }
  $('rack-picture').hidden = false;
}

function detachPanel() {
  if (!current) return;
  for (const kind of current.profileRequests.keys()) finishProfile(current, kind);
  finishXML(current, {error:'cancelled'});
  finishSourceCheck(current, {error:'cancelled'});
  current.observer?.disconnect();
  if (usb) {
    usb.session.onData = null;
    usb.session.onDisconnect = null;
  }
  const frame = current.frame;
  current = null;
  frame.remove();
}

function finishProfile(selection, kind, sealed) {
  const target = selection.profileRequests.get(kind);
  if (!target) return;
  selection.profileRequests.delete(kind);
  clearTimeout(target.timer);
  target.resolve(sealed);
}

async function readPrivateProfile(selection, kind, fields = {}) {
  if (selection !== current || closing || selection.pending || !window.opener || window.opener.closed) return null;
  try {
    const envelope = await createSNMPEnvelope();
    if (selection !== current || closing) return null;
    const id = crypto.randomUUID().replaceAll('-', '');
    const sealed = await new Promise(resolve => {
      finishProfile(selection, kind);
      const timer = setTimeout(() => finishProfile(selection, kind), 16000);
      selection.profileRequests.set(kind, {id, timer, resolve});
      window.opener.postMessage({version:1,type:`rack-upload-${kind}-request`,ticket,
        request:id,device:selection.entry.id,key:envelope.key,...fields}, origin);
    });
    const profile = await envelope.open(sealed);
    return selection === current && !closing ? profile : null;
  } catch {
    return null;
  }
}

async function readVPNKey(selection, gateway, capturedAt) {
  const profile = await readPrivateProfile(selection, 'ike', {gateway,capturedAt});
  if (profile?.id !== selection.entry.id || profile.name !== selection.entry.name ||
      profile.gateway !== gateway || profile.capturedAt !== capturedAt ||
      typeof profile.psk !== 'string' || !/^[\x21-\x7e]{1,128}$/.test(profile.psk) || profile.psk.includes('?')) return null;
  return profile.psk;
}

function finishXML(selection, result) {
  const pending = selection.xmlRequest;
  if (!pending) return;
  selection.xmlRequest = null;
  clearTimeout(pending.timer);
  pending.resolve(result);
}

function requestXML(selection, basis) {
  if (selection !== current || closing || selection.pending || selection.xmlRequest || !window.opener || window.opener.closed) {
    return Promise.resolve({error:'cache_failed'});
  }
  const id = crypto.randomUUID().replaceAll('-', '');
  return new Promise(resolve => {
    const timer = setTimeout(() => finishXML(selection, {error:'timeout'}), 25000);
    selection.xmlRequest = {id, timer, resolve};
    const request = {version:1,type:'rack-upload-xml-download',ticket,request:id,device:selection.entry.id};
    if (basis) Object.assign(request, {format:'pan101', basis});
    window.opener.postMessage(request, origin);
  });
}

function finishSourceCheck(selection, result) {
  const pending = selection.sourceCheck;
  if (!pending) return;
  selection.sourceCheck = null;
  clearTimeout(pending.timer);
  pending.resolve(result);
}

// Reuse the authenticated selection request without reloading the iframe or
// releasing its USB session. The response is bound to this device and request.
function recheckSource(selection) {
  if (selection !== current || closing || selection.pending || selection.sourceCheck || !window.opener || window.opener.closed) {
    return Promise.resolve({error:'cache_failed'});
  }
  const id = crypto.randomUUID().replaceAll('-', '');
  return new Promise(resolve => {
    const timer = setTimeout(() => finishSourceCheck(selection, {error:'timeout'}), 30000);
    selection.sourceCheck = {id, timer, resolve};
    window.opener.postMessage({version:1,type:'rack-upload-select',ticket,request:id,
      device:selection.entry.id,allowPrevious:false}, origin);
  });
}

function deliver(selection) {
  if (selection !== current || !selection.handlers || !selection.reply) return;
  const reply = selection.reply;
  selection.reply = null;
  selection.handlers.receive(reply);
}

function finishSelection(selection, reply) {
  if (selection !== current || !selection.pending) return;
  clearTimeout(requestTimer);
  selection.pending = false;
  if (reply.error) {
    const message = Object.hasOwn(errors, reply.error)
      ? errors[reply.error] : 'GNS3 kon geen bruikbare config ophalen. Klik opnieuw op het toestel.';
    rackStatus.textContent = message;
    selection.reply = {error:message};
    const date = Date.parse(reply.previousAt);
    if (selection.entry.kind === 'cisco' && reply.error === 'cache_updating' && Number.isFinite(date)) {
      selection.previousAt = date;
      const time = new Intl.DateTimeFormat('nl-BE', {dateStyle:'short', timeStyle:'short', timeZone:'Europe/Brussels'}).format(date);
      rackStatus.textContent = `Configcache wordt bijgewerkt. De vorige kopie is van ${time}.`;
      previous.hidden = false;
    }
  } else {
    rackStatus.textContent = `${selection.entry.name} geselecteerd`;
    const snapshot = reply.snapshot;
    // Older cache services omit verification. Label the fallback if its capture date still matches.
    const legacyPrevious = snapshot?.verification == null && Number.isFinite(selection.previousAt) &&
      Date.parse(snapshot?.capturedAt) <= selection.previousAt;
    selection.reply = {snapshot:legacyPrevious ? {...snapshot, verification:'previous'} : snapshot};
  }
  deliver(selection);
  updateButtons();
}

function select(entry, allowPrevious = false) {
  if (!canSelect() || (current?.entry === entry && current.pending)) return;
  const previousAt = allowPrevious ? current?.previousAt : undefined;
  clearTimeout(requestTimer);
  detachPanel();
  previous.hidden = true;
  rackStatus.textContent = `Config ophalen voor ${entry.name}…`;

  const panosPage = firewallUploader.value === 'pa220' ? './pa220-upload.html' : './palo-upload.html';
  const url = new URL(entry.kind === 'panos' ? panosPage : './upload.html', location.href);
  url.searchParams.set('rack', '1');
  url.searchParams.set('v', entry.kind === 'panos' ? '20261218-pan-inline-console-1' : '20261218-core2-recovery-1');
  if (token.test(launch)) url.searchParams.set('launch', launch);
  if (entry.kind === 'panos') url.searchParams.set('device', entry.name);
  const frame = document.createElement('iframe');
  frame.title = `Upload config voor ${entry.name}`;
  frame.src = url.href;
  const request = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const selection = current = {entry, frame, request, previousAt, pending:true, profileRequests:new Map()};
  $('rack-panel').append(frame);
  updateButtons();
  if (window.matchMedia('(min-width: 621px)').matches) window.scrollTo(0, 0);

  requestTimer = setTimeout(() => finishSelection(selection, {error:'timeout'}), 30000);
  window.opener.postMessage({
    version:1, type:'rack-upload-select', ticket, request, device:entry.id, allowPrevious,
  }, origin);
}

window.attachRackUploadPanel = (frameWindow, handlers) => {
  const selection = current;
  if (!selection || selection.frame.contentWindow !== frameWindow || selection.handlers) return null;
  selection.handlers = handlers;
  const app = frameWindow.document.querySelector('main');
  selection.observer = new ResizeObserver(() => {
    selection.frame.style.height = Math.ceil(app.getBoundingClientRect().height) + 'px';
  });
  selection.observer.observe(app);
  return {
    name:selection.entry.name,
    readSNMPCredentials:privateSNMP && selection.entry.kind === 'cisco'
      ? async hostname => boundSNMPCredentials(await readPrivateProfile(selection, 'snmp'), selection.entry, hostname) : undefined,
    readPanSNMP:privatePanSNMP && selection.entry.kind === 'panos'
      ? async capturedAt => boundPanSNMP(await readPrivateProfile(selection, 'pan-snmp', {capturedAt}), selection.entry, capturedAt)
      : undefined,
    readVPNKey:privateIKE && selection.entry.kind === 'panos'
      ? (gateway, capturedAt) => readVPNKey(selection, gateway, capturedAt) : undefined,
    recheckSource:selection.entry.kind === 'panos' ? () => recheckSource(selection) : undefined,
    downloadPanosXML:panosXML && selection.entry.kind === 'panos'
      ? basis => requestXML(selection, basis) : undefined,
    panosXML101,
    ready() { deliver(selection); },
    update: updateButtons,
    celebrate() { if (selection === current && !closing) celebrateUpload(); },
    closeWorkspace() { if (selection === current) window.close(); },
    requestPort() {
      if (selection !== current || usb) throw Error('De COM-poort is al in gebruik.');
      return navigator.serial.requestPort();
    },
    createSession(port, baudRate, callbacks) {
      if (selection !== current || usb) throw Error('De COM-poort is al in gebruik.');
      const session = new SerialSession(port, callbacks);
      usb = {session, baudRate};
      void session.closed.then(result => {
        if (usb?.session === session && result.complete) usb = null;
        updateButtons();
      });
      return session;
    },
    resume(callbacks) {
      if (selection !== current || !portOpen()) return null;
      Object.assign(usb.session, callbacks);
      return usb;
    },
    hostnameState(name) {
      if (selection !== current || typeof name !== 'string') return 'missing';
      const actual = normalize(name.replaceAll('_', '-'));
      if (!hostname.test(actual)) return 'missing';
      if (actual === normalize(selection.entry.name)) return 'selected';
      return [...devices.values()].some(entry => normalize(entry.name) === actual) ? 'other' : 'unknown';
    },
  };
};

firewallUploader.addEventListener('change', () => {
  if (canSelect() && !current?.pending && current?.entry.kind === 'panos') select(current.entry);
});

previous.addEventListener('click', event => {
  if (event.isTrusted && current && !previous.hidden) select(current.entry, true);
});

window.addEventListener('message', event => {
  const data = event.data;
  if (closing || event.source !== window.opener || !SOURCE_ORIGINS.includes(event.origin) || data?.version !== 1) return;
  if (!ticket && data.type === 'rack-upload-unavailable') {
    clearTimeout(assetTimer);
    rackStatus.textContent = 'GNS3 kon het rack niet laden. Open Upload config opnieuw vanuit 24Fa.';
    return;
  }
  if (!ticket && data.type === 'rack-upload-session' && token.test(data.ticket) && rackIsValid(data.rack)) {
    if (!data.rack.entries.some(entry => entry.id === data.initial && entry.kind)) return;
    clearTimeout(assetTimer);
    origin = event.origin;
    ticket = data.ticket;
    privateSNMP = data.privateSNMP === true;
    privatePanSNMP = data.privatePanSNMP === true;
    privateIKE = data.privateIKE === true;
    panosXML = data.panosXML === true;
    panosXML101 = panosXML && data.panosXML101 === true;
    renderRack(data.rack);
    select(devices.get(data.initial));
  } else if (ticket && event.origin === origin && data.type === 'rack-upload-source' && data.ticket === ticket &&
      current?.request === data.request && current.entry.id === data.device) {
    finishSelection(current, data);
  } else if (ticket && event.origin === origin && data.type === 'rack-upload-source' && data.ticket === ticket &&
      current?.sourceCheck?.id === data.request && current.entry.id === data.device) {
    finishSourceCheck(current, {snapshot:data.snapshot, error:data.error});
  } else if (ticket && event.origin === origin && data.ticket === ticket &&
      ['rack-upload-snmp', 'rack-upload-ike', 'rack-upload-pan-snmp'].includes(data.type) && current?.entry.id === data.device) {
    const kind = data.type.slice('rack-upload-'.length);
    if (current.profileRequests.get(kind)?.id === data.request) finishProfile(current, kind, data.sealed);
  } else if (ticket && event.origin === origin && data.type === 'rack-upload-xml-result' && data.ticket === ticket &&
      current?.xmlRequest?.id === data.request && current.entry.id === data.device) {
    finishXML(current, {metadata:data.metadata, error:data.error});
  }
});

window.addEventListener('pagehide', () => {
  closing = true;
  clearTimeout(assetTimer);
  clearTimeout(requestTimer);
  usb?.session.stop();
  detachPanel();
  if (ticket) window.opener?.postMessage({version:1,type:'rack-upload-close',ticket}, origin);
});

window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});

if (window.opener && !window.opener.closed) {
  rackStatus.textContent = 'Rack ophalen uit GNS3…';
  assetTimer = setTimeout(() => {
    rackStatus.textContent = 'GNS3 antwoordt niet. Open Upload config opnieuw vanuit 24Fa.';
  }, 15000);
  for (const allowed of SOURCE_ORIGINS) {
    window.opener.postMessage({version:1,type:'rack-upload-ready'}, allowed);
  }
} else {
  rackStatus.textContent = 'Open Upload config bij een toestel in Project 2026 - 24Fa.';
}
