'use strict';
/**
 * tests/crossing/lib/servers.cjs — where the test installations are. ONE home for that fact: PM/SIT-SERVERS.json in the docs repo (the same file toolset/sit-servers.cjs reads);
 * this pack keeps NO address of its own (25 Dec 2026: its old list named four boxes that were no longer ours).
 * OWNS      reading the servers file · turning an installation name into host / domain / ip / compose project
 * CALLED BY lib/topology.cjs
 * FLOW      file = SIT_SERVERS_FILE || C:/dev/PM/SIT-SERVERS.json (servers.fixture.json for the offline test) → only sit-* boxes whose role is not uat
 */
const fs = require('fs');
const path = require('path');

const FILE = process.env.SIT_SERVERS_FILE || path.join('C:/dev', 'PM', 'SIT-SERVERS.json');

/** name → { host, domain, ip, project } for every box this pack may touch */
function read(file) {
  const out = {};
  for (const box of JSON.parse(fs.readFileSync(file || FILE, 'utf8')).servers) {
    if (!/^sit-[a-z0-9]+$/.test(box.name) || box.role === 'uat' || !box.web_base) continue;
    const host = new URL(box.web_base).hostname.toLowerCase();
    out[box.name] = { host, domain: host, ip: box.ip, project: box.project };
  }
  return out;
}

module.exports = { FILE, read };
