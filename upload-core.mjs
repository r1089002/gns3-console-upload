import {shortIOSPort} from './ios-switch-admin.mjs?v=20261208-1';

const EXEC_COMMANDS=['write','copy','save','erase','reload','format','delete','configure','do'];
const BANNER_DELIMITERS=['#','%','~','|','$','@'];
const BOOT_MARKER=/^boot-(?:start|end)-marker[ \t]*$/i;
const STORAGE_COMPRESSION=/^service[ \t]+compress-config[ \t]*$/i;
const INVALID_WIRE_CHAR=/[\x00-\x08\x0b-\x1f\x7f]/;
const COPY_TO_STARTUP='copy running-config startup-config';
const SUPPORTED_SAVE_COMMANDS=new Set(['write memory',COPY_TO_STARTUP]);
const STARTUP_FILENAME_PROMPT=/(?:^|[\r\n])\s*Destination file\s?name \[startup-config\]\?\s*$/i;
const IOS_ERROR=/(?:^|[\r\n])\s*(?:%\s*(?:Invalid|Incomplete|Ambiguous|Error)|Error:)/i;
const IOS_SYSLOG=/^(?:\d+:[ \t]+)?(?:[*.]?(?:[A-Z][a-z]{2}[ \t]+\d{1,2}[ \t]+)?\d{1,3}:\d{2}:\d{2}(?:\.\d+)?(?:[ \t]+[A-Z]{2,5})?:[ \t]+)?%[A-Z][A-Z0-9_]*-[0-7]-[A-Z0-9_]+:[ \t]+\S.*$/;
const DISPLAYABLE_IOS_ERRORS=new Set([
 'configure terminal','no ip routing','no ip cef','no ipv6 cef',
 'service compress-config','negotiation auto','switchport trunk encapsulation dot1q','spanning-tree portfast edge',
]);
const EXEC_PROMPT=/^[\w.-]+#$/;
const CONFIG_PROMPT=/^[\w.-]+\([^\n]+\)#$/;
const SNMP_USER='zbx2026';
const SNMP_GROUP='ZBX2026';
const SNMP_VIEW=`snmp-server view ${SNMP_GROUP} iso included`;
const SNMP_ACL='ip access-list standard SNMP_ZABBIX';
const SNMP_GROUP_LINE=`snmp-server group ${SNMP_GROUP} v3 priv read ${SNMP_GROUP} access SNMP_ZABBIX`;
const SNMP_LOOKUP='show snmp user '+SNMP_USER;
const SNMP_PROFILE_SHOW='show running-config | include ^snmp-server (view|group|manager)';
const SNMP_ACL_SHOW='show run | section ^'+SNMP_ACL+'$';
const SNMP_MANAGER='snmp-server manager';
const SNMP_MANAGER_SHOW='show running-config | include ^'+SNMP_MANAGER+'$';
const SWITCH_ADMIN_RUNNING='show ip interface brief';
// Keep the command and prompt within the default 80-column IOS console.
const SWITCH_ADMIN_STARTUP='sh start | i ^ver|^int|^!$|^ shutdown$|^ no shutdown$|^end$';
const SNMP_ENGINE=/^(?:no[ \t]+)?snmp-server[ \t]+engineid[ \t]+local(?:[ \t]|$)/i;
const SNMP_GROUP_DECLARATION=/^snmp-server[ \t]+group[ \t]+zbx2026(?:[ \t]|$)/i;
const SNMP_CONFLICT=/^(?:snmp-server[ \t]+user[ \t]+zbx2026|no[ \t]+(?:snmp-server|ip[ \t]+access-list[ \t]+standard[ \t]+snmp_zabbix))(?:[ \t]|$)/i;
const SNMP_ACL_RULE=/^(?:\d+[ \t]+)?(?:permit|deny|remark)[ \t]/i;
const SNMP_ACL_PERMIT=/^(?:\d+[ \t]+)?permit[ \t]/i;

