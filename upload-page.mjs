import {SERIAL_WRITES_ENABLED,SOURCE_ORIGINS} from './upload-settings.mjs?v=20261028-3';
import {describeSNMP,iosIPv4CefRunning,iosReplyPrompt,prepareRunning,receiver,sendIOS,validSNMPCredential} from './upload-core.mjs?v=20261208-switch-admin-1';
import {SerialSession,serialErrorMessage} from './upload-serial.mjs?v=20261201-cisco-upload-1';
import {ConsoleTranscript,iosCompletion,iosCompletionOutput,iosHelpPage,iosOutputPage} from './upload-terminal.mjs?v=20261201-cisco-upload-1';
import {hasNamedNtpAcl,identifyCatalyst2960,isCatalyst2960AccessSwitch,prepareCatalyst2960} from './ios-catalyst2960.mjs?v=20261218-cisco-dns-1';
import {prepareC8200L} from './ios-c8200l.mjs?v=20261218-cisco-dns-1';
import {isCatalyst3750X48P,isRack4CoreName,prepareRack4Core} from './ios-rack4-core.mjs?v=20261218-core2-recovery-1';
import {attachRackPanel} from './rack-panel.mjs?v=20261130-core-upload-1';
import {celebrateUpload} from './upload-confetti.mjs?v=20261128-1';
import {showCacheVerification} from './cache-verification.mjs?v=20261128-audit-1';
const $=id=>document.getElementById(id);let job=null,origin=null,accept=null,source=null,session=null,cleanupPending=false,ended=false,busy=false,operation=null,confirmed=0,receivedAt=null,ageTimer=null,ageMinute=-1;
const saveFilter=$('hide-save-commands');
const routingFilter=$('filter-no-ip-routing');
const catalystFilter=$('catalyst2960-profile');
const c8200lFilter=$('c8200l-profile');
const rack4Filter=$('rack4-core-profile');
const rack4Member=$('rack4-core-member');
let uploadPlan=null;
const snmpFilter=$('snmp-profile');
const snmpDetails=$('snmp-details');
const snmpAuth=$('snmp-auth');
const snmpPriv=$('snmp-priv');
let snmpDescription=null;
let snmpRecoveryPending=false;
let snmpFill='',snmpGeneration=0;
const routerName = /^R-/i;
routingFilter.checked=false;
catalystFilter.checked=false;
c8200lFilter.checked=false;
rack4Filter.checked=false;
snmpFilter.checked=false;
const consoleInput = $('console-input');
const consoleOutput = $('console-output');
const inlineConsole = $('console-screen');
const consoleScreen = inlineConsole || consoleOutput;
const consoleShortcutButtons = document.querySelectorAll('button[data-console-text]');
const personalShortcut = $('console-personal-shortcut');
const personalShortcutForm = $('console-personal-form');
const personalShortcutField = $('console-personal-text');
const personalShortcutStatus = $('console-personal-result');
const personalShortcutKey = 'gns3-console-upload.personal-shortcut';
const controlCharacters = /[\x00-\x1f\x7f]/;
let personalShortcutText = readPersonalShortcut();
const consoleStates = {
 closed: 'Verbroken', choosing: 'Poort kiezen', opening: 'Verbinden',
 open: 'Verbonden', closing: 'Poort vrijgeven', blocked: 'Poortstatus onbekend'
};
let consoleState = 'closed';
let transcript = new ConsoleTranscript({showSensitive:true});
let enteringPassword = false;
let writingManually = false;
let editorChunks = null;
let helpLinePending = false;
const commandHistory = [];
let historyIndex = 0;
let historyDraft = '';
let leaving = false;
let rackPanel = null;
let rackPromptRequested = false;
const serialAvailable=()=>!!navigator.serial&&isSecureContext;
function status(value){$('status').textContent=value;}
function deviceLabel(name) {
 return routerName.test(name.trim()) ? 'router' : /^(?:S|SW)-/i.test(name) ? 'switch' : 'toestel';
}
function setSourceName(name) {
 $('name').textContent = name;
 const device = deviceLabel(name);
 const destination = device === 'toestel' ? 'fysiek toestel' : 'fysieke ' + device;
 $('send-label').textContent = 'Upload naar ' + device;
 $('upload-destination').textContent = 'Upload naar ' + destination;
}
function isRouterSource() {
 return [source?.name, source?.hostname].some(name => name && routerName.test(name.trim()));
}
function isRack4Source() {
 return [source?.name, source?.hostname].some(isRack4CoreName);
}
function phase(value,label){$('app').dataset.phase=value;$('phase-badge').textContent=label;const step=value==='fetching'||value==='waiting'?'fetch':value==='ready'?'ready':value==='error'&&$('fetch-progress').value<100?'fetch':'upload';for(const key of ['fetch','ready','upload']){const el=$('step-'+key);el.toggleAttribute('data-active',key===step);if(key===step)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');}}
function updateSend(){
 const authReady=validSNMPCredential(snmpAuth.value);
 const privReady=validSNMPCredential(snmpPriv.value);
 const snmpReady=snmpDescription&&authReady&&privReady;
 const promptReady=rackPromptReady();
 const canSend=SERIAL_WRITES_ENABLED&&serialAvailable()&&source&&uploadPlan&&!busy&&!cleanupPending&&
  !writingManually&&!helpLinePending&&consoleState==='open'&&transcript.ready&&!enteringPassword&&promptReady;
 const send = $('send');
 $('send-label').textContent = snmpRecoveryPending ? 'SNMP opnieuw proberen' : 'Upload naar ' + deviceLabel($('name').textContent);
 const canRetrySNMP = uploadPlan?.c8200lChanges && snmpFilter.checked && snmpReady &&
  transcript.prompt === source?.hostname + '#';
 send.disabled = !canSend || (snmpRecoveryPending ? !canRetrySNMP :
  (isRack4Source() && uploadPlan.rack4Member === undefined) || (snmpFilter.checked && !snmpReady));
 saveFilter.disabled=busy||cleanupPending||snmpRecoveryPending;
 routingFilter.disabled=busy||cleanupPending;
 catalystFilter.disabled=rack4Filter.disabled=busy||cleanupPending;
 c8200lFilter.disabled=busy||cleanupPending||snmpRecoveryPending;
 rack4Member.disabled=rack4Filter.disabled||!rack4Filter.checked||!isRack4Source();
 snmpFilter.disabled=!snmpDescription||busy||cleanupPending;
 snmpAuth.disabled=snmpPriv.disabled=snmpFilter.disabled||!snmpFilter.checked||snmpFill==='loading';
 snmpAuth.setAttribute('aria-invalid',String(Boolean(snmpAuth.value&&!authReady)));
 snmpPriv.setAttribute('aria-invalid',String(Boolean(snmpPriv.value&&!privReady)));
}
function showConsoleMessage(message) {
 $('console-message').textContent = message;
}
function consoleTextWithInlinePrompt(prompt) {
 const output = transcript.text;
 const lastBreak = output.lastIndexOf('\n');
 return prompt && output.slice(lastBreak + 1).trim() === prompt
  ? output.slice(0, Math.max(0, lastBreak))
  : output;
}
function renderConsoleShortcuts() {
 for (const button of consoleShortcutButtons) {
  button.disabled = consoleInput.disabled || enteringPassword || !transcript.prompt;
 }
 if (personalShortcut) {
  personalShortcut.disabled = consoleInput.disabled || !personalShortcutText;
  const label = personalShortcutText || 'Eigen sneltekst';
  if (personalShortcut.textContent !== label) personalShortcut.textContent = label;
 }
}
function renderConsole() {
 const open = consoleState === 'open';
 const manual = open && !busy && !writingManually;
 const showInput = open && !busy && !transcript.more;
 const follow = consoleScreen.scrollHeight - consoleScreen.scrollTop - consoleScreen.clientHeight < 30;
 $('app').dataset.portState = consoleState;
 $('console-state').textContent = consoleStates[consoleState];
 $('console-mode').textContent = busy && open ? 'Upload bestuurt de console' : open ? 'Handmatige invoer' : '';
 $('console-connect').textContent = open ? 'Verbreken' : 'Verbinden';
 $('console-connect').disabled = !SERIAL_WRITES_ENABLED || !serialAvailable() || busy ||
  writingManually || (consoleState !== 'closed' && !open);
 $('baud').disabled = consoleState !== 'closed';
 enteringPassword = transcript.password || (enteringPassword && consoleInput.value !== '');
 const prompt = enteringPassword ? 'Password:' : transcript.prompt;
 $('console-form').hidden = !showInput;
 $('console-prompt').hidden = !prompt;
 $('console-prompt').textContent = prompt || '—';
 consoleInput.placeholder = enteringPassword ? 'Wachtwoord' : 'Commando of reactie';
 consoleInput.disabled = !manual || transcript.more || helpLinePending;
 $('console-enter').disabled = consoleInput.disabled;
 $('console-interrupt').disabled = !manual;
 $('console-more').hidden = !open || busy || !transcript.more;
 $('console-more').disabled = !manual;
 const output = consoleTextWithInlinePrompt(inlineConsole && showInput ? prompt : '');
 if (consoleOutput.textContent !== output) {
  consoleOutput.textContent = output;
 }
 if (follow) consoleScreen.scrollTop = consoleScreen.scrollHeight;
 renderConsoleShortcuts();
 updateSend();
 rackPanel?.update();
}
function selectedUpload({excludeIpCef=false,catalyst3750X48P=false,catalyst2960,legacyAcls}={}){
 const excludeNoIpRouting=Boolean(routingFilter.checked&&source.noIpRoutingCount);
 const excludeVirtualSNMPEngineId=Boolean(snmpFilter.checked&&snmpDescription?.excludesEngineId);
 if(rack4Filter.checked){
  const member=Number(rack4Member.value||NaN);
  const {config, negotiationChanges, omittedEmptySections, omittedNoIPv6Cef, omittedRecovery, parkingRanges, interfaceAdmin} =
    prepareRack4Core(source.rawConfig,source.name,member,{catalyst3750X48P,legacyPo1Label:false});
  const plan=prepareRunning(config,{excludeVirtualSNMPEngineId,excludeVersionHeader:true,excludeIpCef});
  return {...plan,rack4Member:member,negotiationChanges,omittedEmptySections,omittedNoIPv6Cef,omittedRecovery,parkingRanges,interfaceAdmin};
 }
 if(c8200lFilter.checked){
  const router=prepareC8200L(source.rawConfig);
  return {
   ...prepareRunning(router.config,{excludeNoIpRouting,excludeVirtualSNMPEngineId,excludeVersionHeader:true}),
   c8200lChanges:router.changes,
  };
 }
 if(catalystFilter.checked){
  const {config,changes,parkingRanges,numberedNtpAcls,interfaceAdmin}=prepareCatalyst2960(source.rawConfig,{compactRanges:true,legacyAcls});
  return {
   ...prepareRunning(config,{excludeNoIpRouting,excludeVirtualSNMPEngineId,excludeVersionHeader:Boolean(catalyst2960?.legacy)}),
   catalystChanges:changes,parkingRanges,numberedNtpAcls,interfaceAdmin,
  };
 }
 return excludeNoIpRouting||excludeVirtualSNMPEngineId
  ?prepareRunning(source.rawConfig,{excludeNoIpRouting,excludeVirtualSNMPEngineId}) :source;
}
function renderSNMPPreview() {
 const rules = snmpDetails.open && snmpDescription ? describeSNMP(source, {
  auth: validSNMPCredential(snmpAuth.value) ? snmpAuth.value : undefined,
  priv: validSNMPCredential(snmpPriv.value) ? snmpPriv.value : undefined,
 }) : snmpDescription;
 $('snmp-preview').textContent = rules?.lines.join('\n') || '';
}
function clearSNMPCredentials() {
 snmpGeneration++;
 snmpFill = '';
 snmpAuth.value = '';
 snmpPriv.value = '';
 renderSNMPPreview();
}
async function fillSNMPCredentials() {
 if (leaving || busy || !rackPanel?.readSNMPCredentials || !source || !snmpDescription ||
     snmpFill === 'loading' || snmpAuth.value || snmpPriv.value) return;
 const generation = ++snmpGeneration;
 const selected = source;
 snmpFill = 'loading';
 renderSNMP();
 updateSend();
 const keys = await rackPanel.readSNMPCredentials(selected.hostname);
 if (leaving || generation !== snmpGeneration || selected !== source ||
     (!snmpFilter.checked && !snmpDetails.open)) return;
 if (keys) {
  snmpAuth.value = keys.auth;
  snmpPriv.value = keys.priv;
 }
 snmpFill = keys ? 'ready' : 'unavailable';
 renderSNMP();
 updateSend();
}
function renderSNMP(){
 snmpDescription=source?describeSNMP(source):null;
 $('snmp-control').hidden=!source;
 snmpDetails.hidden=!snmpDescription;
 if(!snmpDescription){
  snmpFilter.checked=false;
  snmpDetails.open=false;
  clearSNMPCredentials();
 }
 $('snmp-credentials').hidden=!snmpFilter.checked;
 renderSNMPPreview();
 const note=$('snmp-note');
 if(!snmpDescription) note.textContent='Voor deze bron is geen compleet SNMPv3-profiel beschikbaar.';
 else if(snmpFilter.checked) {
  const manual = 'Vul de twee SNMPv3-sleutels voor dit toestel in.';
  const messages = {loading:`SNMPv3-profiel ophalen voor ${source.name}…`,
   ready:`Authenticatie- en encryptiesleutel klaargezet voor ${source.name}.`,
   unavailable:`Automatisch invullen niet beschikbaar. ${manual}`};
  note.textContent=(messages[snmpFill] || manual)
   +(snmpDescription.excludesEngineId?' Het fysieke Cisco-toestel behoudt zijn eigen SNMP Engine ID.':'');
 }
 else note.textContent='Vink aan om de Zabbix-gebruiker mee te sturen.';
}
function renderUploadConfig(options){
 uploadPlan=null;
 const router = isRouterSource();
 const rack4 = isRack4Source();
 const rack4Note=$('rack4-core-note');
 $('save-control').hidden=!source;
 $('routing-control').hidden=!source?.noIpRoutingCount;
 $('catalyst2960-control').hidden=!source||router||rack4;
 $('rack4-core-control').hidden=!rack4;
 $('c8200l-control').hidden=!router;
 renderSNMP();
 if(!source){
  $('config').textContent='';
  $('config-details').open=false;
  return;
 }
 if(rack4){
  rack4Note.textContent='Vink Rack 4 aan om het eerste cijfer van de fysieke poortnamen te kiezen.';
 }
 const routerNote=$('c8200l-note');
 routerNote.textContent='Het Rack 4-profiel vertaalt Gi0/0 t/m Gi0/3 naar Gi0/0/0 t/m Gi0/0/3. Het toestelmodel en de IOS XE-versie worden vóór de upload gecontroleerd.';
 try {
  uploadPlan=selectedUpload(options);
 } catch(error) {
  if(!c8200lFilter.checked&&!rack4Filter.checked&&!catalystFilter.checked)throw error;
  const note=rack4Filter.checked?rack4Note:c8200lFilter.checked?routerNote:$('catalyst2960-note');
  note.textContent=error.message;
  $('config').textContent='';
  $('config-details').open=false;
  $('detail').textContent=rack4Filter.checked?'Geen voorvertoning voor Rack 4.':'Geen verzendlijst voor dit IOS-profiel.';
  $('upload-note').textContent=rack4?'Deze core-config is niet bruikbaar voor het Rack 4-profiel.':'Kies een bruikbare config voor dit profiel.';
  updateSend();
  return;
 }
 let plan=uploadPlan;
 if(options===undefined&&plan.rack4Member!==undefined){
  try {
   plan=selectedUpload({catalyst3750X48P:true,excludeIpCef:true});
  } catch {
   // A source with unsupported Catalyst settings can still have a valid generic Rack 4 plan.
  }
 }
 const estimated=plan!==uploadPlan;
 if(rack4Filter.checked){
  const prefix=`Gi${rack4Member.value}/0/`;
  rack4Note.textContent=`Port-channel1 gebruikt ${prefix}47 en ${prefix}48. ${prefix}25 t/m ${prefix}46 staan uit op VLAN 999. Controleer het stacklid van de andere core op die switch.`;
  if(plan.omittedRecovery.length)rack4Note.textContent+=' De virtuele PAgP-herstelopdrachten zijn uit de fysieke verzendlijst gefilterd.';
 }
 if(plan.c8200lChanges){
  routerNote.textContent+=' Actieve bronpoorten krijgen no shutdown. Controleer de verzendlijst voor de upload.';
 }
 const filtered=plan.excludedSaveCommands.length;
 const runningOnly=saveFilter.checked||snmpRecoveryPending;
 const included=runningOnly?0:plan.saveCommands.length;
 const config=runningOnly?plan.config:plan.configWithSaves;
 const commands=runningOnly?plan.commands:plan.commandsWithSaves;
 const changes=plan.catalystChanges;
 const vlanNote=changes?.vlanDeclarations
  ? ` ${changes.vlanDeclarations} ontbrekende VLAN-definities aangevuld. IOS kan die meteen bewaren in vlan.dat.` : '';
 const rangeNote=changes&&plan.parkingRanges.length
  ? ` ${plan.parkingRanges.reduce((sum,range)=>sum+range.commandsSaved,0)} consoleopdrachten minder door interface range.` : '';
 $('catalyst2960-note').textContent=changes
  ? `${Object.values(changes).reduce((sum,value)=>sum+value,0)} aanpassingen.${vlanNote}${rangeNote} Bekijk hieronder de verzendlijst. SSH-algoritmes en het eigen certificaat volgen de mogelijkheden van de fysieke switch.`
  : 'Voor de WS-C2960-24TT-L en WS-C2960-24TC-L met IOS 15.0(2)SE of IOS 12.2(55)SE LAN Base K9. De uploader controleert model en IOS-versie vóór de upload.';
 const total=commands.length+included+1+(snmpFilter.checked?snmpDescription.operationCount:0);
 $('config').textContent=config;
 const estimatePlatform='Catalyst 3750-X'+(uploadPlan.canSkipIpCef?' met actieve IPv4 CEF':'');
 $('detail').textContent=estimated
  ?`${total} consoleopdrachten verwacht · ${estimatePlatform} · hostname ${source.hostname}`
  :`${new TextEncoder().encode(config).byteLength.toLocaleString('nl-BE')} bytes · ${total} consoleopdrachten · hostname ${source.hostname}`;
 if(!$('upload-progress').value)$('upload-note').textContent=rack4&&!rack4Filter.checked
  ?'Vink Rack 4 aan om de config naar de fysieke core te kunnen sturen.'
  :estimated?'Definitief aantal na de toestelcontrole.':`0 van ${total} consoleopdrachten, inclusief configure terminal.`;
 const saveNote=included
  ?`${included} ${included===1?'opslagopdracht wordt':'opslagopdrachten worden'} na de running-config uitgevoerd.`
  :filtered
   ?`${filtered} ${filtered===1?'opslagopdracht uit de config gefilterd.':'opslagopdrachten uit de config gefilterd.'}`
   :'Geen opslagopdrachten gevonden in deze running-config.';
 $('save-upload-note').textContent=runningOnly&&plan.excludedStorageSettings
  ?`${saveNote} service compress-config wordt overgeslagen.` :saveNote;
 $('destination-save-title').textContent=included?'Ook opslaan voor herstart':'Alleen de running-config';
 $('destination-save-note').textContent=included
  ?'De opslagopdrachten schrijven de actieve configuratie naar de startup-config van het fysieke toestel.'
  :'De upload past de regels toe in het werkgeheugen van het toestel.';
 const routingCount=source.noIpRoutingCount;
 $('routing-upload-note').textContent=routingFilter.checked&&routingCount
  ?routingCount===1
   ?'Deze regel wordt overgeslagen in de fysieke upload.'
   :routingCount+' regels worden overgeslagen in de fysieke upload.'
  :'Vink aan als je fysieke Layer 2-switch deze IOS-opdracht weigert.';
 updateSend();
}
function refreshAge(){if(receivedAt===null)return;const minutes=Math.max(0,Math.floor((Date.now()-receivedAt)/60000));if(minutes!==ageMinute){ageMinute=minutes;$('source-age').textContent=minutes===0?'zojuist':`${minutes} min geleden`;}}
function failed(message){ended=true;accept=null;clearTimeout(timeout);phase('error','Ophalen mislukt');status(message);$('fetch-progress').value=0;$('fetch-value').textContent='Mislukt';source=null;renderUploadConfig();updateSend();}
const timeout=setTimeout(()=>failed('Geen bron ontvangen. Sluit dit venster en open Upload config opnieuw vanuit GNS3.'),180000);
window.addEventListener('message',e=>{
 if(ended||e.source!==opener||!SOURCE_ORIGINS.includes(e.origin)||e.data?.version!==1)return;const d=e.data;
 if(d.type==='offer'&&!job&&/^[a-f0-9]{32}$/.test(d.job)){job=d.job;origin=e.origin;accept=receiver(origin,opener,job);setSourceName(typeof d.name === 'string' && d.name ? d.name : 'Virtueel toestel');opener.postMessage({type:'accept',version:1,job},origin);return;}
 if(e.origin!==origin||d.job!==job)return;
 if(d.type==='error'){failed(d.code==='node_not_running'?'Het virtuele toestel staat uit. Start hem eerst; er is geen oude config gebruikt.':'Ophalen mislukt ('+String(d.code).replace(/[^a-z_]/g,'').slice(0,50)+'). Open de knop opnieuw.');return;}
 if(d.type==='status'){phase('fetching','Running-config ophalen');$('fetch-progress').removeAttribute('value');$('fetch-value').textContent='Bezig';$('fetch-note').textContent='Het toestel wordt uitgelezen. Een percentage is pas bekend als de volledige config ontvangen is.';status(d.state==='credentials'?'Vul de tijdelijke exportgegevens in het GNS3-venster in.':'Actuele running-config wordt opgehaald…');return;}
 try {
  const data = accept?.(e);
  if (!data) return;
  applySource(data, d);
 } catch {
  failed('De opgehaalde bron is geen volledige bruikbare IOS running-config. Niets verstuurd.');
 }
});

function applySource(data, {source:sourceType, capturedAt, verification}) {
  clearSNMPCredentials();
  snmpRecoveryPending = false;
  source = data;
  snmpFilter.checked = true;
  const saved = sourceType === 'saved-cache';
  if (saved) {
   $('fetch-label').textContent = 'Opgeslagen config ophalen';
   $('source-intro').textContent = 'Upload de opgeslagen startup-config uit Configcache naar je fysieke toestel via USB-console.';
  }
  c8200lFilter.checked = isRouterSource();
  const accessSwitch = !isRack4Source() && !c8200lFilter.checked && isCatalyst2960AccessSwitch(data.name);
  catalystFilter.checked = accessSwitch;
  routingFilter.checked = accessSwitch && data.noIpRoutingCount > 0;
  ended = true;
  accept = null;
  clearTimeout(timeout);
  setSourceName(data.name);
  renderUploadConfig();
  const storedAt = saved ? Date.parse(capturedAt) : NaN;
  showCacheVerification($('cache-verification'), Number.isFinite(storedAt) ? verification : undefined, saved);
  receivedAt = Number.isFinite(storedAt) ? storedAt : Date.now();
  $('received-at').dateTime = new Date(receivedAt).toISOString();
  if (Number.isFinite(storedAt)) {
   $('source-freshness').firstChild.textContent = 'Opgeslagen in Configcache op ';
   $('received-at').textContent = new Date(storedAt).toLocaleString('nl-BE', {
    dateStyle:'short', timeStyle:'short', timeZone:'Europe/Brussels',
   });
  } else {
   $('received-at').textContent = new Date(receivedAt).toLocaleTimeString('nl-BE', {hour:'2-digit',minute:'2-digit',second:'2-digit'});
  }
  $('source-freshness').hidden = false;
  refreshAge();
  ageTimer = setInterval(refreshAge, 30000);
  $('fetch-progress').value = 100;
  $('fetch-value').textContent = '100%';
  $('fetch-note').textContent = data.prepared
   ? 'Uploadconfig gecontroleerd. Bekende labwachtwoorden staan in klare tekst.' : 'Volledige running-config ontvangen en gecontroleerd.';
  phase('ready','Gereed voor upload');
  status(isRack4Source() ? 'Bron ontvangen. Kies het Rack 4-profiel en het eerste poortcijfer van de fysieke core.' : data.prepared ? 'Uploadconfig staat klaar. Bekende labwachtwoorden gaan in klare tekst mee.'
   : 'Running-config staat klaar. Verbinden en klaarzetten doe je in de fysieke console.');
  if (data.prepared) $('config-details').querySelector('summary').firstChild.textContent = 'Uploadconfig bekijken ';
  $('browser-note').textContent = !serialAvailable() ? 'Gebruik Chrome of Edge op je laptop om via USB-console te uploaden.'
   : !SERIAL_WRITES_ENABLED ? 'Verzenden is uitgeschakeld.'
   : isRack4Source() ? 'De uploader controleert de 48 fysieke poorten vóór de eerste configuratieopdracht.'
   : 'De configuratie wordt pas verstuurd nadat jij de upload start.';
  updateSend();
  if (snmpFilter.checked) void fillSNMPCredentials();
}

function receiveRackSource({snapshot, error}) {
 if (error) { failed(error); return; }
 try {
  const rawConfig = snapshot.config;
  applySource({...prepareRunning(rawConfig), rawConfig, name:rackPanel.name, prepared:true}, {
   source:'saved-cache', capturedAt:snapshot.capturedAt, verification:snapshot.verification,
  });
 } catch {
  failed('GNS3 gaf geen volledige bruikbare Cisco-config door.');
 }
}

function rackPromptReady() {
 return !rackPanel || (consoleState === 'open' && rackPromptRequested && rackPanel.allowsHostname(iosHostname(transcript.prompt)));
}

const iosHostname = (prompt = '') => prompt.match(/^[\w.-]+/)?.[0];

function finishConsoleClose(owned, result, message) {
 if (session !== owned) return;
 cleanupPending = !result.complete;
 consoleState = result.complete ? 'closed' : result.pending ? 'closing' : 'blocked';
 if (result.complete) session = null;
 const explanation = result.complete ? '' : result.pending
  ? ' De COM-poort wordt nog vrijgegeven.'
  : ' Het sluiten van de COM-poort kon niet worden bevestigd. Controleer de kabel en sluit dit venster.';
 showConsoleMessage(message + explanation);
 renderConsole();
}

async function closeConsole(owned, message) {
 if (session !== owned || consoleState === 'closing' || consoleState === 'blocked') return;
 consoleState = 'closing';
 cleanupPending = true;
 consoleInput.value = '';
 clearCommandHistory();
 renderConsole();
 const result = await owned.close();
 finishConsoleClose(owned, result, message);
 if (result.pending) void owned.closed.then(late => finishConsoleClose(owned, late, message));
}

function showPromptHint() {
 const shortcuts = '↑/↓ Geschiedenis · Tab Aanvullen · ? IOS-help';
 if (helpLinePending) showConsoleMessage('Druk op de knop Ctrl+C om de onafgewerkte IOS-invoer te wissen.');
 else if (transcript.password || enteringPassword) showConsoleMessage('Voer het wachtwoord voor de fysieke console in.');
 else if (transcript.more) showConsoleMessage('Klik op Volgende pagina of onderbreek de uitvoer.');
 else if (transcript.question) showConsoleMessage('Lees eerst de IOS-vraag in de console en geef bewust antwoord.');
 else if (rackPanel && !rackPromptRequested) showConsoleMessage('Controleer de consolekabel en druk op Enter voor de toestelprompt.');
 else if (rackPanel?.hostnameState(iosHostname(transcript.prompt)) === 'other') {
  showConsoleMessage('De console toont een ander racktoestel. Controleer de kabel en druk opnieuw op Enter.');
 }
 else if (transcript.prompt.endsWith('>')) showConsoleMessage('Typ enable voor de gewone #‑prompt. ' + shortcuts);
 else if (transcript.prompt && !transcript.ready) showConsoleMessage('Typ end voor de gewone #‑prompt. ' + shortcuts);
 else if (transcript.ready) showConsoleMessage(shortcuts);
 else showConsoleMessage('Druk op Enter om de prompt op te vragen.');
}

function consoleEvents(owner) {
 return {
  onData(value) {
   if (session !== owner() || leaving || !['opening', 'open'].includes(consoleState)) return;
   if (editorChunks) {
    editorChunks.push(value);
    return;
   }
   transcript.feed(value);
   if (helpLinePending && (transcript.prompt || transcript.password || /^(?:Username|Login):$/i.test(transcript.currentLine()))) {
    helpLinePending = false;
   }
   if (consoleState === 'open' && !busy) showPromptHint();
   renderConsole();
  },
  onDisconnect(error) {
   const owned = owner();
   if (session === owned && !leaving) void closeConsole(owned, serialErrorMessage(error));
  }
 };
}

$('console-connect').onclick = async event => {
 if (!event.isTrusted || !SERIAL_WRITES_ENABLED || !serialAvailable() || busy || writingManually || leaving) return;
 if (consoleState === 'open') {
  await closeConsole(session, 'Consoleverbinding verbroken.');
  return;
 }
 if (consoleState !== 'closed') return;

 const baudRate = Number($('baud').value);
 consoleState = 'choosing';
 showConsoleMessage('Kies de USB-consolepoort van je fysieke toestel.');
 renderConsole();
 let owned;
 try {
  const port = await (rackPanel ? rackPanel.requestPort() : navigator.serial.requestPort());
  if (leaving) return;
  transcript = new ConsoleTranscript({showSensitive:true});
  rackPromptRequested = false;
  consoleInput.value = '';
  const callbacks = consoleEvents(() => owned);
  owned = rackPanel ? rackPanel.createSession(port, baudRate, callbacks) : new SerialSession(port, callbacks);
  session = owned;
  consoleState = 'opening';
  showConsoleMessage('USB-console openen…');
  renderConsole();
  await owned.open({baudRate, dataBits:8, stopBits:1, parity:'none', flowControl:'none'});
  if (session !== owned || consoleState !== 'opening' || leaving) return;
  consoleState = 'open';
  showPromptHint();
  renderConsole();
  consoleInput.focus();
 } catch (error) {
  if (leaving) return;
  const message = serialErrorMessage(error);
  if (owned) await closeConsole(owned, message);
  else {
   consoleState = 'closed';
   showConsoleMessage(message);
   renderConsole();
  }
 }
};

async function withManualConsole(action) {
 if (consoleState !== 'open' || busy || writingManually || leaving || !session) return;
 const owned = session;
 writingManually = true;
 rackPanel?.update();
 try {
  await action(owned);
 } catch (error) {
  if (consoleState === 'open') await closeConsole(owned, serialErrorMessage(error));
 } finally {
  writingManually = false;
  if (session === owned && consoleState === 'open') {
   if (transcript.prompt || transcript.password || transcript.more || transcript.question) showPromptHint();
   else showConsoleMessage('Wachten op antwoord van de fysieke console.');
  }
  renderConsole();
  if (!consoleInput.disabled) consoleInput.focus();
 }
}

function recordIOSWrite(command, options) {
 const record = transcript.prepareCommand(command, options);
 if (!record) return;
 return () => {
  record();
  renderConsole();
 };
}

function writeManual(value, input = '', password = false) {
 return withManualConsole(owned => {
  if (rackPanel && value.endsWith('\r')) rackPromptRequested = true;
  const isCommand = !password && Boolean(transcript.prompt);
  transcript.beginInput(input, {password});
  const onWritten = isCommand && recordIOSWrite(input);
  consoleInput.value = '';
  resetHistoryNavigation();
  renderConsole();
  return owned.sendInput(value, {onWritten});
 });
}

function withConsoleEditor(action) {
 return withManualConsole(async owned => {
  const terminal = transcript;
  const chunks = [];
  editorChunks = chunks;
  renderConsole();
  try {
   await action(owned, terminal);
  } catch (error) {
   if (!leaving && transcript === terminal) terminal.feed(chunks.join(''));
   throw error;
  } finally {
   editorChunks = null;
  }
 });
}

function completeManualInput() {
 const input = consoleInput.value;
 return withConsoleEditor(async (owned, terminal) => {
  const prompt = terminal.prompt;
  const completed = reply => iosCompletion(reply, prompt, input);
  // Tab completes; two redraws preserve the answer before Ctrl+E/Ctrl+U clear the device line.
  const reply = await owned.exchangeInput(`${input}\t\x12\x12\x05\x15\x12`,
   response => completed(response) !== null, {timeoutMs:4000});
  if (leaving || session !== owned || consoleState !== 'open') return;
  const value = completed(reply);
  const output = iosCompletionOutput(reply, prompt, input, value);
  if (output.trimEnd() !== prompt) terminal.feed('\n' + output);
  consoleInput.value = terminal.password ? '' : value;
 });
}

function showContextHelp(prefix) {
 const {selectionStart, selectionEnd, selectionDirection} = consoleInput;
 return withConsoleEditor(async (owned, terminal) => {
  const prompt = terminal.prompt;
  const deadline = performance.now() + 20000;
  const output = [];
  const request = prefix + '?';
  const parse = reply => iosHelpPage(reply, prompt, prefix);
  const getPage = async keys => parse(await owned.exchangeInput(keys,
   reply => parse(reply) !== null, {timeoutMs:Math.max(1, deadline - performance.now())}));
  helpLinePending = true;
  showConsoleMessage('IOS-help ophalen…');
  let page = await getPage(request);
  output.push(page.output);
  while (page.more) {
   page = await getPage(' ');
   output.push(page.output);
  }
  // The browser retains the draft. Clear the IOS edit buffer before another key can be sent.
  const renderReply = reply => iosCompletionOutput(reply, prompt, prefix, '');
  const cleared = await owned.exchangeInput('\x05\x15\x12',
   reply => iosReplyPrompt(renderReply(reply)) === prompt, {timeoutMs:4000});
  helpLinePending = false;
  if (leaving || session !== owned || consoleState !== 'open') return;
  const echo = terminal.currentLine() === prompt ? request : '\n' + prompt + request;
  terminal.feed([echo, ...output, renderReply(cleared)].filter(Boolean).join('\n'));
  if (terminal.password) consoleInput.value = '';
  else consoleInput.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
 });
}

function resetHistoryNavigation() {
 historyIndex = commandHistory.length;
 historyDraft = '';
}

function clearCommandHistory() {
 commandHistory.length = 0;
 resetHistoryNavigation();
}

function recallCommand(direction) {
 const end = commandHistory.length;
 const next = Math.max(0, Math.min(end, historyIndex + direction));
 if (next === historyIndex) return;
 if (historyIndex === end) historyDraft = consoleInput.value;
 historyIndex = next;
 consoleInput.value = commandHistory[next] ?? historyDraft;
 const cursor = consoleInput.value.length;
 consoleInput.setSelectionRange(cursor, cursor);
}

function readPersonalShortcut() {
 try {
  const value = localStorage.getItem(personalShortcutKey) ?? '';
  return controlCharacters.test(value) ? '' : value;
 } catch {
  return '';
 }
}

function fillConsoleShortcut(text) {
 if (consoleInput.disabled || !text || leaving) return;
 resetHistoryNavigation();
 consoleInput.value = text;
 consoleInput.focus();
 consoleInput.setSelectionRange(text.length, text.length);
}

for (const button of consoleShortcutButtons) {
 button.onclick = event => {
  if (event.isTrusted && !button.disabled) fillConsoleShortcut(button.dataset.consoleText);
 };
}

if (personalShortcutForm && personalShortcut) {
 personalShortcut.onclick = event => {
  if (event.isTrusted && !personalShortcut.disabled) fillConsoleShortcut(personalShortcutText);
 };
 personalShortcutForm.onsubmit = event => {
  event.preventDefault();
  if (!event.isTrusted || leaving) return;
  const value = personalShortcutField.value;
  if (controlCharacters.test(value)) {
   personalShortcutStatus.textContent = 'Gebruik één tekstregel zonder besturingstekens.';
   return;
  }
  try {
   if (value) localStorage.setItem(personalShortcutKey, value);
   else localStorage.removeItem(personalShortcutKey);
   personalShortcutStatus.textContent = value ? 'Eigen sneltekst bewaard in deze browser.' : 'Eigen sneltekst gewist.';
  } catch {
   personalShortcutStatus.textContent = value ? 'De sneltekst staat klaar voor dit venster.' : 'Eigen sneltekst gewist in dit venster.';
  }
  personalShortcutText = value;
  personalShortcutField.value = '';
  renderConsoleShortcuts();
 };
 if (personalShortcutText) personalShortcutStatus.textContent = 'Eigen sneltekst ingesteld. Bewaar een leeg veld om die te wissen.';
 window.addEventListener('storage', event => {
  if (event.key !== personalShortcutKey && event.key !== null) return;
  personalShortcutText = readPersonalShortcut();
  renderConsoleShortcuts();
 });
}

function submitManual() {
 if (consoleInput.disabled) return;
 const input = consoleInput.value;
 if (transcript.prompt && !enteringPassword && input.trim() && input !== commandHistory.at(-1)) {
  commandHistory.push(input);
  if (commandHistory.length > 50) commandHistory.shift();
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
consoleInput.onkeydown = event => {
 if (!event.isTrusted || event.isComposing) return;
 const cli = !consoleInput.disabled && !enteringPassword && transcript.prompt &&
  !event.ctrlKey && !event.altKey && !event.metaKey;
 if (event.key === 'Enter') {
  event.preventDefault();
  submitManual();
 } else if (cli && !event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
  event.preventDefault();
  recallCommand(event.key === 'ArrowUp' ? -1 : 1);
 } else if (cli && event.key === '?') {
  const prefix = consoleInput.value.slice(0, consoleInput.selectionStart);
  if (/[?\x00-\x1f\x7f]/.test(prefix)) return;
  event.preventDefault();
  void showContextHelp(prefix);
 } else if (cli && event.key === 'Tab' && !event.shiftKey && consoleInput.value.trim() &&
  !/[?\x00-\x1f\x7f]/.test(consoleInput.value)) {
  event.preventDefault();
  void completeManualInput();
 } else if (event.ctrlKey && !event.altKey && !event.metaKey &&
  event.key.toLowerCase() === 'c' && consoleInput.selectionStart === consoleInput.selectionEnd) {
  event.preventDefault();
  void writeManual('\x03');
 }
};

async function verifyC8200L(exchange) {
 const identity=(await exchange('show version | include Cisco IOS XE Software| C8200')).replace(/\r/g,'\n');
 const model=/^[ \t]*cisco[ \t]+C8200L-1N-4T[ \t]+(?:\([^\n)]*\)[ \t]+)?processor\b/im;
 const version=/^[ \t]*Cisco IOS XE Software,[ \t]+Version 17\.12(?:\.\d+[a-z]?)?[ \t]*$/im;
 if(!model.test(identity)||!version.test(identity)){
  throw Error('Dit profiel vereist een C8200L-1N-4T met IOS XE 17.12.');
 }
 const ports=await exchange('show ip interface brief | include ^GigabitEthernet0/0/');
 const onboard=new Set(Array.from(ports.matchAll(/(?:^|[\r\n])GigabitEthernet0\/0\/([0-3])[ \t]+/gi),match=>match[1]));
 if(onboard.size!==4){
  throw Error('De vier ingebouwde poorten Gi0/0/0 tot Gi0/0/3 konden niet worden bevestigd.');
 }
}

async function readIOSPages(session, command, signal, onWritten) {
 const deadline = performance.now() + session.operationMs;
 const pageOrPrompt = response => {
  const {lines, more} = iosOutputPage(response);
  return more || Boolean(iosReplyPrompt(lines.join('\n')));
 };
 const pages = [];
 let input = command + '\r';
 for (;;) {
  if (signal.aborted) throw Error('Upload gestopt.');
  const timeoutMs = deadline - performance.now();
  if (timeoutMs <= 0) throw Error('De uitvoer van de IOS-controle bleef onvolledig.');
  const reply = await session.exchangeInput(input, pageOrPrompt, {timeoutMs, onWritten: input !== ' ' ? onWritten : undefined});
  const {lines, more} = iosOutputPage(reply);
  pages.push(lines.join('\n'));
  if (!more) return pages.join('\n');
  input = ' ';
 }
}

async function verifyRack4Core(exchange, member) {
 const prefix=`Gi${member}/0/`;
 const rows=new RegExp(`^[ \\t]*(?:Gi|GigabitEthernet)${member}/0/(\\d+)[ \\t]+`,'gim');
 const ports=new Set();
 for(const range of ['[1-9]|1[0-6]','1[7-9]|2[0-9]|3[0-2]','3[3-9]|4[0-8]']){
  const reply=await exchange(`show interfaces status | include ^(Gi|GigabitEthernet)${member}/0/(${range})[ ]`,{pagedRead:true});
  for(const [,port] of reply.matchAll(rows)){
   if(Number(port)>=1&&Number(port)<=48)ports.add(Number(port));
  }
 }
 if(ports.size!==48){
  throw Error(`De console toont niet alle poorten van ${prefix}1 t/m ${prefix}48. Controleer Eerste poortcijfer en de consolekabel.`);
 }
 const routing=await exchange('show ip ospf | include Routing Process',{pagedRead:true});
 if(/(?:^|[\r\n])\s*%\s*(?:Invalid|Incomplete|Ambiguous|Authorization|Unrecognized|Error)/i.test(routing)){
  throw Error('Dit Rack 4-profiel vereist IOS met OSPF. Het toestel accepteert de OSPF-uitlezing niet.');
 }
}

async function uploadToIOS(event, snmpOnly) {
 if (!event.isTrusted || event.currentTarget.disabled || !session || !source || leaving) return;
 let plan = uploadPlan;
 const verifyPrompt = Boolean(rackPanel) || plan.rack4Member !== undefined;
 const boundPrompt = transcript.prompt;
 const owned = session;
 const signal = (operation = new AbortController()).signal;
 const includeSaveCommands = !snmpOnly && !saveFilter.checked;
 const snmpProfile = snmpFilter.checked ? { auth: snmpAuth.value, priv: snmpPriv.value } : undefined;
 const refillSNMP = snmpProfile && snmpFill === 'ready';
 clearSNMPCredentials();
 busy = true;
 confirmed = 0;
 let outcome = 'done';
 let message;
 let configurationStarted = false;
 const planNotes = [];
 consoleInput.value = '';
 resetHistoryNavigation();
 transcript.beginUpload(source.hostname);
 $('upload-progress').value = 0;
 $('upload-value').textContent = '0%';
 $('stop').hidden = false;
 phase('uploading', snmpOnly ? 'SNMP controleren' : 'Upload actief');
 status(snmpOnly ? 'Actieve groep, view en ACL controleren voor SNMPv3…'
  : 'Console controleren en configuratie overdragen…');
 showConsoleMessage('Je kunt de antwoorden volgen. Handmatige invoer komt na de upload terug.');
 renderConsole();

 try {
  const exchange = async (command, options) => {
   if(signal.aborted) throw Error('Upload gestopt.');
   if (command === 'configure terminal') configurationStarted = true;
   const onWritten = recordIOSWrite(command, {sensitive: options?.sensitive});
   const reply = options?.pagedRead
    ? await readIOSPages(owned, command, signal, onWritten)
    : await owned.exchange(command, {
      onWritten,
      acceptAdditionalPrompt: reply => Boolean(iosReplyPrompt(reply)) || options?.acceptAdditionalPrompt?.(reply)
     });
   if (verifyPrompt && !configurationStarted) {
    const currentPrompt = iosReplyPrompt(reply);
    if (currentPrompt !== boundPrompt || (rackPanel && !rackPanel.allowsHostname(iosHostname(currentPrompt)))) {
     throw Error('De fysieke console is intussen gewijzigd. Controleer de kabel en vraag opnieuw de toestelprompt op.');
    }
   }
   return reply;
  };
  if(plan.rack4Member!==undefined){
   await verifyRack4Core(exchange,plan.rack4Member);
   const catalyst3750X48P=isCatalyst3750X48P(await exchange('show version | include ^Model number',{pagedRead:true}));
   const excludeIpCef=plan.canSkipIpCef&&iosIPv4CefRunning(await exchange('show ip cef summary',{pagedRead:true}));
   if(signal.aborted)throw Error('Upload gestopt.');
   renderUploadConfig({catalyst3750X48P,excludeIpCef});
   if(!uploadPlan)throw Error($('rack4-core-note').textContent);
   plan=uploadPlan;
   if(excludeIpCef)planNotes.push('ip cef overgeslagen omdat IPv4 CEF al actief is.');
   if(plan.negotiationChanges)planNotes.push(`Automatische snelheid en duplex ingesteld in de verzendlijst voor ${plan.negotiationChanges} Catalyst 3750-X-poorten.`);
   if(plan.omittedEmptySections.length)planNotes.push(`Lege bronblokken overgeslagen: ${plan.omittedEmptySections.join(', ')}.`);
   if(plan.omittedNoIPv6Cef)planNotes.push('IPv6 CEF blijft op dit model aan.');
   if(plan.omittedRecovery.length)planNotes.push(`Virtuele herstelopdrachten overgeslagen: ${plan.omittedRecovery.join(', ')}.`);
   if(plan.parkingRanges.length){
    const saved=plan.parkingRanges.reduce((total,range)=>total+range.commandsSaved,0);
    planNotes.push(`Parkeerpoorten gegroepeerd met interface range. ${saved} consoleopdrachten minder.`);
   }
   if(planNotes.length)status(planNotes.join(' '));
  }
  if(plan.c8200lChanges){
   await verifyC8200L(exchange);
  }
  if(plan.catalystChanges){
   const catalyst2960=identifyCatalyst2960(await exchange('show version | include Model number|Cisco IOS Software'));
   if(!catalyst2960){
    throw Error('Dit profiel vereist een WS-C2960-24TT-L of WS-C2960-24TC-L met IOS 15.0(2)SE of IOS 12.2(55)SE LAN Base K9.');
   }
   if(catalyst2960.legacy){
    let legacyAcls;
    if(hasNamedNtpAcl(plan.commands)){
     const lists=await exchange('show ip access-lists',{pagedRead:true});
     const references=await exchange('show running-config | include access-list|access-class|access-group|match ip address|distribute-list|^snmp-server group',{pagedRead:true});
     legacyAcls={lists,references};
    }
    if(signal.aborted)throw Error('Upload gestopt.');
    renderUploadConfig({catalyst2960,legacyAcls});
    plan=uploadPlan;
    if(plan.numberedNtpAcls?.length){
     planNotes.push(`NTP-toegangsregels vertaald naar ACL ${plan.numberedNtpAcls.join(', ')} voor IOS ${catalyst2960.version}.`);
    }
   }
  }
  const result = await sendIOS(plan, exchange, {
   signal, includeSaveCommands, snmpProfile, snmpOnly,
   onSNMPRecovery() {
    phase('uploading', 'SNMPv3 controleren');
    status('SNMPv3 wordt afgerond. De uploader controleert het bestaande profiel en de gebruiker.');
   },
   onSNMPVerified(entry) {
    transcript.recordSNMPVerification(entry);
    renderConsole();
   },
   onInterfaceAdminCheck({startup}) {
    phase('uploading',startup?'Startup-config controleren':'Poortstand controleren');
    status(startup?'De uploader leest de poortstand in de startup-config terug.'
     :'De uploader controleert de administratieve stand op de fysieke poorten.');
   },
   onProgress(n, total) {
    confirmed = n;
    const percent = Math.min(plan.interfaceAdmin&&!snmpOnly?99:100,Math.floor(n / total * 100));
    $('upload-progress').value = percent;
    $('upload-value').textContent = percent + '%';
    $('upload-note').textContent = n + ' van ' + total + ' consoleopdrachten door het toestel beantwoord.';
   }
  });
  message = (snmpOnly ? 'SNMP afgerond. ' : 'Upload afgerond. ') + result.count + ' consoleopdrachten bevestigd. '
   + (result.saved ? 'Opgeslagen als startup-config.' : 'Niet opgeslagen voor herstart.');
  if (result.verifiedInterfaces) {
   const note = `Administratieve stand op ${result.verifiedInterfaces} interfaces bevestigd.`;
   message += ' ' + note;
   $('upload-progress').value = 100;
   $('upload-value').textContent = '100%';
   $('upload-note').textContent = note;
  }
  if (snmpOnly) {
   $('upload-progress').value = 100;
   $('upload-value').textContent = '100%';
   $('upload-note').textContent = 'SNMPv3 bevestigd op de fysieke router.';
  }
  if (result.snmpProfile === 'existing') message += ' Bestaande SNMP-gebruiker behouden. Controleer de uitlezing in Zabbix.';
  if (result.snmpProfile === 'configured') message += ' SNMP-gebruiker aangemaakt. Controleer de uitlezing in Zabbix.';
  source = null;
  snmpRecoveryPending = false;
 } catch (error) {
  outcome = signal.aborted ? 'stopped' : 'error';
  const cleanupUnconfirmed = error.code === 'SNMP_MANAGER_CLEANUP_UNCONFIRMED';
  const canResume = !snmpOnly && error.snmpRecoveryReady === true;
  message = (signal.aborted && !cleanupUnconfirmed ? 'Upload gestopt.' : serialErrorMessage(error))
   + ' ' + confirmed + ' consoleopdrachten bevestigd.';
  if (canResume) {
   snmpRecoveryPending = true;
   message += ' Controleer de melding en kies SNMP opnieuw proberen om dit onderdeel te hervatten.';
  } else if (configurationStarted) {
   message += ' Controleer de huidige toestand op de fysieke console.';
   if (snmpOnly) snmpRecoveryPending = true;
   else source = null;
  } else {
   message += ' Er is geen configuratie verstuurd.';
  }
 } finally {
  transcript.endUpload();
  busy = false;
  operation = null;
  $('stop').hidden = true;
  if (!leaving) {
   phase(outcome, outcome === 'done' ? (snmpOnly ? 'SNMP voltooid' : 'Upload voltooid') : outcome === 'stopped' ? 'Gestopt' : 'Upload onderbroken');
   status([message,...planNotes].join(' '));
   if (consoleState === 'open') showPromptHint();
   renderUploadConfig();
   renderConsole();
   if(outcome==='error'&&source&&refillSNMP)void fillSNMPCredentials();
   if (!consoleInput.disabled) consoleInput.focus();
   if (outcome === 'done' && !signal.aborted) (rackPanel?.celebrate ?? celebrateUpload)();
  }
 }
}

$('send').onclick = event => uploadToIOS(event, snmpRecoveryPending);

$('stop').onclick = event => {
 if (!event.isTrusted || !busy || !session) return;
 operation?.abort();
 session.stop();
 status('Stoppen… de actieve consolebewerking wordt afgebroken.');
 void closeConsole(session, 'Upload gestopt. De consoleverbinding is verbroken.');
};

function leavePage() {
 leaving = true;
 operation?.abort();
 if (!rackPanel) session?.stop();
 source = null;
 transcript = new ConsoleTranscript({showSensitive:true});
 accept = null;
 consoleInput.value = '';
 if (personalShortcutField) personalShortcutField.value = '';
 clearCommandHistory();
 consoleOutput.textContent = '';
 $('config').textContent = '';
 clearSNMPCredentials();
 snmpFilter.checked=false;
 renderSNMP();
 clearTimeout(timeout);
 clearInterval(ageTimer);
}

saveFilter.onchange = renderUploadConfig;
routingFilter.onchange = renderUploadConfig;
catalystFilter.onchange = renderUploadConfig;
c8200lFilter.onchange = renderUploadConfig;
rack4Filter.onchange = rack4Member.onchange = () => {
 renderUploadConfig();
 if (rack4Filter.checked && uploadPlan) $('config-details').open = true;
};
snmpFilter.onchange = () => {
 if(!snmpFilter.checked && !snmpDetails.open)clearSNMPCredentials();
 renderUploadConfig();
 updateSend();
 if(snmpFilter.checked)void fillSNMPCredentials();
};
snmpDetails.ontoggle = () => {
 if(!snmpDetails.open && !snmpFilter.checked)clearSNMPCredentials();
 else renderSNMPPreview();
 if(snmpDetails.open)void fillSNMPCredentials();
};
snmpAuth.oninput = snmpPriv.oninput = () => {
 snmpFill='';
 renderSNMP();
 updateSend();
};
$('cancel').onclick = () => {
 if (rackPanel) { rackPanel.closeWorkspace(); return; }
 leavePage();
 window.close();
};
window.addEventListener('pagehide', leavePage);

rackPanel = attachRackPanel({
 receive:receiveRackSource,
 isBusy:() => busy || writingManually || (consoleState === 'open' && helpLinePending) ||
  ['choosing', 'opening', 'closing', 'blocked'].includes(consoleState),
});
if (rackPanel) {
 clearTimeout(timeout);
 document.querySelector('.app-brand').removeAttribute('href');
 setSourceName(rackPanel.name);
 status('Opgeslagen config ophalen uit Configcache…');
 $('fetch-label').textContent = 'Opgeslagen config ophalen';
 $('fetch-note').textContent = 'De bewaarde kopie wordt opgehaald.';
 phase('fetching','Configcache ophalen');
 const resumed = rackPanel.resume(consoleEvents(() => session));
 if (resumed) {
  session = resumed.session;
  $('baud').value = String(resumed.baudRate);
  consoleState = 'open';
  showPromptHint();
 }
 rackPanel.ready();
} else {
 for(const allowed of SOURCE_ORIGINS)opener?.postMessage({type:'ready',version:1},allowed);
 if(!opener){clearTimeout(timeout);ended=true;status('Open deze pagina via Upload config bij een toestel in GNS3.');}
}
renderConsole();
