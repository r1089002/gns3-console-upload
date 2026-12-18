import { SERIAL_WRITES_ENABLED, SOURCE_ORIGINS } from './upload-settings.mjs?v=20261028-3';
import { SerialSession, serialErrorMessage } from './upload-serial.mjs?v=20261201-cisco-upload-1';
import { PANTranscript } from './pan-terminal.mjs?v=20261218-pan-clean-template-1';
import { PAN_CLEAN_SNAPSHOT, PAN_ZTP_GUIDANCE, buildPANCleanConfig, canDisablePANZtp, clearPANConfig, disablePANZtp, identifyPAN, inspectPANConsole, inspectPANManagement, isPrivatePANCommand, isPANCommitCommand, panPrompt, panosTrain, panZtpBlocksConfiguration, preparePAN, preparePANConsole, readPA440RunningXML, stagePAN, verifyPANCleanSnapshot } from './pan-upload-core.mjs?v=20261218-pan-clean-template-1';
import { managedSourceIssue, prepareManagedUpload, privatePANSource } from './pan-management.mjs?v=20261216-ny-loopback-1';
import { preparePANProfileCommands, preparePANUploadProfiles } from './pan-pa440-101.mjs?v=20261218-pan-clean-template-1';
import { panManagementReview, panMonitoringReview, physicalPBFIssue, panSiteIssue } from './pan-24fa.mjs?v=20261216-ny-loopback-1';
import { attachRackPanel } from './rack-panel.mjs?v=20261130-core-upload-1';
import { celebrateUpload } from './upload-confetti.mjs?v=20261128-1';
import { showCacheVerification } from './cache-verification.mjs?v=20261128-audit-1';
import { MGT_LAPTOP_IP, mgtAddressFor, readMGTProfile } from './pan-xml-mgt.mjs?v=20261204-panos-mgt-address';

const $ = id => document.getElementById(id);
const isPA220 = document.documentElement.dataset.firewallModel === 'PA-220';
const uploaderModel = isPA220 ? 'PA-220' : 'PA-440';
const consoleInput = $('console-input');
const consoleOutput = $('console-output');
const consoleScreen = $('console-screen');
const panosCommands = $('panosCommands');
const consoleShortcuts = panosCommands.querySelectorAll('button[data-pan-command]');
const jobsShortcut = $('panJobsShortcut');
const blockCommit = $('block-commit');
const recoverTemplate = $('recover-ztp-template');
const uploadMethod = $('panosMethod');
const targetVersion = $('panosTarget');
const xmlFormat = $('mgtXmlFormat');
const vpnKey = $('vpnKey');
const vpnKeyStatus = $('vpnKeyStatus');
const params = new URLSearchParams(location.search);
const target = params.get('device');
const cacheRequested = params.get('source') === 'cache';
const CACHE_TARGET_MODEL = 'PA-440';
const clearConfigLabel = 'Clear config actief';
const buildCleanConfigLabel = 'Schone snapshot bouwen';
const verifyCleanConfigLabel = 'Blanco XML controleren';
const mgtAddress = mgtAddressFor(target);
const targetKnown = Boolean(mgtAddress);
const serialAvailable = SERIAL_WRITES_ENABLED && Boolean(navigator.serial) && isSecureContext;
const cacheDate = new Intl.DateTimeFormat('nl-BE', {dateStyle:'medium', timeStyle:'short', timeZone:'Europe/Brussels'});
const states = {
  closed: 'Niet verbonden', choosing: 'Poort kiezen', opening: 'Verbinden',
  open: 'Verbonden', closing: 'Poort vrijgeven', blocked: 'Poortstatus onbekend'
};
let session = null;
let consoleState = 'closed';
let transcript = new PANTranscript();
let enteringPassword = false;
let writingManually = false;
let operation = null;
let checkedDevice = null;
let ztpRestart = null;
const ztpLoginHint = 'Wacht tot de PA-440 opnieuw is opgestart. Verbind de console zo nodig opnieuw, meld je aan en start de upload opnieuw. De uploader controleert het serienummer en de ZTP-stand.';
let cachedSource = null;
let cancelCacheRequest = null;
let leaving = false;
let rackPanel = null;
let rackPromptRequested = false;
let mgtProfile = null;
let mgtXml = null;
let downloadingXml = false;
let vpnKeyState = null;
const mgtMode = () => !isPA220 && uploadMethod.value === 'mgt';
const convertXml = () => rackPanel?.panosXML101 && xmlFormat.value === 'pan101';
const selectedProfile = () => cachedSource?.profiles.find(profile => profile.id === targetVersion.value);
const managedUSB = profile => profile?.id === 'pan101' || profile?.id === 'pan102';

function managementBlock(profile) {
  if (!managedUSB(profile)) return '';
  if (cachedSource.verification !== 'verified') return 'Voor MGT en SNMPv3 is de actuele, geverifieerde Configcache nodig. Ververs de bron in GNS3.';
  if (!rackPanel?.readPanSNMP) return 'Het privéprofiel voor SNMPv3 ontbreekt. Ververs GNS3 en open Upload config opnieuw vanuit het rack.';
  if (!rackPanel?.recheckSource) return 'De actuele broncontrole ontbreekt. Open Upload config opnieuw vanuit het rack.';
  return profile.managementIssue || '';
}

if (mgtAddress) $('mgtOpen').href = `https://${mgtAddress}/`;
$('mgtLaptopAddress').textContent = `${MGT_LAPTOP_IP}/24`;

function status(message, phase = 'waiting', label = 'Wacht op console') {
  $('app').dataset.phase = phase;
  $('phase-badge').textContent = label;
  $('uploadStatus').textContent = message;
  $('uploadStatus').classList.toggle('error', phase === 'error' || phase === 'stopped');
}

function progress(count, total, finished = false) {
  const percent = total ? Math.min(finished ? 100 : 99, Math.floor(count / total * 100)) : 0;
  $('uploadProgress').value = percent;
  $('uploadValue').textContent = `${percent}%`;
}

function clearReview() {
  $('configPreview').textContent = '';
  $('configPreview').hidden = true;
  $('previewDetails').open = false;
  $('previewDetails').hidden = true;
  $('configCount').textContent = 'Nog geen opdrachten klaargezet.';
}

function showPrepared(profile) {
  const {commands, vpnGateway} = profile;
  const automatic = managedUSB(profile) && !managementBlock(profile);
  const count = commands.length + (vpnGateway ? 1 : 0) + (automatic ? 8 : 0);
  $('configCount').textContent = `${count} ${count === 1 ? 'opdracht' : 'opdrachten'} klaargezet.` +
    (vpnGateway ? ' Inclusief één VPN-opdracht die bij verzending wordt ingevuld.' : '') +
    (automatic ? ' De acht opdrachten voor MGT en SNMPv3 worden pas bij verzending toegevoegd.' : '');
  $('configPreview').textContent = commands.join('\n');
  $('configPreview').hidden = false;
  $('previewDetails').hidden = false;
  progress(0, count);
}

function showVPNKeyStatus(message = '') {
  vpnKeyStatus.textContent = message;
  vpnKeyStatus.hidden = !message;
}

function clearVPNKey() {
  vpnKeyState = null;
  vpnKey.value = '';
  showVPNKeyStatus();
}

async function prefillVPNKey() {
  const profile = selectedProfile();
  if (!profile?.vpnGateway || managementBlock(profile) || mgtMode() || leaving || vpnKeyState) return;
  if (!rackPanel?.readVPNKey) {
    vpnKeyState = {manual:true};
    showVPNKeyStatus(rackPanel ? 'Ververs GNS3 en open Upload config opnieuw voor automatisch ophalen.' : '');
    render();
    return;
  }
  const request = vpnKeyState = {};
  showVPNKeyStatus('VPN-sleutel ophalen…');
  render();
  const key = await rackPanel.readVPNKey(profile.vpnGateway, cachedSource.capturedAt).catch(() => null);
  if (vpnKeyState !== request) return;
  vpnKeyState = key ? {key} : {manual:true};
  showVPNKeyStatus(key ? '' : 'Vul de VPN-sleutel zelf in.');
  render();
}

vpnKey.oninput = () => showVPNKeyStatus();

function showCachedProfile() {
  const profile = selectedProfile();
  if (!profile) return;
  $('target-profile').textContent = `Doel ${displayedModel(profile)} met PAN-OS ${profile.train}`;
  const blocked = managementBlock(profile);
  const automatic = managedUSB(profile) && profile.commands?.length && !blocked;
  $('panosTargetNote').textContent = blocked || (automatic
    ? `USB stelt MGT ${mgtAddress}/24 automatisch in. ${profile.note}`
    : profile.note ?? '');
  $('panosTargetNote').hidden = !$('panosTargetNote').textContent;
  $('managementReview').hidden = !profile.commands?.length || Boolean(blocked);
  const steps = automatic ? [
    `Na activatie gebruikt ${target} het vaste adres ${mgtAddress}/24 op de beheerpoort. Controleer HTTPS via die poort.`,
    'Beide modellen gebruiken dezelfde Zabbix-gebruiker. De uploader haalt het privéprofiel van deze vestiging op bij verzending (SHA-256 en AES). Voor een bestaande gebruiker vraagt hij eerst bevestiging.',
    'Na een commit leest de uploader het beheeradres en het SNMPv3-profiel terug.',
    panMonitoringReview(target),
  ] : panManagementReview(profile.commands ?? [], target);
  $('managementSteps').replaceChildren(...steps.map(step => {
    const item = document.createElement('li');
    item.textContent = step;
    return item;
  }));
  if (profile.commands?.length) {
    showPrepared(profile);
    if (blocked) status(blocked, 'error', 'Upload geblokkeerd');
    else status('Bekijk de klaargezette regels en meld je aan op de USB-console.', 'ready', 'Regels klaargezet');
  } else {
    clearReview();
    progress(0, 0);
    status(`Voor PAN-OS ${profile.train} vraagt deze Configcache-kopie een nieuwe beoordeling.`, 'error', 'Vertaling ontbreekt');
  }
  if (consoleState === 'open' && !operation) showPromptHint();
  render();
  void prefillVPNKey();
}

