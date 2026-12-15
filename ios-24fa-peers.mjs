// Only rewrite the reviewed interface labels, keyed by source host and local
// port. A member selected on this console tells us nothing about the remote
// stack. Keep the remote switch name and port number without a member prefix.
const peers = new Map();
function peer(host, port, source, target) {
  const key = host + '/' + port;
  if (!peers.has(key)) peers.set(key, new Map());
  peers.get(key).set(source, target);
}

for (const n of [1, 2]) {
  const core = 'SW-BRU-CORE' + n;
  const other = 'SW-BRU-CORE' + (3 - n);
  peer(core, 1, 'P2P_naar_FW_BRU_ethernet1/' + (n + 1), 'P2P_naar_FW-BRU_ethernet1/' + n);
  peer(core, 1, 'P2P_naar_FW_BRU_ethernet1/' + n, 'P2P_naar_FW-BRU_ethernet1/' + n);
  for (const local of [47, 48]) {
    peer(core, local, `LACP_Po1_naar_${other}_Gi0/0/47-48`, `LACP_Po1_naar_${other}_poorten_47-48`);
    peer(core, local, `Po1_${other}_Gi0/0/47-48`, `Po1_${other}_poorten_47-48`);
  }
  for (const access of [1, 2]) {
    const port = access + 2;
    peer('SW-BRU-ACC' + access, n + 22, `TRUNK_naar_${core}_Gi0/0/${port}`, `TRUNK_naar_${core}_poort_${port}`);
  }
}

for (const [site, other, oldPort, port] of [['CHI', 'NY', 3, 1], ['NY', 'CHI', 2, 2]]) {
  peer('S-' + site, 24, `TRUNK_naar_R_${site}_FastEthernet0/1`, `TRUNK_naar_R-${site}_Gi0/0/1`);
  peer('S-' + site, 24, `TRUNK_naar_R_${site}_GigabitEthernet0/1`, `TRUNK_naar_R-${site}_Gi0/0/1`);
  peer('R-' + site, 0, `P2P_naar_FW_NY_ethernet1/${oldPort} | GNS3 FW-NY:ethernet1/${oldPort}`,
    `P2P_naar_FW-NY_ethernet1/${port}`);
  if (oldPort !== port) {
    peer('R-' + site, 0, `P2P_naar_FW_NY_ethernet1/${port} | GNS3 FW-NY:ethernet1/${port}`,
      `P2P_naar_FW-NY_ethernet1/${port}`);
  }
  peer('R-' + site, 1, `TRUNK_naar_S_${site}_Fa0/24 | GNS3 S-${site}:GigabitEthernet3/3`,
    `TRUNK_naar_S-${site}_Fa0/24`);
  peer('R-' + site, 1, `TRUNK_naar_S_${site}_Fa0/24 | GNS3 S-${site}:FastEthernet0/24`,
    `TRUNK_naar_S-${site}_Fa0/24`);
  peer('R-' + site, 2, `P2P_naar_R_${other}_Gi0/2 | GNS3 R-${other}:GigabitEthernet0/2`,
    `P2P_naar_R-${other}_Gi0/0/2`);
}

for (const [local, site, port] of [[0,'NY',3], [1,'NY',4], [2,'BRU',3], [3,'BRU',4]]) {
  const reserve = port === 4 ? '_RESERVE' : '';
  peer('R-PROVIDER', local, `P2P_naar_FW_${site}${reserve} | GNS3 FW-${site}:ethernet1/${port + 1}`,
    `P2P_naar_FW-${site}_ethernet1/${port}${reserve}`);
  peer('R-PROVIDER', local, `P2P_naar_FW_${site}${reserve} | GNS3 FW-${site}:ethernet1/${port}`,
    `P2P_naar_FW-${site}_ethernet1/${port}${reserve}`);
}

export function physicalPeerDescription(hostname, port, line) {
  const match = /^([ \t]+description[ \t]+)(\S.*?)([ \t]*)$/i.exec(line);
  if (!match || typeof hostname !== 'string') return line;
  const host = hostname.trim().toUpperCase().replace(/^R-CHI1$/, 'R-CHI');
  const label = peers.get(host + '/' + port)?.get(match[2]);
  return label ? match[1] + label + match[3] : line;
}