function iosReplyLines(reply){
 const lines=reply.replace(/\r/g,'\n').split('\n').map(line=>line.trim()).filter(Boolean);
 while(lines.length&&IOS_SYSLOG.test(lines.at(-1)))lines.pop();
 return lines;
}

export function iosReplyPrompt(reply){
 const tail=iosReplyLines(reply).at(-1)||'';
 return /^[\w.-]+(?:\([\w/-]+\))?[#>]$/.test(tail)?tail:null;
}

export function iosIPv4CefRunning(reply){
 return iosReplyLines(reply).some(line=>/^(?:(?:IPv4|IP) )?CEF is enabled(?: for distributed)? and running$/i.test(line));
}

function snmpUserCommand(auth,priv){
 return `snmp-server user ${SNMP_USER} ${SNMP_GROUP} v3 auth sha ${auth} priv aes 128 ${priv}`;
}

export function validSNMPCredential(value){
 return typeof value==='string'&&/^[A-Za-z0-9!_-]{8,64}$/.test(value)&&!/^change[-_]?me$/i.test(value);
}

export function describeSNMP(plan,{auth='[afgeschermd]',priv='[afgeschermd]'}={}){
 const commands=Array.isArray(plan?.commands)?plan.commands:[];
 const groups=commands.filter(line=>SNMP_GROUP_DECLARATION.test(line));
 const conflicts=commands.some(line=>SNMP_CONFLICT.test(line)&&!SNMP_ENGINE.test(line));
 if(conflicts||groups.length!==1||groups[0].replace(/[ \t]+/g,' ')!==SNMP_GROUP_LINE) return null;
 const normalized=commands.map(line=>line.replace(/[ \t]+/g,' '));
 const view=normalized.indexOf(SNMP_VIEW);
 const acl=normalized.indexOf(SNMP_ACL);
 if(view<0||acl<0||normalized.lastIndexOf(SNMP_ACL)!==acl) return null;
 const aclLines=[];
 for(const line of commands.slice(acl+1)){
  if(!SNMP_ACL_RULE.test(line)) break;
  aclLines.push(line);
 }
 if(!aclLines.some(line=>SNMP_ACL_PERMIT.test(line))) return null;
 return {
  lines:[commands[view],groups[0],commands[acl],...aclLines.map(line=>' '+line),snmpUserCommand(auth,priv)],
  operationCount:3,
  excludesEngineId:plan.snmpEngineIdCount>0||commands.some(line=>SNMP_ENGINE.test(line)),
 };
}

async function readIOSLines(exchange,prompt,command,message,options){
 let reply;
 try{reply=await exchange(command,options);}catch{throw Error(message);}
 if(typeof reply!=='string')throw Error(message);
 const lines=iosReplyLines(reply);
 if(lines.pop()!==prompt)throw Error(message);
 const echo=lines.shift();
 if(echo!==command&&!(echo?.startsWith(prompt)&&echo.slice(prompt.length).trimStart()===command))throw Error(message);
 return lines;
}

async function verifySwitchAdmin(exchange,prompt,expected,startup){
 const context=startup?'in de startup-config':'op het fysieke toestel';
 const command=startup?SWITCH_ADMIN_STARTUP:SWITCH_ADMIN_RUNNING;
 const message=`IOS kon de poortstand ${context} niet volledig bevestigen.`;
 const lines=await readIOSLines(exchange,prompt,command,message,{pagedRead:true});
 if(lines.some(line=>line.startsWith('%')&&!IOS_SYSLOG.test(line))||
    (startup&&(lines.at(-1)!=='end'||!lines.some(line=>/^version\s+\S/.test(line)))))throw Error(message);
 const observed=new Map();
 const record=(name,state)=>{observed.set(name,observed.has(name)?null:state);};
 if(startup){
  let port;
  for(const line of lines){
   const header=/^interface\s+(\S+)$/.exec(line);
   if(header){
    port=shortIOSPort(header[1]);
    record(port,true);
   }else if(line==='!'||line==='end'){
    port=undefined;
   }else if(port&&observed.get(port)!==null&&/^(?:no )?shutdown$/.test(line)){
    observed.set(port,line!=='shutdown');
   }
  }
 }else{
  for(const line of lines){
   const row=/^(\S+)\s+(?:unassigned|\d+(?:\.\d+){3})\s+(?:YES|NO)\s+\S+\s+(administratively\s+down|up|down)\s+(?:up|down)$/i.exec(line);
   if(row)record(shortIOSPort(row[1]),!/^administratively/i.test(row[2]));
  }
 }
 const mismatches=expected.filter(([name,enabled])=>observed.get(name)!==enabled);
 if(mismatches.length){
  const ports=mismatches.slice(0,6).map(([name])=>name).join(', ');
  const remaining=mismatches.length>6?` en ${mismatches.length-6} andere`:'';
  throw Error(`Afwijkende of ontbrekende poortstand ${context} bij ${ports}${remaining}.`);
 }
}

async function readSNMPUser(exchange,prompt){
 const message='Het SNMP-profiel op het fysieke toestel kon niet veilig worden bevestigd.';
 const lines=await readIOSLines(exchange,prompt,SNMP_LOOKUP,message);
 if(!lines.length) return 'missing';
 if(lines.length===1&&/^%[ \t]*SNMP agent not enabled$/i.test(lines[0]))return 'disabled';
 const fields=new Map();
 for(const line of lines){
  const match=/^(user name|engine id|storage-type|authentication protocol|privacy protocol|group[- ]name|rowstatus):[ \t]*(.+)$/i.exec(line);
  const key=match?.[1].toLowerCase().replace('-', ' ');
  if(!key||fields.has(key))throw Error(message);
  fields.set(key,match[2]);
 }
 if(fields.get('user name')!==SNMP_USER||fields.get('group name')!==SNMP_GROUP||
    !/^(?:0x)?[a-f0-9]+$/i.test(fields.get('engine id'))||!/^nonvolatile[ \t]+active$/i.test(fields.get('storage type'))||
    !/^sha(?:-?1)?$/i.test(fields.get('authentication protocol'))||!/^aes[- ]?128$/i.test(fields.get('privacy protocol'))||
    (fields.has('rowstatus')&&!/^active$/i.test(fields.get('rowstatus')))) throw Error(message);
 return 'matching';
}

function normalizeSNMPLine(line){
 return line.trim().replace(/[ \t]+/g,' ');
}

function comparableSNMPACL(lines){
 const rules=lines.map(line=>normalizeSNMPLine(line)
  .replace(/^\d+ (?=(?:permit|deny|remark) )/,'')
  .replace(/^(permit|deny) host (?=\d)/,'$1 '));
 const last=rules.at(-1);
 const permits=rules.slice(0,-1);
 // IOS can reorder host entries in a standard ACL. A final deny preserves their meaning.
 if(/^deny any(?: log)?$/.test(last)&&permits.every(line=>/^permit (?:\d{1,3}\.){3}\d{1,3}$/.test(line))){
  return [...permits.sort(),last];
 }
 return rules;
}

async function confirmSNMPBase(exchange,prompt,description){
 const profileError='De actieve SNMP-view of groep wijkt af van het gekozen profiel.';
 const profile=await readIOSLines(exchange,prompt,SNMP_PROFILE_SHOW,profileError,{pagedRead:true});
 const lines=profile.map(normalizeSNMPLine);
 const views=lines.filter(line=>/^snmp-server view ZBX2026(?: |$)/i.test(line));
 const groups=lines.filter(line=>SNMP_GROUP_DECLARATION.test(line));
 if(groups.length!==1||groups[0]!==SNMP_GROUP_LINE||views.length!==1||
    !/^snmp-server view ZBX2026 (?:iso|1|\.1) included$/.test(views[0])||lines.some(line=>line.startsWith('%'))){
  throw Error(profileError);
 }
 const aclError='De actieve SNMP_ZABBIX-ACL wijkt af van het gekozen profiel.';
 const acl=await readIOSLines(exchange,prompt,SNMP_ACL_SHOW,'De uitlezing van de actieve SNMP_ZABBIX-ACL kon niet worden bevestigd.',{pagedRead:true});
 if(normalizeSNMPLine(acl.shift()??'')!==SNMP_ACL||
    JSON.stringify(comparableSNMPACL(acl.filter(line=>line!=='!')))!==
    JSON.stringify(comparableSNMPACL(description.lines.slice(3,-1)))){
  throw Error(aclError);
 }
 return lines.includes(SNMP_MANAGER);
}

async function recoverDisabledSNMP({exchange,sendCommand,prompt,profile,onExisting}){
 const config={exactPrompt:prompt.slice(0,-1)+'(config)#',rejectIOSMessages:true};
 const exec={exactPrompt:prompt,rejectIOSMessages:true};
 const cleanupError='Tijdelijke SNMP-manager niet aantoonbaar teruggedraaid. Controleer de fysieke console en herstel zo nodig met no snmp-server manager.';
 await sendCommand('configure terminal',config);
 let created=false;
 try{
  await sendCommand(SNMP_MANAGER,config);
  await sendCommand('end',exec);
  const state=await readSNMPUser(exchange,prompt);
  if(state==='disabled')throw Error('IOS meldt nog steeds dat de SNMP-agent uit staat.');
  if(state==='matching'){
   onExisting();
  }else{
   await sendCommand('configure terminal',config);
   await sendCommand(snmpUserCommand(profile.auth,profile.priv),{...config,sensitive:true});
   created=true;
  }
 }finally{
  try{
   const current=iosReplyPrompt(await exchange('\r'));
   if(current===prompt)await sendCommand('configure terminal',config);
   else if(current!==config.exactPrompt)throw Error(cleanupError);
   await sendCommand('no '+SNMP_MANAGER,config);
   await sendCommand('end',exec);
   if((await readIOSLines(exchange,prompt,SNMP_MANAGER_SHOW,cleanupError)).length)throw Error(cleanupError);
  }catch{
   throw Object.assign(Error(cleanupError),{code:'SNMP_MANAGER_CLEANUP_UNCONFIRMED'});
  }
 }
 return created;
}

function prefix(value,command){return Boolean(value)&&command.startsWith(value);}
function words(line){return line.replace(/\?/g,'').trim().toLowerCase().split(/\s+/);}
function savesConfiguration(line){
 const tokens=words(line);
 if(prefix(tokens[0],'do'))tokens.shift();
 const [verb,arg,dest]=tokens;
 if(prefix(verb,'write'))return !arg||prefix(arg,'memory');
 if(prefix(verb,'save'))return true;
 if(!prefix(verb,'copy')||!dest)return false;
 const target=dest.replace(/^["']|["']$/g,'');
 return prefix(target,'startup-config')||target.startsWith('nvram:');
}

function executable(line){return EXEC_COMMANDS.some(command=>prefix(words(line)[0],command));}

function validUploadCommand(command){
 if(typeof command!=='string'||!command||command!==command.trim()||INVALID_WIRE_CHAR.test(command))return false;
 const banner=/^banner[ \t]+\S+[ \t]+([#%~|$@])([\s\S]*)$/.exec(command);
 if(banner){
  const [,delimiter,content]=banner;
  const end=content.indexOf(delimiter);
  return end>=0&&end===content.length-1&&!content.slice(0,end).split('\n').some(savesConfiguration);
 }
 return !command.includes('\n')&&!/^banner\b/i.test(command)&&!executable(command);
}

function endsInConfigEnd(commands){
 return commands.at(-1)==='end'&&commands.findIndex(command=>words(command)[0]==='end')===commands.length-1;
}

function timeoutAtCommand(error,number,command){
 if(error?.code!=='SERIAL_TIMEOUT')return error;
 const label=DISPLAYABLE_IOS_ERRORS.has(command)||SUPPORTED_SAVE_COMMANDS.has(command)?` (${command})`:'';
 return Object.assign(Error(`${error.message} Opdracht ${number}${label} is niet bevestigd.`,{cause:error}),{code:error.code});
}

export function prepareRunning(raw,{excludeNoIpRouting=false,excludeVirtualSNMPEngineId=false,excludeVersionHeader=false,excludeIpCef=false}={}){
 if(typeof raw!=='string'||raw.length>2*1024*1024||INVALID_WIRE_CHAR.test(raw.replace(/\r/g,'')))throw Error('Geen geldige tekstconfig ontvangen.');
 if(/^\s*</.test(raw)||/\b(?:MASKED|REDACTED|CHANGEME)\b|<(?:PASSWORD|SECRET|COMMUNITY|SNMP[^>]*)>/i.test(raw))throw Error('Dit is XML, een template of een gemaskeerde export.');
 const lines=raw.replace(/\r\n?/g,'\n').split('\n');let i=0;
 while(i<lines.length&&(!lines[i].trim()||/^\s*!/.test(lines[i])||/^\s*(?:Building configuration\.\.\.|Current configuration\s*:\s*\d+ bytes|show running-config)\s*$/.test(lines[i])))i++;
 if(!/^version\s+\S/.test(lines[i]||''))throw Error('Geen volledige IOS running-config ontvangen.');
 const commands=[],saveCommands=[],excludedSaveCommands=[];
 const excludedLines=new Set(),excludedLinesWithSaves=new Set();
 if(excludeVersionHeader){
  excludedLines.add(i);
  excludedLinesWithSaves.add(i);
  i++;
 }
 const noIpRoutingCommands=new Set();
 const snmpEngineIdCommands=new Set();
 const compressionCommands=new Set();
 const plainIpCefCommands=new Map();
 let disablesIpCef=false;
 let hostname=null;
 for(;i<lines.length;i++){
  const line=lines[i].trim();if(!line||line.startsWith('!'))continue;
  const banner=/^banner\s+(\S+)\s+(\^[A-Za-z@\[\\\]^_?]|.)(.*)$/.exec(line);
  if(banner){
   const delimiter=banner[2];let body=banner[3],end=body.indexOf(delimiter);
   while(end<0&&++i<lines.length){body+='\n'+lines[i];end=body.indexOf(delimiter);}
   if(end<0||body.slice(end+delimiter.length).trim())throw Error('Onvolledige banner in de export.');
   body=body.slice(0,end);const safe=BANNER_DELIMITERS.find(c=>!body.includes(c));
   const command=`banner ${banner[1]} ${safe}${body}${safe}`;
   if(!safe||!validUploadCommand(command))throw Error('Banner kan niet veilig worden doorgestuurd.');
   commands.push(command);continue;
  }
  if(BOOT_MARKER.test(lines[i])){
   if(commands.at(-1)==='end')throw Error('De running-config heeft geen geldige afsluiting.');
   excludedLines.add(i);
   excludedLinesWithSaves.add(i);
   continue;
  }
  if(/^no[ \t]+ip[ \t]+routing[ \t]*$/i.test(lines[i])){
   noIpRoutingCommands.add(commands.length);
   if(excludeNoIpRouting){
    excludedLines.add(i);
    excludedLinesWithSaves.add(i);
   }
  }
  const cefSetting=/^(no[ \t]+)?ip[ \t]+cef([ \t]+distributed)?[ \t]*$/i.exec(lines[i]);
  if(cefSetting){
   if(cefSetting[1])disablesIpCef=true;
   else if(!cefSetting[2])plainIpCefCommands.set(commands.length,i);
  }
  if(SNMP_ENGINE.test(line)){
   snmpEngineIdCommands.add(commands.length);
   if(excludeVirtualSNMPEngineId){excludedLines.add(i);excludedLinesWithSaves.add(i);}
  }
  if(STORAGE_COMPRESSION.test(lines[i])){
   compressionCommands.add(commands.length);
   excludedLines.add(i);
  }
  if(savesConfiguration(line)){
   excludedSaveCommands.push(line);
   excludedLines.add(i);
   const canonical=line.toLowerCase().replace(/[ \t]+/g,' ');
   if(SUPPORTED_SAVE_COMMANDS.has(canonical))saveCommands.push(canonical);
   else excludedLinesWithSaves.add(i);
   continue;
  }
  if(!validUploadCommand(line))throw Error('De bron bevat een uitvoeringsopdracht in plaats van alleen running-config.');
  if(/^hostname\s+/.test(line)){if(hostname)throw Error('Meerdere hostnames in de bron.');hostname=line.split(/\s+/)[1];}
  commands.push(line);
 }
 if(!hostname||!endsInConfigEnd(commands))throw Error('De running-config heeft geen geldige afsluiting.');
 const canSkipIpCef=plainIpCefCommands.size>0&&!disablesIpCef;
 const skipIpCef=excludeIpCef&&canSkipIpCef;
 if(skipIpCef){
  for(const lineIndex of plainIpCefCommands.values()){
   excludedLines.add(lineIndex);
   excludedLinesWithSaves.add(lineIndex);
  }
 }
 const uploadCommands=[],commandsWithSaves=[];
 for(const [index,command] of commands.entries()){
  if((excludeNoIpRouting&&noIpRoutingCommands.has(index))||
     (excludeVirtualSNMPEngineId&&snmpEngineIdCommands.has(index))||
     (skipIpCef&&plainIpCefCommands.has(index)))continue;
  commandsWithSaves.push(command);
  if(!compressionCommands.has(index))uploadCommands.push(command);
 }
 const config=excludedLines.size?lines.filter((_,index)=>!excludedLines.has(index)).join('\n'):raw;
 const configWithSaves=excludedLinesWithSaves.size?lines.filter((_,index)=>!excludedLinesWithSaves.has(index)).join('\n'):raw;
 return {
  hostname,commands:uploadCommands,commandsWithSaves,config,configWithSaves,saveCommands,excludedSaveCommands,
  excludedStorageSettings:compressionCommands.size,canSkipIpCef,
  noIpRoutingCount:noIpRoutingCommands.size,snmpEngineIdCount:snmpEngineIdCommands.size,bytes:new TextEncoder().encode(raw).byteLength,
 };
}
export async function sendIOS(plan,exchange,{signal,includeSaveCommands=false,snmpProfile,snmpOnly=false,onProgress=()=>{},onSNMPRecovery,onSNMPVerified,onInterfaceAdminCheck}={}){
 const saveRequested=includeSaveCommands===true&&!snmpOnly;
 const configCommands=saveRequested?(plan?.commandsWithSaves??plan?.commands):plan?.commands;
 const commands=Array.isArray(configCommands)?configCommands.filter(line=>!snmpProfile||!SNMP_ENGINE.test(line)):[];
 if(!commands.every(validUploadCommand)||!endsInConfigEnd(commands))throw Error('De upload bevat een geblokkeerde of onvolledige opdracht.');
 const snmpRules=snmpProfile&&describeSNMP(plan);
 if((snmpProfile||snmpOnly)&&(!snmpRules||!validSNMPCredential(snmpProfile.auth)||!validSNMPCredential(snmpProfile.priv))){
  throw Error('Het SNMP-profiel of de ingevulde sleutels zijn ongeldig.');
 }
 const saves=saveRequested?plan.saveCommands:[];
 if(!Array.isArray(saves)||!saves.every(command=>SUPPORTED_SAVE_COMMANDS.has(command)))throw Error('De upload bevat een onbekende opslagopdracht.');
 const saveCommands=[...saves];
 const send=snmpOnly?[]:['configure terminal',...commands];
 const expectedAdmin=snmpOnly?[]:Object.entries(plan.interfaceAdmin??{}).map(([name,enabled])=>[shortIOSPort(name),enabled]);
 let count=0;const check=()=>{if(signal?.aborted)throw Error(`Afgebroken na ${count} opdrachten. Eerdere regels kunnen al actief zijn.`);};
 check();
 const initial=await exchange('\r');
 const prompt=iosReplyPrompt(initial);
 if(/^[\w.-]+>$/.test(prompt))throw Error('De console staat op een IOS-prompt met >. Typ enable in de fysieke console tot je de gewone #‑prompt ziet.');
 if(CONFIG_PROMPT.test(prompt))throw Error('De console staat in een configuratiemodus. Typ end in de fysieke console tot je de gewone #‑prompt ziet.');
 if(!EXEC_PROMPT.test(prompt))throw Error('Het fysieke toestel moet op een normale IOS-prompt met # staan. Controleer de gekozen COM-poort en de aanmelding.');
 if(snmpOnly&&prompt!==plan.hostname+'#')throw Error('De fysieke console moet de hostname van de gekozen SNMP-bron tonen.');
 check();
 const managerConfigured=snmpOnly&&await confirmSNMPBase(exchange,prompt,snmpRules);
 const snmpBefore=snmpProfile?await readSNMPUser(exchange,prompt):null;
 let addUser=snmpBefore==='missing'||snmpBefore==='disabled';
 const canRecoverSNMP=snmpOnly||Boolean(plan.c8200lChanges);
 const recoveryCommands=canRecoverSNMP&&snmpBefore==='disabled'?4:0;
 let total=send.length+saveCommands.length+(addUser?3:0)+recoveryCommands;
 async function sendCommand(command,{exactPrompt,sensitive=false,rejectIOSMessages=false}={}){
  check();
  let reply;
  try{reply=sensitive?await exchange(command,{sensitive:true}):await exchange(command);}catch(error){
   if(sensitive)throw Error(`De SNMP-gebruikersregel kon niet worden bevestigd bij opdracht ${count+1}.`);
   throw timeoutAtCommand(error,count+1,command);
  }
  const rejected=rejectIOSMessages&&reply.split(/[\r\n]+/).some(line=>{
   const message=line.trim();
   return message.startsWith('%')&&!IOS_SYSLOG.test(message);
  });
  if(IOS_ERROR.test(reply)||rejected){
   const label=DISPLAYABLE_IOS_ERRORS.has(command)?` (${command})`:'';
   if(sensitive)throw Error(`IOS weigerde de SNMP-gebruikersregel bij opdracht ${count+1}.`);
   throw Error(`IOS weigerde opdracht ${count+1}${label}.`);
  }
  const tail=iosReplyPrompt(reply);
  const expectedPrompt=command==='end'?EXEC_PROMPT:CONFIG_PROMPT;
  if(!expectedPrompt.test(tail)||(exactPrompt&&tail!==exactPrompt)){
   if(sensitive)throw Error(`Onverwachte IOS-prompt bij de SNMP-gebruikersregel ${count+1}.`);
   throw Error(`Onverwachte IOS-prompt na opdracht ${count+1}. Gestopt zonder herhaling.`);
  }
  count++;onProgress(count,total);
  return tail;
 }
 let tail=prompt;
 const rangeHeaders=new Set((plan.parkingRanges??[]).map(range=>range.command));
 let rangePrompt;
 for(const command of send){
  const entersRange=rangeHeaders.has(command);
  const exitsRange=rangePrompt&&command==='exit';
  let exactPrompt=rangePrompt;
  if(entersRange)exactPrompt=tail.split('(')[0]+'(config-if-range)#';
  if(exitsRange)exactPrompt=rangePrompt.replace('(config-if-range)','(config)');
  tail=await sendCommand(command,{exactPrompt,rejectIOSMessages:entersRange||Boolean(rangePrompt)});
  if(entersRange)rangePrompt=tail;
  if(exitsRange)rangePrompt=undefined;
 }
 if(snmpProfile){
  if(tail!==plan.hostname+'#')throw Error('De ingestelde hostname kon niet worden bevestigd voor het SNMP-profiel.');
  try{
   check();
   // An agent disabled at first may reveal an existing user after the base configuration.
   const afterActivation=snmpOnly?snmpBefore:snmpBefore==='disabled'?await readSNMPUser(exchange,tail):null;
   check();
   if(afterActivation==='disabled'){
    if(!canRecoverSNMP){
     throw Object.assign(Error('De SNMP-agent bleef uitgeschakeld na de basisconfiguratie.'),{code:'SNMP_AGENT_DISABLED'});
    }
    onSNMPRecovery?.();
    const hasManager=snmpOnly?managerConfigured:await confirmSNMPBase(exchange,tail,snmpRules);
    if(hasManager)throw Error('De bestaande SNMP-manager staat ingesteld, maar IOS bevestigt de agent niet.');
    addUser=await recoverDisabledSNMP({
     exchange,sendCommand,prompt:tail,profile:snmpProfile,
     onExisting(){total--;onProgress(count,total);},
    });
   }else{
    const foundExisting=afterActivation==='matching'&&addUser;
    const unusedCommands=recoveryCommands+(foundExisting?3:0);
    if(unusedCommands){
     total-=unusedCommands;
     onProgress(count,total);
    }
    if(foundExisting)addUser=false;
    if(addUser){
     const configPrompt=tail.slice(0,-1)+'(config)#';
     await sendCommand('configure terminal',{exactPrompt:configPrompt});
     await sendCommand(snmpUserCommand(snmpProfile.auth,snmpProfile.priv),{exactPrompt:configPrompt,sensitive:true});
     await sendCommand('end',{exactPrompt:tail});
    }
   }
   check();
   if(afterActivation!=='matching'&&await readSNMPUser(exchange,tail)!=='matching')throw Error('De SNMP-gebruikersregel werd achteraf niet bevestigd. Controleer de fysieke console.');
   check();
  }catch(error){
   if(canRecoverSNMP&&!snmpOnly&&!signal?.aborted&&error instanceof Error&&error.code!=='SNMP_MANAGER_CLEANUP_UNCONFIRMED'){
    error.snmpRecoveryReady=true;
   }
   throw error;
  }
  onSNMPVerified?.({username:SNMP_USER,created:addUser});
 }
 if(expectedAdmin.length){
  check();
  if(tail!==plan.hostname+'#')throw Error('De ingestelde hostname kon niet worden bevestigd voor de poortcontrole.');
  onInterfaceAdminCheck?.({startup:false});
  await verifySwitchAdmin(exchange,tail,expectedAdmin,false);
  check();
 }
 for(const command of saveCommands){
  check();
  const isCopy=command===COPY_TO_STARTUP;
  let reply;
  try{
   reply=await exchange(command,isCopy?{acceptAdditionalPrompt:text=>STARTUP_FILENAME_PROMPT.test(text)}:undefined);
   if(isCopy&&!IOS_ERROR.test(reply)&&STARTUP_FILENAME_PROMPT.test(reply)){
    check();
    reply=await exchange('\r');
   }
  }catch(error){
   throw timeoutAtCommand(error,count+1,command);
  }
  const tail=iosReplyPrompt(reply);
  if(IOS_ERROR.test(reply)||!EXEC_PROMPT.test(tail)||!/\[OK\]|\b\d+ bytes copied\b/i.test(reply)){
   throw Error('Opslaan als startup-config is niet bevestigd. Controleer het fysieke toestel.');
  }
  count++;onProgress(count,total);
 }
 if(expectedAdmin.length&&saveCommands.length){
  check();
  onInterfaceAdminCheck?.({startup:true});
  await verifySwitchAdmin(exchange,tail,expectedAdmin,true);
  check();
 }
 return {
  count,saved:saveCommands.length>0,
  ...(snmpProfile?{snmpProfile:addUser?'configured':'existing'}:{}),
  ...(expectedAdmin.length?{verifiedInterfaces:expectedAdmin.length}:{})
 };
}
export function receiver(origin,source,job){let used=false;return event=>{const d=event.data;if(used||!source||event.source!==source||event.origin!==origin||d?.version!==1||d.type!=='running'||d.job!==job||typeof d.name!=='string'||d.name.length>100)return null;const plan=prepareRunning(d.config);used=true;return {...plan,rawConfig:d.config,name:d.name,prepared:d.prepared===true};};}