function render() {
  const open = consoleState === 'open';
  const idle = !operation && !writingManually && !leaving;
  const manual = open && idle;
  const showInput = open && !operation && !transcript.more && !leaving;
  const follow = consoleScreen.scrollHeight - consoleScreen.scrollTop - consoleScreen.clientHeight < 30;
  const prompt = panPrompt(transcript.prompt);
  // Do not carry a pending password into an unrelated login or operational prompt.
  if (enteringPassword && !transcript.password && (transcript.login || prompt)) consoleInput.value = '';
  enteringPassword = transcript.password || (enteringPassword && !transcript.login && !prompt && consoleInput.value !== '');
  const freshPrompt = manual && Boolean(prompt) && !transcript.more && !enteringPassword && (!rackPanel || rackPromptRequested);
  const canRead = freshPrompt && (!rackPanel || rackPanel.allowsHostname(prompt.hostname));
  // Only inspection and confirmed local recovery may use another rack hostname.
  const canRecover = !downloadingXml && (canRead || (freshPrompt && rackPanel.hostnameState(prompt.hostname) === 'other'));
  const canCheck = canRead && prompt.mode === 'operational';
  const ztpBlocked = panZtpBlocksConfiguration(checkedDevice);
  const showMgt = mgtMode();
  const prepared = Boolean(selectedProfile()?.commands?.length);
  const vpnGateway = selectedProfile()?.vpnGateway;
  const manualVPNKey = Boolean(vpnGateway && vpnKeyState?.manual);
  const waitingForVPNKey = vpnGateway && !vpnKeyState?.key && !manualVPNKey;
  $('app').dataset.portState = consoleState;
  $('console-state').textContent = states[consoleState];
  $('console-mode').textContent = operation && open ? operation.label : open ? 'Handmatige invoer' : 'Inactief';
  $('console-connect').textContent = open ? 'Verbreken' : 'Verbinden';
  $('console-connect').disabled = leaving || !serialAvailable || operation !== null || writingManually ||
    (consoleState !== 'closed' && !open);
  $('baud').disabled = consoleState !== 'closed';
  const inputPrompt = transcript.inputPrompt || (enteringPassword ? 'Password:' : '');
  $('console-form').hidden = !showInput;
  $('console-prompt').hidden = !inputPrompt;
  $('console-prompt').textContent = inputPrompt || '—';
  consoleInput.placeholder = enteringPassword ? 'Wachtwoord' : 'Commando of reactie';
  consoleInput.disabled = !manual || transcript.more;
  $('console-enter').disabled = consoleInput.disabled;
  $('console-interrupt').disabled = !manual;
  const jobsCommand = `${prompt?.mode === 'configuration' ? 'run ' : ''}show jobs ${transcript.lastJobId ? `id ${transcript.lastJobId}` : 'all'}`;
  if (jobsShortcut.dataset.panCommand !== jobsCommand) {
    jobsShortcut.dataset.panCommand = jobsCommand;
    jobsShortcut.textContent = jobsCommand;
  }
  for (const button of consoleShortcuts) button.disabled = !canRead || (button !== jobsShortcut && prompt.mode !== button.dataset.panMode);
  blockCommit.disabled = !idle || (!open && consoleState !== 'closed');
  if (recoverTemplate) {
    $('recoverZtpTemplateOption').hidden = showMgt || !managedUSB(selectedProfile());
    recoverTemplate.disabled = !idle;
  }
  $('console-more').hidden = !manual || !transcript.more || transcript.mode === 'upload';
  $('checkDevice').hidden = showMgt;
  $('checkDevice').disabled = !canRecover || prompt.mode !== 'operational';
  $('clearConfig').disabled = !canRecover || ztpBlocked;
  $('buildCleanConfig').disabled = isPA220 || !canRecover || ztpBlocked;
  if ($('verifyCleanConfig')) $('verifyCleanConfig').disabled = !canRecover || ztpBlocked;
  const clearingConfig = [clearConfigLabel, buildCleanConfigLabel, verifyCleanConfigLabel].includes(operation?.label);
  $('clearConfigStop').hidden = !clearingConfig;
  $('physicalDevice').textContent = checkedDevice
    ? `${checkedDevice.hostname} · ${checkedDevice.model} · PAN-OS ${checkedDevice.version} · Serienummer ${checkedDevice.serial}` +
      (checkedDevice.ztp !== undefined ? ` · ZTP: ${checkedDevice.ztp || 'onbekend'}` : '')
    : 'Fysieke firewall nog niet gecontroleerd.';
  $('target-control').hidden = !cachedSource;
  targetVersion.disabled = !cachedSource || operation !== null || leaving;
  $('vpnKeyControl').hidden = !manualVPNKey;
  $('vpnKeyGateway').textContent = vpnGateway ?? '';
  vpnKey.disabled = !manualVPNKey || operation !== null || leaving;
  $('candidateUploadHelp').hidden = !prepared || selectedProfile().id === 'native';
  const upload = $('upload');
  const canRecoverZtp = !isPA220 && canDisablePANZtp(checkedDevice) && !ztpRestart;
  const uploadLabel = ztpRestart ? 'Upload hervatten' : canRecoverZtp ? 'ZTP uitschakelen en upload voorbereiden' :
    blockCommit.checked ? 'Naar candidate uploaden' : 'Uploaden en activeren';
  if (upload.textContent !== uploadLabel) upload.textContent = uploadLabel;
  upload.disabled = showMgt || !targetKnown || !canCheck || !prepared || (ztpBlocked && !canRecoverZtp && !ztpRestart) || Boolean(waitingForVPNKey || managementBlock(selectedProfile()));
  $('stop').hidden = operation === null || clearingConfig;
  $('stop').textContent = operation?.label === 'Toestel controleren' ? 'Controle stoppen' : 'Upload stoppen';
  $('panosMethodLabel').hidden = isPA220 || !targetKnown;
  uploadMethod.disabled = operation !== null || downloadingXml || leaving;
  $('serialIntro').hidden = showMgt;
  $('mgtIntro').hidden = !showMgt;
  $('phase-badge').hidden = showMgt;
  $('serialTransfer').hidden = showMgt;
  $('mgtTransfer').hidden = !showMgt;
  $('mgtCheck').disabled = !targetKnown || !showMgt || !canRead || downloadingXml;
  $('mgtStage').disabled = !showMgt || !canRead || !mgtProfile?.commands.length;
  $('mgtStop').hidden = operation === null || clearingConfig;
  $('mgtChanges').hidden = !mgtProfile?.commands.length;
  $('mgtNetwork').hidden = !mgtProfile?.ready;
  $('mgtOpen').hidden = !mgtProfile?.ready || mgtProfile.link !== 'up' || operation !== null;
  $('mgtXmlFormatLabel').hidden = !rackPanel?.panosXML101;
  xmlFormat.disabled = downloadingXml || operation !== null || leaving;
  $('mgtDownload').disabled = !showMgt || !rackPanel?.downloadPanosXML || downloadingXml || operation !== null || leaving;

  const serialStep = operation?.label === 'Upload actief' || $('app').dataset.phase === 'done' ? 'upload' :
    !open ? 'connect' : cachedSource && canCheck && prepared ? 'upload' : !checkedDevice ? 'check' : !prepared ? 'prepare' : 'upload';
  const step = showMgt ? (!mgtXml?.metadata ? 'connect' : mgtXml.metadata.sourceVersion ? 'upload' : !mgtProfile ? 'check' :
    $('mgtImportHelp').hidden ? 'prepare' : 'upload') : serialStep;
  $('step-connect').textContent = showMgt ? 'XML downloaden' : 'Verbinden';
  $('step-check').textContent = showMgt ? 'MGT controleren' : 'Toestel controleren';
  $('step-prepare').textContent = showMgt ? 'XML vergelijken' : 'Regels bekijken';
  $('step-upload').textContent = showMgt ? 'Openen via MGT' : 'Uploaden';
  for (const key of ['connect', 'check', 'prepare', 'upload']) {
    if (key === step) $(`step-${key}`).setAttribute('aria-current', 'step');
    else $(`step-${key}`).removeAttribute('aria-current');
  }

  let output = transcript.text;
  const lastBreak = output.lastIndexOf('\n');
  if (showInput && inputPrompt && output.slice(lastBreak + 1).trim() === inputPrompt) {
    output = output.slice(0, Math.max(0, lastBreak));
  }
  if (consoleOutput.textContent !== output) {
    consoleOutput.textContent = output;
  }
  if (follow) consoleScreen.scrollTop = consoleScreen.scrollHeight;
  rackPanel?.update();
}

function consoleMessage(message) {
  const element = $('console-message');
  if (element.textContent !== message) element.textContent = message;
}

