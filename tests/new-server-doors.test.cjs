#!/usr/bin/env node
// @guard
/**
 * tests/new-server-doors.test.cjs — PLT-126: a server built by the set-up alone must have every database door the api asks for at boot. Offline, no database.
 * CARD   28-platform-and-operations/fresh-db-check
 * OWNS   (1) each boot door is made by the baseline or a chain file, never only by a hand-run RUN- file; (2) b981 carries the text of the RUN file it takes over and leaves a door that is there;
 *        (3) tools/fresh-db-check bootRefused asks the api's own boot questions as cb_app and refuses when a door is missing. The real build is the CI jobs fresh-db and integration.
 */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { chainFiles } = require('../tools/migrate.cjs');
const { bootRefused } = require('../tools/fresh-db-check.cjs');
const { ENTITY_DOORS, SIGNIN_SQL } = require('../lib/db-role');

const MIGRATIONS = path.join(__dirname, '..', 'migrations');
const read = (name) => fs.readFileSync(path.join(MIGRATIONS, name), 'utf8');
/** the SQL without its comments: a door named in a comment is not a door made */
const live = (text) => text.replace(/--[^\n]*/g, '');
let checks = 0;
const it = async (what, run) => {
  await run();
  checks++;
  console.log('  ok  ' + what);
};

const SIGNIN_DOOR = /to_regprocedure\('([^']+)'\)/.exec(SIGNIN_SQL)[1];
const BOOT_DOORS = [SIGNIN_DOOR, ...ENTITY_DOORS];
const nameOf = (door) => door.split('(')[0];
const makes = (text, door) => new RegExp('CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+' + nameOf(door).replace('.', '\\.') + '\\s*\\(', 'i').test(live(text));

const CHAIN_DOORS = 'b981_entity_schemas_doors.sql';
const HAND_RUN = 'RUN-2026-11-14-b861-entity-schemas-fns.sql';
/** the bodies between $fn$ marks, in file order */
const bodiesOf = (name) => [...live(read(name)).matchAll(/\$fn\$([\s\S]*?)\$fn\$/g)].map((found) => found[1].trim());

/** a stand-in database: cb_app, bound by row security, with the doors given; `asked` keeps the statements */
function database(doors, asked = []) {
  return async (text, values) => {
    asked.push(text);
    if (/rolbypassrls/.test(text)) return { rows: [{ current_user: 'cb_app', session_user: 'postgres', rolsuper: false, rolbypassrls: false }] };
    if (text === SIGNIN_SQL) return { rows: [{ present: doors.includes(SIGNIN_DOOR), may_run: doors.includes(SIGNIN_DOOR) }] };
    if (values) return { rows: values[0].map((sig) => ({ sig, present: doors.includes(sig), may_run: doors.includes(sig) })) };
    return { rows: [] };
  };
}

(async () => {
  const built = ['000_baseline_2026-10-21.sql', ...chainFiles()].map(read);
  for (const door of BOOT_DOORS) {
    await it('the set-up makes ' + door, () => assert(built.some((text) => makes(text, door)), door + ' is asked for at boot and made by no baseline or chain file: a new server would not start'));
  }
  await it('the chain runs b981', () => assert(chainFiles().includes(CHAIN_DOORS)));
  await it('b981 carries the two bodies of the hand-run file', () => {
    assert.strictEqual(bodiesOf(CHAIN_DOORS).length, 2);
    assert.deepStrictEqual(bodiesOf(CHAIN_DOORS), bodiesOf(HAND_RUN));
  });
  await it('b981 leaves a door that is there: no DROP, no REPLACE, each made only when missing', () => {
    const text = live(read(CHAIN_DOORS));
    assert(!/\bDROP\b|OR\s+REPLACE/i.test(text));
    for (const door of ENTITY_DOORS) assert(text.includes("IF to_regprocedure('" + door + "') IS NULL THEN"), door);
  });
  await it('b981 names a door whose stored body is another one: its two md5 values are those of its own bodies', () => {
    const text = live(read(CHAIN_DOORS));
    const md5 = (body) => crypto.createHash('md5').update(body.replace(/\s+/g, ' ').trim()).digest('hex');
    const kept = [...text.matchAll(/\('(ops\.[^']+)', '([0-9a-f]{32})'\)/g)].map((found) => [found[1], found[2]]);
    assert.deepStrictEqual(kept, bodiesOf(CHAIN_DOORS).map((body, place) => [ENTITY_DOORS[place], md5(body)]));
    assert(/RAISE WARNING 'b981: %/.test(text), 'a WARNING: tools/migrate.cjs prints those, it drops a NOTICE');
  });
  await it('both are definers with an empty search_path, closed to PUBLIC and open to cb_app', () => {
    const text = live(read(CHAIN_DOORS));
    assert.strictEqual((text.match(/SECURITY DEFINER/g) || []).length, 2);
    assert.strictEqual((text.match(/SET search_path = ''/g) || []).length, 2);
    for (const door of ENTITY_DOORS) {
      assert(text.includes('REVOKE ALL ON FUNCTION ' + door + ' FROM PUBLIC;') && text.includes('GRANT EXECUTE ON FUNCTION ' + door + ' TO cb_app;'), door);
    }
  });
  await it('all doors there: the api would start, and the questions were asked as cb_app', async () => {
    const asked = [];
    assert.strictEqual(await bootRefused(database(BOOT_DOORS, asked)), false);
    assert.strictEqual(asked[0], 'SET ROLE cb_app');
  });
  for (const door of BOOT_DOORS) {
    await it('without ' + door + ' the build is refused', async () => assert.strictEqual(await bootRefused(database(BOOT_DOORS.filter((other) => other !== door))), true));
  }
  console.log('\n  ' + checks + ' checks');
})().catch((failure) => {
  console.error('  ✗ FAIL ' + failure.message);
  process.exitCode = 1;
});
