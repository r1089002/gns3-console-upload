const REQUIRED_SETTINGS = ['switchport access vlan 999', 'switchport mode access', 'shutdown'];
const RANGE_SETTINGS = new Set([
  ...REQUIRED_SETTINGS, 'switchport nonegotiate', 'speed auto', 'duplex auto', 'no lldp transmit', 'no lldp receive',
]);

export function compactParkingRanges(lines, ports, prefix) {
  const groups = [];
  for (const {port, index} of ports) {
    let end = index + 1;
    while (end < lines.length && !/^\S/.test(lines[end])) end++;
    const settings = lines.slice(index + 1, end).join('\n').split('\n').map(line => line.trim()).filter(Boolean);
    if (!REQUIRED_SETTINGS.every(setting => settings.includes(setting)) ||
        settings.some(setting => !RANGE_SETTINGS.has(setting) && !/^description[ \t]+\S/.test(setting))) continue;

    let next = end;
    while (next < lines.length && /^[ \t]*!?[ \t]*$/.test(lines[next])) next++;
    if (next < lines.length && !/^[^\s!]/.test(lines[next])) continue;
    const key = settings.join('\n');
    const previous = groups.at(-1);
    if (previous?.next === index && previous.last + 1 === port && previous.key === key) {
      Object.assign(previous, {last:port, end, next});
    } else {
      groups.push({first:port, last:port, start:index, end, next, key, settings});
    }
  }

  const ranges = [];
  for (const {first, last, start, end, settings} of groups.reverse()) {
    if (first === last) continue;
    const command = `interface range ${prefix}${first} - ${last}`;
    const commandsSaved = (last - first) * (settings.length + 1) - 1;
    lines.splice(start, end - start, command, ...settings.map(setting => ' ' + setting), 'exit');
    ranges.unshift({command, commandsSaved});
  }
  return ranges;
}