function mgtMessage(message, error = false) {
  const readout = $('mgtReadout');
  readout.textContent = message;
  readout.classList.toggle('error', error);
}

function reviewMgtXml() {
  const result = $('mgtXmlStatus');
  const check = $('mgtXmlCheck');
  const metadata = mgtXml?.metadata;
  const errors = {
    cache_updating: 'Configcache haalt een nieuwere kopie op. Probeer straks opnieuw.',
    cache_empty: 'Configcache heeft nog geen opgeslagen XML voor dit toestel.',
    access_denied: 'Meld je opnieuw aan bij GNS3 om XML te downloaden.',
    invalid_token: 'Meld je opnieuw aan bij GNS3 om XML te downloaden.',
    xml_invalid: 'Configcache gaf geen geldige PAN-OS-configuratie-XML.',
    xml_device_mismatch: 'De XML bevat de naam van een andere firewall.',
    xml_target_invalid: 'De PA-440 leverde geen bruikbare actieve PAN-OS 10.1-configuratie met lokale beheeraccounts.',
    xml_target_offline: 'Verbind de USB-console van de PA-440 en meld je aan. De download leest de actieve beheerinstellingen uit.',
    xml_source_changed: 'De cachekopie is gewijzigd. Open Upload config opnieuw om de nieuwste kopie te beoordelen.',
    xml_source_review: 'Voor deze kopie is eerst een nieuwe controle van de PAN-OS 10.1-vertaling nodig.',
    xml_source_version: 'Deze omzetting verwacht een Configcache-kopie uit PAN-OS 11.2.',
    xml_placeholders: 'De bron-XML bevat afgeschermde of oningevulde waarden.',
    xml_incompatible: 'De cachekopie bevat poorten of een IPsec-modus buiten dit PA-440-profiel.',
    xml_secret_format: 'De bron bevat sleutelvelden waarvan het versleutelingsformaat voor deze omzetting onbevestigd is.',
    xml_mixed_keys: 'De PA-440 heeft bestaande versleutelde velden. Controleer de master keys voordat je beide configuraties combineert.',
    timeout: 'GNS3 antwoordde niet op tijd. Probeer opnieuw.',
  };
  result.classList.toggle('error', Boolean(mgtXml?.error));
  check.hidden = !metadata;
  check.classList.remove('error');
  $('mgtImportHelp').hidden = true;
  showCacheVerification($('mgtXmlVerification'), metadata?.verification, Boolean(metadata));
  if (!metadata) {
    let message = rackPanel?.downloadPanosXML ? 'De laatst bewaarde XML blijft lokaal op je computer.' :
      'Open Upload config opnieuw vanuit GNS3 voor de XML-download.';
    if (downloadingXml) message = convertXml() ? 'Actieve PA-440-configuratie uitlezen en XML omzetten…' : 'XML ophalen uit Configcache…';
    else if (mgtXml?.message) message = mgtXml.message;
    else if (mgtXml?.error) message = Object.hasOwn(errors, mgtXml.error) ? errors[mgtXml.error] :
      'De XML kon niet worden gedownload. Open Upload config opnieuw vanuit GNS3.';
    else if (convertXml()) message = 'De download zet de cachekopie om met de actieve 10.1-configuratie van de PA-440 via USB.';
    result.textContent = message;
    return;
  }
  result.textContent = `XML voor ${target} gedownload · XML-schema ${metadata.version} · ${cacheDate.format(new Date(metadata.capturedAt))}.`;
  if (metadata.sourceVersion) {
    result.textContent = `XML voor ${target} gedownload · PAN-OS ${metadata.sourceVersion} → ${metadata.version} · ${cacheDate.format(new Date(metadata.capturedAt))}.`;
    check.textContent = 'De XML gebruikt de beheerpoortinstellingen en lokale accounts van de PA-440.' +
      (metadata.standardMgt ? '' : ' Gebruik het huidige beheeradres van je PA-440.') +
      (metadata.protectedCredentials ? ' PAN-OS kan bij het laden om de master key van de bron vragen voor VPN en SNMPv3.' : '');
    $('mgtImportHelp').hidden = false;
    return;
  }
  const physical = mgtProfile?.device.version;
  if (metadata.placeholders) {
    check.textContent = 'De XML bevat afgeschermde of oningevulde waarden. Vul die vóór import in.';
  } else if (physical && panosTrain(physical) !== panosTrain(metadata.version)) {
    check.textContent = `Versieverschil. XML-schema ${metadata.version}. De PA-440 draait PAN-OS ${physical}. Gebruik een doel-XML voor ${panosTrain(physical)}.`;
  } else if (!metadata.standardMgt) {
    check.textContent = 'De XML bevat afwijkende MGT-instellingen. Controleer het beheeradres en HTTPS vóór import.';
  } else if (!physical) {
    check.textContent = 'XML-structuur en toestelnaam gecontroleerd. Controleer MGT via USB om firmware te vergelijken.';
    return;
  } else if (!mgtProfile.ready) {
    check.textContent = 'De PAN-OS-reeks komt overeen. Rond de MGT-voorbereiding op de PA-440 af.';
    return;
  } else {
    check.textContent = 'De PAN-OS-reeks en de standaard MGT-instellingen komen overeen. Valideer de XML in PAN-OS.';
    $('mgtImportHelp').hidden = false;
    return;
  }
  check.classList.add('error');
}

function setMgtProfile(profile, message, error = false) {
  mgtProfile = profile;
  $('mgtPlan').textContent = profile?.commands.join('\n') ?? '';
  mgtMessage(message, error);
  reviewMgtXml();
}

function invalidateMgtProfile() {
  if (!mgtProfile) return;
  setMgtProfile(null, 'Controleer MGT opnieuw via de USB-console.');
}

function showPromptHint() {
  const prompt = panPrompt(transcript.prompt);
  if (transcript.login) consoleMessage('Typ de gebruikersnaam in de console en druk op Enter.');
  else if (transcript.password || (enteringPassword && !prompt)) consoleMessage('Typ het wachtwoord in de console en druk op Enter.');
  else if (transcript.more) consoleMessage(transcript.mode === 'upload'
    ? 'Gebruik Ctrl+C om terug te keren naar de prompt.'
    : 'Klik op Volgende pagina of onderbreek de uitvoer.');
  else if (rackPanel && !rackPromptRequested) {
    consoleMessage('Controleer de consolekabel en druk op Enter voor de toestelprompt.');
  } else if (ztpRestart) {
    consoleMessage(ztpLoginHint);
  } else if (panZtpBlocksConfiguration(checkedDevice)) {
    consoleMessage(canDisablePANZtp(checkedDevice) ? `${PAN_ZTP_GUIDANCE} De uploadknop kan dit na je bevestiging afhandelen.` : PAN_ZTP_GUIDANCE);
  } else if (rackPanel?.hostnameState(prompt?.hostname) === 'other') {
    const exit = prompt.mode === 'configuration' ? ' Bij herstel verlaat de uploader eerst de configuratiemodus.' : '';
    consoleMessage(`De console meldt ${prompt.hostname}. Je koos ${target}. De profielupload is geblokkeerd. Je kunt wel de aangesloten firewall herstellen met Clear config.${exit}`);
  } else if (mgtMode() && transcript.prompt) {
    consoleMessage('De toestelprompt is klaar. Klik op MGT controleren via USB.');
  } else if (prompt?.mode === 'configuration') {
    consoleMessage('Je staat in de configuratiemodus. Gebruik exit voor een nieuwe toestelcontrole. Bij herstel doet de uploader dit zelf.');
  } else if (transcript.prompt && selectedProfile()?.commands?.length) {
    consoleMessage('De operationele prompt is klaar. De identiteit en candidate worden bij de upload gecontroleerd.');
  } else if (transcript.prompt) consoleMessage(checkedDevice
    ? 'De fysieke identiteit is gecontroleerd. Bekijk de regels en de fysieke gegevens voor je uploadt.'
    : 'De operationele prompt is klaar. Klik op Toestel controleren.');
  else consoleMessage('Druk op Enter om de prompt op te vragen.');
}

function finishClose(owned, result, message) {
  if (session !== owned || leaving) return;
  consoleState = result.complete ? 'closed' : result.pending ? 'closing' : 'blocked';
  if (result.complete) session = null;
  const explanation = result.complete ? '' : result.pending
    ? ' De COM-poort wordt nog vrijgegeven.'
    : ' De COM-poort kon niet aantoonbaar worden gesloten. Controleer de kabel en sluit dit venster.';
  consoleMessage(message + explanation);
  render();
}

async function closeConsole(owned, message) {
  if (session !== owned || ['closing', 'blocked'].includes(consoleState)) return;
  consoleState = 'closing';
  checkedDevice = null;
  invalidateMgtProfile();
  consoleInput.value = '';
  enteringPassword = false;
  render();
  const result = await owned.close();
  finishClose(owned, result, message);
  if (result.pending) void owned.closed.then(late => finishClose(owned, late, message));
}

function consoleEvents(owner) {
  return {
    onData(value) {
      if (session !== owner() || leaving || !['opening', 'open'].includes(consoleState)) return;
      transcript.feed(value);
      const prompt = panPrompt(transcript.prompt);
      if (checkedDevice && (transcript.login || transcript.password ||
        (prompt && checkedDevice.hostname.toLowerCase() !== prompt.hostname.toLowerCase()))) checkedDevice = null;
      if (mgtProfile && (transcript.login || transcript.password ||
        (prompt && mgtProfile.device.hostname.toLowerCase() !== prompt.hostname.toLowerCase()))) invalidateMgtProfile();
      if (consoleState === 'open' && !operation) showPromptHint();
      render();
    },
    onDisconnect(error) {
      const owned = owner();
      if (session === owned && !leaving) void closeConsole(owned, serialErrorMessage(error));
    }
  };
}

