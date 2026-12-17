// IOS saved configs can omit the enabled DNS default and list a source binding
// before the interface it refers to. Serial uploads must create the interface first.
const BANNER = /^banner\s+\S+\s+(\^[A-Za-z@\[\]\\^_?]|.)(.*)$/i;
const SOURCE = /^ip domain([- ])lookup source-interface\s+(\S+)\s*$/i;
const LOOKUP = /^(?:no )?ip domain[- ]lookup\s*$/i;
const normalized = name => name.toLowerCase().replace(/^gigabitethernet/, 'gi').replace(/^fastethernet/, 'fa');

export function prepareIOSDns(config) {
  const lines = config.replace(/\r\n?/g, '\n').split('\n');
  const newline = config.includes('\r\n') ? '\r\n' : '\n';
  // Only normalize full IOS configurations, never a partial interface fragment.
  if (!lines.some(line => /^version\s+\S/.test(line)) || !lines.includes('end')) return config;
  const globals = [];
  let banner = null;
  for (const [index,line] of lines.entries()) {
    if (banner) {
      if (line.includes(banner)) banner = null;
      continue;
    }
    const marker = BANNER.exec(line);
    if (marker) {
      if (!marker[2].includes(marker[1])) banner = marker[1];
      continue;
    }
    if (/^\S/.test(line) && !line.startsWith('!')) globals.push({line,index});
  }
  const binding = globals.filter(({line}) => SOURCE.test(line));
  const nameServer = globals.find(({line}) => /^ip name-server\s+\S/i.test(line));
  const insertions = new Map();
  const removed = new Set();
  function insert(index, commands) {
    insertions.set(index, [...(insertions.get(index) ?? []), ...commands]);
  }
  if (nameServer && !globals.some(({line}) => LOOKUP.test(line))) {
    const dns = globals.find(({line}) => /^ip domain[- ](?:name|list|lookup)\b/i.test(line)) ?? nameServer;
    const separator = /^ip domain([- ])/.exec(dns.line)?.[1] ?? '-';
    insert(dns.index, [`ip domain${separator}lookup`]);
  }
  for (const {line,index} of binding) {
    const [, , name] = SOURCE.exec(line);
    const interfaces = globals.filter(({line}) => {
      const match = /^interface\s+(\S+)\s*$/i.exec(line);
      return match && normalized(match[1]) === normalized(name);
    });
    if (interfaces.length !== 1) throw Error(`DNS-broninterface ${name} staat niet eenduidig in de fysieke configuratie.`);
    const header = interfaces[0].index;
    if (header < index) continue;
    let targetEnd = header + 1;
    while (targetEnd < lines.length && (/^\s/.test(lines[targetEnd]) || !lines[targetEnd])) targetEnd++;
    const lastSetting = lines.slice(header + 1,targetEnd).findLast(line => line.trim());
    const alreadyExited = lastSetting?.trim() === 'exit';
    if (lines[targetEnd] === 'exit') targetEnd++;
    else if (!alreadyExited) insert(targetEnd,[' exit']);
    insert(targetEnd,[line]);
    removed.add(index);
  }
  return lines.flatMap((line,index) => [...(insertions.get(index) ?? []), ...(removed.has(index) ? [] : [line])]).join(newline);
}
