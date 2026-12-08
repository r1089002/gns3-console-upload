const setting = line => line.trim().replace(/[ \t]+/g, ' ').toLowerCase();
const indentation = line => /^[ \t]*(?=\S)/.exec(line)?.[0];

export function makeSwitchAdminExplicit(lines, ports) {
 const interfaceAdmin = {};
 let added = 0;
 for (const port of ports) {
  port.index += added;
  const first = port.index + 1;
  let end = first;
  while (end < lines.length && !/^\S/.test(lines[end])) end++;
  const indent = lines.slice(first,end).map(indentation).find(value => value !== undefined) ?? ' ';
  let insertAt = end;
  let previousDirect = first;
  let enabled;

  for (let index = first; index < end; index++) {
   const command = setting(lines[index]);
   if (!command || command.startsWith('!')) continue;
   if (indentation(lines[index]) !== indent) {
    // A command before a nested mode still runs in interface configuration mode.
    insertAt = Math.min(insertAt,previousDirect);
    continue;
   }
   if (command === 'exit' || command === 'end') {
    insertAt = Math.min(insertAt,index);
    break;
   }
   previousDirect = index;
   if (/^(?:no |default )?shutdown$/.test(command)) {
    const active = command !== 'shutdown';
    if (enabled !== undefined && enabled !== active)
     throw Error(`Tegenstrijdige shutdown-opdrachten in ${port.name}.`);
    enabled = active;
   }
  }
  interfaceAdmin[port.name] = enabled ?? true;
  if (enabled === undefined) {
   while (insertAt > first && !lines[insertAt - 1].trim()) insertAt--;
   lines.splice(insertAt,0,indent + 'no shutdown');
   added++;
  }
 }
 return interfaceAdmin;
}

export function shortIOSPort(name) {
 return name.replace(/^(?:FastEthernet|Fa)/i,'Fa').replace(/^(?:GigabitEthernet|Gi)/i,'Gi')
  .replace(/^(?:Port-channel|Po)/i,'Po');
}