$('console-connect').onclick = async event => {
  if (!event.isTrusted || $('console-connect').disabled) return;
  if (consoleState === 'open') {
    await closeConsole(session, 'Consoleverbinding verbroken.');
    return;
  }

  const baudRate = Number($('baud').value);
  consoleState = 'choosing';
  consoleMessage('Kies de USB-consolepoort van je fysieke firewall.');
  render();
  let owned;
  try {
    const port = await (rackPanel ? rackPanel.requestPort() : navigator.serial.requestPort());
    if (leaving) return;
    transcript = new PANTranscript();
    enteringPassword = false;
    rackPromptRequested = false;
    const callbacks = consoleEvents(() => owned);
    owned = rackPanel ? rackPanel.createSession(port, baudRate, callbacks) : new SerialSession(port, callbacks);
    session = owned;
    consoleState = 'opening';
    consoleMessage('USB-console openen…');
    render();
    await owned.open({ baudRate, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
    if (session !== owned || consoleState !== 'opening' || leaving) return;
    consoleState = 'open';
    showPromptHint();
    render();
    consoleInput.focus();
  } catch (error) {
    if (leaving) return;
    const message = serialErrorMessage(error);
    if (owned) await closeConsole(owned, message);
    else {
      consoleState = 'closed';
      consoleMessage(message);
      render();
    }
  }
};

function recordConsoleWrite(command, options) {
  // A deliberate manual diff remains useful for reviewing an interrupted upload.
  const manualDiff = !operation && /^(?:run +)?show +config +diff$/i.test(command.trim());
  if (options?.sensitive || (!manualDiff && isPrivatePANCommand(command))) {
    // A nonempty command would still be written by the transcript's echo callback.
    transcript.prepareCommand('', {sensitive:true});
    return;
  }
  const record = transcript.prepareCommand(command, options);
  if (!record) return;
  return () => {
    record();
    render();
  };
}

async function writeManual(value, input = '', password = false) {
  if (consoleState !== 'open' || operation || writingManually || leaving || !session) return;
  const owned = session;
  writingManually = true;
  if (rackPanel && value.endsWith('\r')) rackPromptRequested = true;
  if (input !== '') {
    checkedDevice = null;
    invalidateMgtProfile();
  }
  const isCommand = !password && Boolean(transcript.prompt);
  transcript.beginInput(input, { password });
  const onWritten = isCommand ? recordConsoleWrite(input) : undefined;
  consoleInput.value = '';
  render();
  try {
    await owned.sendInput(value, {onWritten});
  } catch (error) {
    if (consoleState === 'open') await closeConsole(owned, serialErrorMessage(error));
  } finally {
    writingManually = false;
    if (!leaving && session === owned && consoleState === 'open') {
      if (transcript.prompt || transcript.password || transcript.more || transcript.login) showPromptHint();
      else consoleMessage('Wachten op antwoord van de fysieke console.');
    }
    render();
    if (!consoleInput.disabled) consoleInput.focus();
  }
}

function submitManual() {
  if (consoleInput.disabled) return;
  const input = consoleInput.value;
  if (!transcript.login && !enteringPassword && /^(?:run +)?show +config +diff$/i.test(input.trim()) &&
      !window.confirm('Een handmatige vergelijking kan gevoelige configuratie tonen. Wil je de verschillen in de console bekijken?')) return;
  if (targetKnown && !transcript.login && !enteringPassword && /^set\s/i.test(input.trim())) {
    const issue = panSiteIssue([input.trim().replace(/\t/g, ' ')], target, {singleLine:true});
    if (issue) {
      consoleMessage('SET-regel geblokkeerd. ' + issue);
      return;
    }
  }
  if (blockCommit.checked && !transcript.login && !enteringPassword) {
    if (isPANCommitCommand(input)) {
      consoleInput.value = '';
      consoleMessage('Commit geblokkeerd. Schakel Commit blokkeren uit om handmatig te committen.');
      consoleInput.focus();
      return;
    }
    if (/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(input)) {
      consoleMessage('Verwijder de stuurtekens uit de console-invoer.');
      return;
    }
  }
  void writeManual(input + '\r', input, enteringPassword);
}

$('console-form').onsubmit = event => event.preventDefault();
consoleScreen.addEventListener('click', event => {
  if (consoleInput.disabled || event.target === consoleInput || window.getSelection()?.isCollapsed === false) return;
  consoleInput.focus();
});
$('console-enter').onclick = event => {
  if (event.isTrusted) submitManual();
};
$('console-more').onclick = event => {
  if (event.isTrusted && transcript.more) void writeManual(' ');
};
$('console-interrupt').onclick = event => {
  if (event.isTrusted) void writeManual('\x03');
};
panosCommands.onclick = event => {
  const button = event.target.closest('button[data-pan-command]');
  if (!event.isTrusted || !button || button.disabled) return;
  consoleInput.value = button.dataset.panCommand;
  submitManual();
};
blockCommit.addEventListener('change', render);
consoleInput.onkeydown = event => {
  if (!event.isTrusted || event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    submitManual();
  } else if (event.ctrlKey && !event.altKey && !event.metaKey &&
    event.key.toLowerCase() === 'c' && consoleInput.selectionStart === consoleInput.selectionEnd) {
    event.preventDefault();
    void writeManual('\x03');
  }
};

targetVersion.onchange = () => {
  clearVPNKey();
  if (!targetVersion.disabled && !leaving) showCachedProfile();
};

async function runConsole(label, action, {deferTranscript = false} = {}) {
  const owned = session;
  const prompt = transcript.prompt;
  const controller = new AbortController();
  operation = { controller, label };
  let transcriptStarted = !deferTranscript;
  if (transcriptStarted) transcript.beginUpload();
  consoleInput.value = '';
  consoleMessage('Handmatige invoer komt terug zodra deze consolebewerking klaar is.');
  render();
  try {
    const exchange = (command, options) => {
      if (!transcriptStarted) {
        transcript.beginUpload();
        transcriptStarted = true;
      }
      return owned.exchange(command, {
        ...options,
        onWritten: recordConsoleWrite(command, {sensitive:Boolean(options?.sensitive) ||
          /^(?:run )?(?:validate|commit|show jobs)(?: |$)/i.test(command)}),
      });
    };
    const sendInput = async value => {
      if (controller.signal.aborted || leaving || session !== owned || consoleState !== 'open') {
        throw Object.assign(Error('De consoleverbinding is onderbroken.'), {code:'PAN_ZTP'});
      }
      transcript.beginInput(value.trim());
      await owned.sendInput(value);
    };
    await action(exchange, controller.signal, prompt, sendInput);
  } finally {
    if (transcriptStarted) transcript.endUpload();
    operation = null;
    if (leaving) return;
    if (consoleState === 'open') showPromptHint();
    render();
    if (!consoleInput.disabled) consoleInput.focus();
  }
}

function jobMessage(label, job, fallback) {
  if (!job) return fallback;
  const minutes = Math.floor(job.elapsedSeconds / 60);
  const seconds = job.elapsedSeconds % 60;
  return `${label} ${job.id} · ${job.status}/${job.result} · ${minutes}m ${seconds}s`;
}

function operationError(error) {
  const message = typeof error?.code === 'string' && error.code.startsWith('PAN_')
    ? error.message : 'De consolebewerking is onderbroken.';
  if (error?.code === 'PAN_PAGER') return `${message} Gebruik Ctrl+C om terug te keren naar de prompt.`;
  return message;
}

uploadMethod.onchange = () => {
  if (uploadMethod.disabled) return;
  if (consoleState === 'open') showPromptHint();
  render();
  if (mgtMode()) clearVPNKey();
  else void prefillVPNKey();
};

xmlFormat.onchange = () => {
  mgtXml = null;
  reviewMgtXml();
  render();
};

$('mgtDownload').onclick = async event => {
  if (!event.isTrusted || $('mgtDownload').disabled) return;
  const converting = Boolean(convertXml());
  if (converting && ($('mgtCheck').disabled || !cachedSource?.profiles.find(profile => profile.id === 'pan101')?.commands?.length)) {
    mgtXml = {error:$('mgtCheck').disabled ? 'xml_target_offline' : 'xml_source_review'};
    reviewMgtXml();
    return;
  }
  downloadingXml = true;
  mgtXml = null;
  reviewMgtXml();
  render();
  try {
    let response;
    if (converting) {
      let basis;
      await runConsole('PA-440 XML uitlezen', async (exchange, signal, prompt) => {
        const {device, xml} = await readPA440RunningXML(exchange, prompt, {signal});
        if (leaving || signal.aborted || consoleState !== 'open') return;
        if (!rackPanel.allowsHostname(device.hostname)) {
          response = {error:'xml_target_invalid'};
          return;
        }
        checkedDevice = device;
        basis = {xml, version:device.version, hostname:device.hostname, capturedAt:cachedSource.capturedAt};
      });
      if (basis && !leaving) response = await rackPanel.downloadPanosXML(basis);
    } else {
      response = await rackPanel.downloadPanosXML();
    }
    if (leaving) return;
    const {metadata, error} = response ?? {};
    const valid = metadata && panosTrain(metadata.version) && typeof metadata.capturedAt === 'string' &&
      Number.isFinite(Date.parse(metadata.capturedAt)) && typeof metadata.standardMgt === 'boolean' &&
      typeof metadata.placeholders === 'boolean' &&
      (!converting || (panosTrain(metadata.version) === '10.1' && panosTrain(metadata.sourceVersion) === '11.2' &&
        typeof metadata.protectedCredentials === 'boolean'));
    mgtXml = valid ? {metadata} : {error:error ?? 'cache_failed'};
  } catch (error) {
    if (!leaving) mgtXml = {error:'cache_failed', message:converting ? operationError(error) : undefined};
  } finally {
    if (!leaving) {
      downloadingXml = false;
      reviewMgtXml();
      render();
    }
  }
};

$('mgtCheck').onclick = event => {
  if (!event.isTrusted || $('mgtCheck').disabled) return;
  setMgtProfile(null, 'Fysieke PA-440 en actieve beheerpoort uitlezen…');
  void runConsole('MGT controleren', async (exchange, signal, prompt) => {
    try {
      const profile = readMGTProfile(await inspectPANManagement(exchange, prompt, {signal}), target);
      if (leaving || signal.aborted || consoleState !== 'open') return;
      checkedDevice = profile.device;
      const ip = profile.ip ? `MGT ${profile.ip}${profile.mask === '255.255.255.0' ? '/24' : ''}` : 'MGT zonder IPv4-adres';
      const link = profile.link === 'up' ? 'actief' : 'down';
      const details = `${ip} · Ethernet-link ${link} · HTTPS ${profile.https ? 'aan' : 'uit'}`;
      const suffix = profile.laptopAllowed ? '' : ` Het laptopadres ${MGT_LAPTOP_IP} valt buiten de toegelaten beheeradressen.`;
      setMgtProfile(profile, details + suffix, !profile.laptopAllowed);
    } catch (error) {
      if (!leaving) mgtMessage(signal.aborted ? 'MGT-controle gestopt.' : operationError(error), true);
    }
  });
};

$('mgtStage').onclick = event => {
  if (!event.isTrusted || $('mgtStage').disabled || !mgtProfile?.commands.length) return;
  const reviewed = mgtProfile;
  setMgtProfile(null, 'Standaard MGT klaarzetten in de candidate…');
  void runConsole('MGT klaarzetten', async (exchange, signal, prompt) => {
    try {
      const current = readMGTProfile(await inspectPANManagement(exchange, prompt, {signal}), target);
      if (current.device.serial !== reviewed.device.serial || current.device.hostname !== reviewed.device.hostname ||
          current.device.version !== reviewed.device.version || current.commands.join('\n') !== reviewed.commands.join('\n')) {
        mgtMessage('De firewall of de MGT-instellingen zijn gewijzigd. Controleer MGT opnieuw.', true);
        return;
      }
      const {validated} = await stagePAN(reviewed.commands, exchange, {
        expectedDevice:reviewed.device, requiredModel:CACHE_TARGET_MODEL, requiredTrain:panosTrain(reviewed.device.version), signal,
        validateAfterStage:true,
        onValidation: job => { if (!leaving) mgtMessage(jobMessage('Validatiejob', job, 'De PA-440 valideert de MGT-instellingen…')); },
      });
      if (!leaving) mgtMessage(validated
        ? 'MGT staat klaar in de candidate en is gevalideerd. Activeer de instellingen met een handmatige commit en controleer MGT opnieuw.'
        : 'De candidate komt al overeen met de actieve configuratie. Controleer MGT opnieuw.');
    } catch (error) {
      if (!leaving) mgtMessage(signal.aborted ? 'MGT-bewerking gestopt.' : operationError(error), true);
    }
  });
};

$('checkDevice').onclick = event => {
  if (!event.isTrusted || $('checkDevice').disabled) return;
  checkedDevice = null;
  if (targetKnown) status('Fysieke firewall uitlezen…', 'checking', 'Toestel controleren');
  void runConsole('Toestel controleren', async (exchange, signal, prompt) => {
    try {
      await preparePANConsole(exchange, prompt, {signal});
      const identity = await identifyPAN(exchange, {signal, identityPrompt:isPA220 ? prompt : undefined});
      if (leaving || signal.aborted || consoleState !== 'open') return;
      checkedDevice = identity;
      if (targetKnown) {
        if (panZtpBlocksConfiguration(identity)) status(canDisablePANZtp(identity) && !ztpRestart
          ? `${PAN_ZTP_GUIDANCE} Klik op de uploadknop om dit automatisch af te handelen.` : PAN_ZTP_GUIDANCE, 'error', 'ZTP actief');
        else status('Vergelijk de fysieke gegevens met het gekozen GNS3-toestel.', 'ready', 'Toestel gecontroleerd');
      }
    } catch (error) {
      if (leaving || !targetKnown) return;
      if (signal.aborted) status('Toestelcontrole gestopt.', 'stopped', 'Gestopt');
      else status(operationError(error), 'error', 'Controle onderbroken');
    }
  });
};

function confirmClearConfig(device, signal, build) {
  const dialog = $('clearConfigConfirm');
  const warning = $('clearConfigWarning');
  warning.hidden = !rackPanel || rackPanel.hostnameState(device.hostname) === 'selected';
  warning.textContent = warning.hidden ? '' :
    `Je koos ${target} in het rack. Je herstelt de aangesloten firewall ${device.hostname}. Controleer het serienummer op het toestel.`;
  $('clearConfigTarget').textContent = `${device.hostname} · ${device.model} · PAN-OS ${device.version} · Serienummer ${device.serial}`;
  $('clearConfigTitle').textContent = build ? 'Blanco XML maken en activeren?' : 'Clear config uitvoeren?';
  $('clearConfigEffect').textContent = build
    ? `Dit maakt of overschrijft ${PAN_CLEAN_SNAPSHOT}.xml met een schone beheerbasis en stelt het ingevulde admin-wachtwoord in. De beheerpoort krijgt 192.168.1.1 en het netwerkverkeer kan worden onderbroken. Je geeft deze wachtwoordwijziging en commit vrij.`
    : `Dit laadt ${PAN_CLEAN_SNAPSHOT} en laat PAN-OS de configuratie in één commit valideren en activeren. De actieve configuratie wordt vervangen en netwerkverkeer kan worden onderbroken. Je geeft deze commit eenmalig vrij.`;
  $('clearConfigSubmit').textContent = build ? 'Bouwen en activeren' : 'Laden en activeren';
  const bannerField = $('cleanBannerField');
  const bannerPassword = $('cleanBannerPassword');
  const passwordConfirm = $('cleanBannerPasswordConfirm');
  if (bannerPassword) {
    bannerField.hidden = !build;
    bannerPassword.disabled = !build;
    bannerPassword.required = build;
    bannerPassword.value = '';
    passwordConfirm.disabled = !build;
    passwordConfirm.required = build;
    passwordConfirm.value = '';
    passwordConfirm.setCustomValidity('');
    const checkMatching = () => passwordConfirm.setCustomValidity(
      passwordConfirm.value === bannerPassword.value ? '' : 'De twee wachtwoorden komen niet overeen.');
    bannerPassword.oninput = checkMatching;
    passwordConfirm.oninput = checkMatching;
  }
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => {
    const cancel = () => dialog.close('cancel');
    signal.addEventListener('abort', cancel, {once:true});
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', cancel);
      const confirmation = dialog.returnValue === 'clear' && !signal.aborted &&
        (!build || (bannerPassword.value && bannerPassword.value === passwordConfirm.value))
        ? {labAdminPassword:build ? bannerPassword?.value : undefined} : null;
      if (bannerPassword) {
        bannerPassword.value = '';
        passwordConfirm.value = '';
        passwordConfirm.setCustomValidity('');
      }
      resolve(confirmation);
    }, {once:true});
  });
}

