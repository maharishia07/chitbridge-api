'use strict';
/**
 * tests/net114-one-door.test.cjs — NET-114 guard: a connection is ended through ONE door (lib/books-grant-connection endingConnection). A new write that disconnects or deletes a connection, or re-roots a branch,
 * outside that door fails here; and the one rule of a live grant keeps reading the ended connection.
 */
const fs = require('fs'), path = require('path'), assert = require('assert');
const API = path.join(__dirname, '..');
const files = (dir) => fs.readdirSync(path.join(API, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir + '/' + e.name) : /\.c?js$/.test(e.name) ? [dir + '/' + e.name] : []));
const ENDS = /state\s*=\s*'disconnected'|DELETE\s+FROM\s+(public\.)?cb_edge|UPDATE\s+cb_entity\s+SET\s+path/i;
const WRITES = /\b(UPDATE|DELETE)\b/i;
/* the read rule itself names the state; every other line that writes one is an ending */
const ending = ['src', 'lib', 'routes'].flatMap(files).filter((f) => fs.readFileSync(path.join(API, f), 'utf8').split('\n').some((line) => ENDS.test(line) && WRITES.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)));
assert.deepStrictEqual(ending, ['lib/network-tree.js', 'src/services/network.js'], 'a connection is ended somewhere new: route it through endingConnection (NET-114)');
/* the JOIN lives in lib/network-tree (joinTree): that file moves a path there and nowhere else, and ends nothing */
const tree = fs.readFileSync(path.join(API, 'lib/network-tree.js'), 'utf8');
const moves = (text) => (text.match(/update\s+cb_entity\s+set\s+path/gi) || []).length;
assert.ok(!/state\s*=\s*'disconnected'|DELETE\s+FROM\s+(public\.)?cb_edge/i.test(tree), 'lib/network-tree ends no connection');
assert.strictEqual(moves(tree), moves(tree.slice(tree.indexOf('async function joinTree('), tree.indexOf('/** treeDoor('))), 'every path move of lib/network-tree is inside joinTree');
assert.strictEqual(moves(tree), 1, 'joinTree moves one path');
const net = fs.readFileSync(path.join(API, 'src/services/network.js'), 'utf8');
const disconnect = net.slice(net.indexOf('async function disconnect('), net.indexOf('// ---- reads ----'));
const door = disconnect.indexOf('.endingConnection(client, edge, by, async');
assert.ok(door > 0, 'disconnect goes through endingConnection');
/* approve() also moves a path (the JOIN), so the file-wide count is of the ending itself */
const ended = (text) => (text.match(/state='disconnected'/g) || []).length;
assert.strictEqual(ended(net), ended(disconnect), 'every ending in this file is inside disconnect');
for (const write of ["state='disconnected'", 'update cb_entity set path']) assert.ok(disconnect.indexOf(write) > door, write + ' is inside the door');
const grants = require(path.join(API, 'lib/books-grant.js'));
for (const [name, sql] of [['liveGrantSql', grants.liveGrantSql('g')], ['liveGrantSql (no alias)', grants.liveGrantSql()], ['endedSql', grants.endedSql('g')], ['stateColumnsSql', grants.stateColumnsSql('g')]]) {
  assert.ok(/e\.state = 'disconnected' AND e\.archived_at > /.test(sql), name + ' reads the ended connection');
}
console.log('net114-one-door: ok');