function runCleanConfig(event, build) {
  const button = $(build ? 'buildCleanConfig' : 'clearConfig');
  if (!event.isTrusted || button.disabled) return;
  const requestedTemplateRecovery = Boolean(build && recoverTemplate?.checked);
  const message = (text, error = false) => {
    $('clearConfigStatus').textContent = text;
    $('clearConfigStatus').classList.toggle('error', error);
  };
  message('Fysieke firewall uitlezen…');
  void runConsole(build ? buildCleanConfigLabel : clearConfigLabel, async (exchange, signal, prompt) => {
    let confirmed = false;
    let committing = false;
    let changingPassword = false;
    try {
      const {device:expectedDevice, prompt:operational} = await inspectPANConsole(exchange, prompt, {model:uploaderModel, signal});
      const identityPrompt = isPA220 ? operational.text : undefined;
      if (leaving || signal.aborted || consoleState !== 'open') return;
      if (rackPanel?.hostnameState(expectedDevice.hostname) === 'missing') {
        throw Object.assign(Error('Controleer de rackkeuze en vraag opnieuw de toestelprompt op.'), {code:'PAN_IDENTITY'});
      }
      checkedDevice = expectedDevice;
      if (panZtpBlocksConfiguration(expectedDevice)) throw Object.assign(Error(PAN_ZTP_GUIDANCE), {code:'PAN_ZTP'});
      const confirmation = await confirmClearConfig(expectedDevice, signal, build);
      confirmed = Boolean(confirmation);
      if (!confirmed) {
        if (!leaving) message(build ? 'Bouwen geannuleerd.' : 'Clear config geannuleerd.');
        return;
      }
      const onStage = (stage, job) => {
        if (stage === 'template-recovery') {
          message('Achtergebleven ZTP-template en gedeeld beleid herstellen…');
          invalidateMgtProfile();
        } else if (stage === 'load' || stage === 'build') {
          message(build ? 'Schone kandidaat opbouwen…' : `${PAN_CLEAN_SNAPSHOT} laden…`);
          progress(0, 0);
          status('De kandidaat wordt vervangen.', 'waiting', build ? buildCleanConfigLabel : 'Clear config');
          invalidateMgtProfile();
        } else if (stage === 'password') {
          changingPassword = true;
          message('Het nieuwe admin-wachtwoord instellen en controleren…');
        } else if (stage === 'password-verify') {
          message(`Commitjob ${job.id} is geslaagd. Opgeslagen admin-wachtwoord controleren…`);
        } else if (stage === 'validate') {
          message(jobMessage('Validatiejob', job, 'PAN-OS valideert de schone kandidaat…'));
        } else if (stage === 'save') {
          message('Gevalideerde snapshot opslaan op het toestel…');
        } else {
          committing = true;
          checkedDevice = null;
          message(jobMessage('Commitjob', job, build ? 'Validatie geslaagd. Wachten op het resultaat van de commitjob…' : 'PAN-OS valideert en activeert de snapshot in één commit…'));
        }
      };
      const options = {expectedDevice, identityPrompt, signal, onStage, labAdminPassword:confirmation.labAdminPassword, canCommit:() => confirmed && !signal.aborted};
      let result;
      if (build) {
        const buildSnapshot = recoverZtpTemplate => buildPANCleanConfig(exchange, {
          ...options, recoverZtpTemplate,
          confirmTemplateRecovery:({device, dirty}) => !signal.aborted && !leaving && window.confirm(
            `ZTP-template herstellen op ${device.hostname} · ${device.model} · Serienummer ${device.serial}?\n\n` +
            'Hierbij worden achtergebleven Panorama-templates en gedeelde beleidsinstellingen verwijderd. Bevestig dat deze firewall uitsluitend lokaal wordt beheerd.' +
            (dirty ? ' De openstaande kandidaatwijzigingen worden vervangen door de actieve configuratie.' : '') +
            ' Daarna wordt de blanco XML opgebouwd, gevalideerd, opgeslagen en met één commit force geactiveerd.'),
        });
        try {
          result = await buildSnapshot(requestedTemplateRecovery);
        } catch (error) {
          // Only repeat the build before any account change, save or commit and
          // when the original operational prompt is still confirmed.
          if (error?.code !== 'PAN_TEMPLATE' || requestedTemplateRecovery || changingPassword || committing ||
              !/^disabled$/i.test(expectedDevice.ztp ?? '') || signal.aborted || leaving ||
              consoleState !== 'open' || transcript.prompt !== operational.text) throw error;
          if (recoverTemplate) recoverTemplate.checked = true;
          message('Templateconflict aangetroffen. Controleert de firewall voor lokaal ZTP-templateherstel…');
          result = await buildSnapshot(true);
        }
        if (recoverTemplate) recoverTemplate.checked = false;
      } else result = await clearPANConfig(exchange, options);
      const {name = PAN_CLEAN_SNAPSHOT, jobId, operationalPrompt} = result;
      if (leaving) return;
      if (operationalPrompt) {
        transcript.uploadIdentity = panPrompt(operationalPrompt);
        transcript.observe(transcript.currentLine());
      }
      message(jobId ? `${name} is actief. Commitjob ${jobId} is geslaagd.${build ? ' Het nieuwe admin-wachtwoord is bevestigd in de opgeslagen configuratie.' : ''}` : `${name} was al actief.`);
      status('Je kunt nu een configuratie klaarzetten voor upload.', 'ready', 'Schone configuratie actief');
    } catch (error) {
      if (leaving) return;
      if (build && error?.operationalPrompt && panPrompt(transcript.currentLine())?.text === error.operationalPrompt) {
        transcript.uploadIdentity = panPrompt(error.operationalPrompt);
        transcript.observe(transcript.currentLine());
      }
      const text = signal.aborted ? (build ? 'Bouwen gestopt.' : 'Clear config gestopt.') : operationError(error);
      if (build && error?.commitEvidence?.jobId) {
        const {name, jobId} = error.commitEvidence;
        message(`${name} is opgeslagen. Commitjob ${jobId} is geslaagd. Nacontrole onderbroken. ${text} Verbind de console opnieuw indien nodig en kies Controleer blanco XML.`, true);
        status('De commit is geslaagd. De actieve blanco configuratie moet nog worden teruggelezen.', 'error', 'Nacontrole onderbroken');
        return;
      }
      if (error?.code === 'PAN_TEMPLATE' && recoverTemplate) recoverTemplate.checked = true;
      const guidance = committing && error?.code !== 'PAN_COMMIT' ? ' Controleer de commitstatus op de firewall.' : '';
      const passwordGuidance = changingPassword ? ' Het nieuwe wachtwoord kan al actief zijn. Controleer het toestel voordat je uitlogt.' : '';
      message(text + guidance + passwordGuidance, true);
    }
  });
}

$('clearConfig').onclick = event => runCleanConfig(event, false);
$('buildCleanConfig').onclick = event => runCleanConfig(event, true);
if ($('verifyCleanConfig')) $('verifyCleanConfig').onclick = event => {
  if (!event.isTrusted || $('verifyCleanConfig').disabled) return;
  const message = (text, error = false) => {
    $('clearConfigStatus').textContent = text;
    $('clearConfigStatus').classList.toggle('error', error);
  };
  message('Opgeslagen en actieve blanco configuratie uitlezen…');
  void runConsole(verifyCleanConfigLabel, async (exchange, signal, prompt) => {
    try {
      const {name, device, operationalPrompt} = await verifyPANCleanSnapshot(exchange, prompt, {signal});
      if (leaving || signal.aborted) return;
      checkedDevice = device;
      transcript.uploadIdentity = panPrompt(operationalPrompt);
      transcript.observe(transcript.currentLine());
      message(`${name} is opgeslagen en actief. De blanco configuratie, loginbanner en het admin-account komen overeen.`);
      status('Je kunt nu een configuratie klaarzetten voor upload.', 'ready', 'Schone configuratie actief');
    } catch (error) {
      if (!leaving) message(signal.aborted ? 'Nacontrole gestopt.' : operationError(error), true);
    }
  });
};

$('upload').onclick = event => {
  if (!event.isTrusted || $('upload').disabled) return;
  const checkedBeforeUpload = checkedDevice;
  const profile = selectedProfile();
  const commitAfterStage = !blockCommit.checked;
  const requestedTemplateRecovery = Boolean(recoverTemplate?.checked && managedUSB(profile));
  if (!profile?.commands?.length) return;
  const issue = panSiteIssue(profile.commands, target);
  if (issue) {
    status(issue, 'error', 'Bron geweigerd');
    return;
  }
  let commands;
  try {
    commands = preparePANProfileCommands(profile, vpnKeyState?.key ?? vpnKey.value);
  } catch (error) {
    status(operationError(error), 'error', 'VPN-sleutel nodig');
    vpnKey.focus();
    return;
  }
  vpnKey.value = '';
  let confirmed = 0;
  let committing = false;
  progress(0, commands.length);
  status('Console voorbereiden en fysieke firewall controleren…', 'uploading', 'Upload actief');
  void runConsole('Upload actief', async (exchange, signal, prompt, sendInput) => {
    try {
      if (managedUSB(profile)) {
        if (!await recheckUploadSource(profile, signal)) return;
        if (transcript.prompt !== prompt || transcript.login || transcript.password) {
          throw Object.assign(Error('De consoleprompt is tijdens de broncontrole veranderd. Controleer het toestel opnieuw.'), {code:'PAN_PROMPT'});
        }
      }
      await preparePANConsole(exchange, prompt, {signal});
      const identityPrompt = isPA220 ? prompt : undefined;
      const expectedDevice = !isPA220 || ztpRestart || !checkedBeforeUpload
        ? await identifyPAN(exchange, {signal, identityPrompt}) : checkedBeforeUpload;
      if (leaving || signal.aborted || consoleState !== 'open') return;
      if (rackPanel && (!rackPanel.allowsHostname(expectedDevice.hostname) ||
        expectedDevice.hostname.toLowerCase() !== panPrompt(prompt)?.hostname.toLowerCase())) {
        throw Object.assign(Error('De fysieke firewall is intussen gewijzigd. Controleer de kabel en vraag opnieuw de toestelprompt op.'), {code:'PAN_IDENTITY'});
      }
      checkedDevice = expectedDevice;
      const actualModel = expectedDevice.model.toUpperCase();
      if (managedUSB(profile) && actualModel !== uploaderModel) {
        throw Object.assign(Error(`De console meldt ${expectedDevice.model}. Kies de bijbehorende uploader in het rack.`), {code:'PAN_MODEL'});
      }
      if (!profile.models.includes(actualModel)) {
        throw Object.assign(Error(`Dit profiel is voor ${profile.models.join(' of ')}. De console meldt ${expectedDevice.model}.`),
          {code:'PAN_MODEL'});
      }
      if (checkedBeforeUpload && (checkedBeforeUpload.serial !== expectedDevice.serial ||
          checkedBeforeUpload.model !== expectedDevice.model || checkedBeforeUpload.version !== expectedDevice.version)) {
        throw Object.assign(Error('De fysieke firewall is gewijzigd sinds de toestelcontrole.'), {code:'PAN_IDENTITY'});
      }
      if (ztpRestart) {
        if (expectedDevice.serial !== ztpRestart.serial || expectedDevice.model !== ztpRestart.model || expectedDevice.version !== ztpRestart.version) {
          throw Object.assign(Error('Het serienummer, model of de firmware komt niet overeen met de herstarte PA-440.'), {code:'PAN_IDENTITY'});
        }
        if (!/^disabled$/i.test(expectedDevice.ztp ?? '')) {
          throw Object.assign(Error('ZTP is na de herstart nog niet aantoonbaar uitgeschakeld. Controleer het toestel voordat je opnieuw uploadt.'), {code:'PAN_ZTP'});
        }
        ztpRestart = null;
      }
      if (profile.train && panosTrain(expectedDevice.version) !== profile.train) {
        throw Object.assign(Error(`Kies PAN-OS ${panosTrain(expectedDevice.version)} voor deze firewall.`), {code:'PAN_VERSION'});
      }
      if (canDisablePANZtp(expectedDevice) && !isPA220) {
        const approved = window.confirm(
          `ZTP uitschakelen op ${expectedDevice.hostname} · ${expectedDevice.model} · Serienummer ${expectedDevice.serial}?\n\n` +
          'Hierbij worden de bestaande configuratie en logs gewist en herstart de firewall. Controleer het serienummer. Na de herstart meld je opnieuw aan om de upload voort te zetten.');
        if (!approved || signal.aborted || leaving) {
          status('ZTP-herstel geannuleerd. Geen configuratie verzonden.', 'stopped', 'Gestopt');
          return;
        }
        status('ZTP uitschakelen en herstart aanvragen…', 'uploading', 'ZTP-herstel');
        await disablePANZtp(exchange, sendInput, {expectedDevice, signal, onRestart: device => {
          ztpRestart = device;
          checkedDevice = null;
          if (recoverTemplate) recoverTemplate.checked = true;
          invalidateMgtProfile();
          status(ztpLoginHint, 'waiting', 'Wacht op herstart');
        }});
        return;
      }
      if (panZtpBlocksConfiguration(expectedDevice)) throw Object.assign(Error(PAN_ZTP_GUIDANCE), {code:'PAN_ZTP'});
      let management;
      if (managedUSB(profile)) {
        if (panosTrain(expectedDevice.version) !== profile.train) {
          throw Object.assign(Error(`Kies PAN-OS ${panosTrain(expectedDevice.version)} voor deze firewall.`), {code:'PAN_VERSION'});
        }
        status('Privéprofiel voor SNMPv3 ophalen en controleren…', 'uploading', 'Profiel controleren');
        const capturedAt = cachedSource.capturedAt;
        const data = await rackPanel.readPanSNMP(capturedAt).catch(() => null);
        if (leaving) return;
        if (signal.aborted || consoleState !== 'open') {
          status('Verbinding onderbroken tijdens de profielcontrole. Geen configuratie verzonden.', 'stopped', 'Upload gestopt');
          return;
        }
        ({commands, management} = prepareManagedUpload(commands, target, capturedAt, data));
        progress(0, commands.length);
      }
      const stage = recoverZtpTemplate => stagePAN(commands, exchange, {
        management,
        recoverZtpTemplate,
        confirmTemplateRecovery:({device, dirty}) => !signal.aborted && !leaving && window.confirm(
          `ZTP-template herstellen op ${device.hostname} · ${device.model} · Serienummer ${device.serial}?\n\n` +
          'Hierbij worden achtergebleven Panorama-templates en gedeelde beleidsinstellingen verwijderd. Bevestig dat deze firewall uitsluitend lokaal wordt beheerd.' +
          (dirty ? ' De openstaande kandidaatwijzigingen worden vervangen door de actieve configuratie.' : '') +
          (commitAfterStage ? ' Na geslaagde validatie volgt één commit force.' : ' Commit blijft geblokkeerd.')),
        onTemplateRecovery() {
          status('Achtergebleven ZTP-template en gedeeld beleid herstellen…', 'uploading', 'ZTP-templateherstel');
        },
        confirmExistingSNMP:() => !signal.aborted && !leaving && window.confirm(
          `De Zabbix-gebruiker bestaat al op deze firewall. De huidige sleutels zijn niet leesbaar. Wil je de sleutels van ${target} opnieuw instellen? Annuleren stopt de upload vóór de eerste wijziging.`),
        expectedDevice, identityPrompt, requiredTrain:profile.train, requiredModel:actualModel, signal,
        fullProfile:profile.id !== 'native',
        commitAfterStage, canCommit:() => !blockCommit.checked,
        onReplace() {
          if (leaving || signal.aborted) return;
          confirmed = 0;
          progress(0, commands.length);
          status('Bestaande kandidaat vervangen…', 'uploading', 'Upload actief');
        },
        onValidation(job) {
          if (leaving || signal.aborted) return;
          status(jobMessage('Validatiejob', job, 'Alle opdrachten bevestigd. De firewall valideert de candidate…'), 'uploading', 'Validatie actief');
        },
        onCommit(job) {
          if (leaving || signal.aborted) return;
          committing = true;
          checkedDevice = null;
          status(jobMessage('Commitjob', job, 'Validatie geslaagd. Wachten op het resultaat van de commitjob…'), 'uploading', 'Commit actief');
        },
        onProgress(count, total) {
          if (leaving || signal.aborted) return;
          confirmed = count;
          progress(count, total);
          status(`${count} van ${total} opdrachten bevestigd.`, 'uploading', 'Upload actief');
        }
      });
      let result;
      try {
        result = await stage(requestedTemplateRecovery);
      } catch (error) {
        if (error?.code !== 'PAN_TEMPLATE' || requestedTemplateRecovery || !recoverTemplate ||
            !managedUSB(profile) || !/^disabled$/i.test(expectedDevice.ztp ?? '') ||
            signal.aborted || leaving || consoleState !== 'open' || transcript.prompt !== prompt) throw error;
        recoverTemplate.checked = true;
        if (!await recheckUploadSource(profile, signal)) return;
        if (transcript.prompt !== prompt || transcript.login || transcript.password) throw error;
        status('Templateconflict aangetroffen. Controleert de firewall voor lokaal ZTP-templateherstel…', 'uploading', 'Templatecontrole');
        result = await stage(true);
      }
      if (leaving) return;
      if (recoverTemplate) recoverTemplate.checked = false;
      if (result.operationalPrompt) {
        transcript.uploadIdentity = panPrompt(result.operationalPrompt);
        transcript.observe(transcript.currentLine());
      }
      if (commitAfterStage) {
        const completion = result.jobId ? `Configuratie actief. Commitjob ${result.jobId} is geslaagd.` :
          'De configuratie was al actief.';
        let verified = '';
        if (profile.id !== 'native') {
          status('Toestel en actieve hostnaam controleren…', 'uploading', 'Nacontrole');
          const active = result.operationalPrompt && await identifyPAN(exchange, {
            signal, identityPrompt:isPA220 ? result.operationalPrompt : undefined, afterCommit:true,
          }).catch(() => null);
          if (leaving || signal.aborted) return;
          const sameDevice = active && active.serial === expectedDevice.serial && active.model === expectedDevice.model &&
            active.version === expectedDevice.version;
          if (!sameDevice || active.hostname.toUpperCase() !== target) {
            const outcome = result.jobId ? `Commitjob ${result.jobId} is geslaagd.` : 'PAN-OS meldt geen wijzigingen.';
            const reason = sameDevice ? `Actieve hostnaam ${active.hostname}, verwacht ${target}.` :
              `Het toestel en de actieve hostnaam ${target} konden niet worden bevestigd.`;
            status(`${outcome} ${reason} Controleer de firewall voordat je opnieuw uploadt.`, 'error', 'Nacontrole mislukt');
            return;
          }
          checkedDevice = active;
          verified = ` Hostnaam ${active.hostname} bevestigd.`;
          if (management) {
            if (result.managementVerified !== true) {
              status(`${completion} De actieve MGT- en SNMPv3-instellingen zijn niet bevestigd.`, 'error', 'Nacontrole mislukt');
              return;
            }
            verified += ` MGT ${management.address}/24 en SNMPv3-profiel teruggelezen. Controleer de metingen in Zabbix.`;
          }
        }
        status(`${result.count} van ${commands.length} opdrachten bevestigd. ${completion}${verified}`, 'done', 'Configuratie actief');
      } else {
        const completion = result.validated === true ? 'De firewall heeft de candidate gevalideerd.'
          : result.validated === false ? 'De candidate komt overeen met de actieve config.'
          : 'Bekijk en valideer de wijzigingen.';
        status(`${result.count} van ${commands.length} opdrachten in de candidate bevestigd. ${completion} Er is geen commit uitgevoerd.`, 'done',
          result.validated ? 'Candidate gevalideerd' : 'Candidate bijgewerkt');
      }
      progress(result.count, commands.length, true);
    } catch (error) {
      if (leaving) return;
      const message = signal.aborted ? 'Upload gestopt.' : operationError(error);
      if (error?.code === 'PAN_TEMPLATE' && recoverTemplate) {
        recoverTemplate.checked = true;
      }
      if (ztpRestart && confirmed === 0) {
        status(`${message} ${ztpLoginHint}`, 'error', 'ZTP-herstel controleren');
        return;
      }
      const guidance = ['PAN_VERSION', 'PAN_MODEL', 'PAN_PROFILE', 'PAN_MANAGEMENT', 'PAN_MANAGEMENT_VERIFY'].includes(error?.code) ? '' :
        committing ? ' Controleer de commitstatus in de console voordat je opnieuw begint.' :
          ' Controleer de kandidaat voordat je opnieuw begint.';
      const stopped = signal.aborted || error?.code === 'PAN_TEMPLATE_CANCELLED';
      status(`${message} ${confirmed} van ${commands.length} opdrachten bevestigd.${guidance}`,
        stopped ? 'stopped' : 'error', stopped ? 'Gestopt' : 'Upload onderbroken');
      return;
    }
    if (!signal.aborted) (rackPanel?.celebrate ?? celebrateUpload)();
  }, {deferTranscript:managedUSB(profile)});
};

$('stop').onclick = $('mgtStop').onclick = $('clearConfigStop').onclick = event => {
  if (!event.isTrusted || !operation || !session) return;
  const owned = session;
  operation.controller.abort();
  owned.stop();
  void closeConsole(owned, 'Consolebewerking gestopt. De consoleverbinding is verbroken.');
};

function displayedModel(profile) {
  return profile.models.includes(uploaderModel) ? uploaderModel : profile.models.join(' / ');
}

async function recheckUploadSource(profile, signal) {
  status('Actuele Configcache-verificatie controleren…', 'uploading', 'Bron controleren');
  const {snapshot, error} = await rackPanel.recheckSource().catch(() => ({error:'cache_failed'}));
  if (leaving || signal.aborted) return false;
  if (error || snapshot?.verification !== 'verified') {
    cachedSource.verification = error === 'cache_updating' ? 'previous' : snapshot?.verification;
    showCacheVerification($('cache-verification'), cachedSource.verification, true);
    clearVPNKey();
    status('De actuele Configcache-opslag is niet bevestigd. Ververs de bron in GNS3 en kies de firewall opnieuw.', 'error', 'Bron onbevestigd');
    return false;
  }
  if (snapshot.capturedAt !== cachedSource.capturedAt || snapshot.config !== cachedSource.config ||
      snapshot.panosVersion !== cachedSource.panosVersion || snapshot.skipped !== cachedSource.skipped) {
    cachedSource = null;
    clearVPNKey();
    await applyCacheSource(snapshot, profile.id);
    if (cachedSource) status('Configcache heeft een vernieuwde kopie geleverd. Bekijk de vernieuwde regels en start de upload opnieuw.', 'ready', 'Bron vernieuwd');
    return false;
  }
  showCacheVerification($('cache-verification'), 'verified', true);
  return true;
}

async function applyCacheSource(data, preferredProfile) {
  if (leaving || cachedSource) return;
  try {
    const train = panosTrain(data.panosVersion);
    const isoDate = typeof data.capturedAt === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(data.capturedAt);
    const captured = isoDate ? Date.parse(data.capturedAt) : NaN;
    if (!train || !Number.isFinite(captured) || !Number.isSafeInteger(data.skipped) || data.skipped < 0) {
      throw Error('Ongeldige bronmetadata');
    }
    const commands = preparePAN(data.config);
    if (privatePANSource(commands)) {
      status('Privégegevens in de SET-bron. Gebruik de afgeschermde Configcache.', 'error', 'Bron geweigerd');
      return;
    }
    const issue = panSiteIssue(commands, target);
    if (issue) {
      status(issue, 'error', 'Bron geweigerd');
      return;
    }
    let profiles = await preparePANUploadProfiles(commands, target, train);
    if (!profiles.some(profile => profile.commands?.length)) {
      status('Geen geldige verzendlijst. Controleer of de hostnaam en de geselecteerde firewall overeenkomen.', 'error', 'Bron geweigerd');
      return;
    }
    if (isPA220) {
      profiles = profiles.filter(profile => profile.models.includes('PA-220')).map(profile => ({
        ...profile, models:['PA-220'],
      }));
    }
    if (leaving) return;
    const label = `Configcache van ${cacheDate.format(captured)} · PAN-OS ${data.panosVersion}` +
      (data.skipped ? ` · ${data.skipped} onderdelen overgeslagen` : '');
    for (const profile of profiles) {
      if (managedUSB(profile) && profile.commands) {
        profile.managementIssue = managedSourceIssue(profile.commands, target) || physicalPBFIssue(profile.commands, target);
      }
    }
    cachedSource = {profiles, capturedAt:data.capturedAt, verification:data.verification,
      config:data.config, panosVersion:data.panosVersion, skipped:data.skipped};
    $('cache-label').textContent = label;
    showCacheVerification($('cache-verification'), data.verification, true);
    $('cacheSource').hidden = false;
    targetVersion.replaceChildren(...profiles.map(profile => {
      const model = displayedModel(profile);
      const label = model === uploaderModel ? `PAN-OS ${profile.train} · ${model}` : profile.label;
      return new Option(label, profile.id);
    }));
    targetVersion.value = profiles.some(profile => profile.id === preferredProfile && profile.commands?.length) ? preferredProfile : isPA220 ? 'pan102'
      : profiles.find(profile => profile.id === 'pan101' && profile.commands?.length)?.id ?? 'native';
    showCachedProfile();
  } catch {
    if (!leaving) status('GNS3 gaf geen geldige PAN-OS-verzendlijst door.', 'error', 'Bron geweigerd');
  }
}

function requestCacheSource() {
  const opener = window.opener;
  if (!opener) {
    status('Open Upload config bij de firewall in GNS3 om Configcache te laden.', 'error', 'Bron ontbreekt');
    return;
  }
  const random = crypto.getRandomValues(new Uint8Array(16));
  const job = Array.from(random, octet => octet.toString(16).padStart(2, '0')).join('');
  const deadline = setTimeout(() => {
    cancel();
    if (!leaving) {
      status('Geen antwoord van GNS3. Open Upload config opnieuw.', 'error', 'Bron ontbreekt');
    }
  }, 30000);

  function cancel() {
    clearTimeout(deadline);
    window.removeEventListener('message', receive);
    cancelCacheRequest = null;
  }

  function receive(event) {
    const data = event.data;
    if (leaving || event.source !== opener || !SOURCE_ORIGINS.includes(event.origin) ||
        data?.version !== 1 || data.device !== target || data.job !== job ||
        !['panos-cache-source', 'panos-cache-error'].includes(data.type)) return;
    cancel();
    if (data.type === 'panos-cache-error') {
      const messages = {
        cache_updating: 'Configcache wordt bijgewerkt. Open Upload config opnieuw zodra de nieuwe kopie beschikbaar is.',
        cache_set_unavailable: 'De cache heeft nog geen USB-config voor deze kopie. Controleer of de virtuele firewall online is en de console vrij is.',
        cache_empty: 'Configcache heeft nog geen opgeslagen configuratie voor deze firewall.',
        access_denied: 'Meld je opnieuw aan bij GNS3 om de configuratie te laden.',
        invalid_token: 'Meld je opnieuw aan bij GNS3 om de configuratie te laden.',
      };
      const message = Object.hasOwn(messages, data.code) ? messages[data.code] :
        'GNS3 kon geen geschikte opgeslagen configuratie klaarzetten.';
      status(message, 'error', 'Bron ontbreekt');
      return;
    }
    void applyCacheSource(data);
  }

  cancelCacheRequest = cancel;
  window.addEventListener('message', receive);
  status('De opgeslagen configuratie wordt opgehaald uit GNS3.', 'waiting', 'Configcache ophalen');
  for (const origin of SOURCE_ORIGINS) {
    opener.postMessage({version:1, type:'panos-cache-ready', device:target, job}, origin);
  }
}

window.addEventListener('pagehide', () => {
  leaving = true;
  cancelCacheRequest?.();
  operation?.controller.abort();
  if (!rackPanel) session?.stop();
  checkedDevice = null;
  cachedSource = null;
  clearReview();
  mgtProfile = null;
  mgtXml = null;
  clearVPNKey();
  consoleInput.value = '';
  consoleOutput.textContent = '';
  transcript = new PANTranscript();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});

if (targetKnown) {
  $('targetDevice').textContent = target;
  $('reviewAddress').textContent = `${mgtAddress}/24`;
  rackPanel = attachRackPanel({
    isBusy:() => operation !== null || downloadingXml || writingManually || ['choosing', 'opening', 'closing', 'blocked'].includes(consoleState),
    receive({snapshot, error}) {
      if (error) status(error, 'error', 'Bron ontbreekt');
      else void applyCacheSource(snapshot);
    },
  });
  if (rackPanel) {
    status('De opgeslagen configuratie wordt opgehaald uit GNS3.', 'waiting', 'Configcache ophalen');
    const resumed = rackPanel.resume(consoleEvents(() => session));
    if (resumed) {
      session = resumed.session;
      $('baud').value = String(resumed.baudRate);
      consoleState = 'open';
      showPromptHint();
    }
    rackPanel.ready();
  } else if (cacheRequested) requestCacheSource();
  else status('Open Upload config vanuit GNS3 om Configcache te laden.', 'waiting', 'Bron ontbreekt');
} else status('Open Upload config bij FW-NY of FW-BRU in GNS3.', 'error', 'Kies een firewall');
if (!serialAvailable) consoleMessage('Gebruik Chrome of Edge via HTTPS om een USB-console te openen.');
reviewMgtXml();
render();
