'use strict';
/**
 * tests/bank-rule-autopost-schema.realstack.cjs - b982 on a REAL Postgres as cb_app (RLS on): what the database itself holds about rules that post.
 *   a rule cannot be on without a limit; the run record is add-only; one bank line is posted by a rule once, ever; another business reads nothing.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rule-autopost-schema.realstack.cjs   (needs b980 and b982)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
const path = require('path');
const crypto = require('crypto');
const { query, withEntity } = require(path.join(__dirname, '..', 'db'));

const EXPECTED = 7; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 500) : '')); } };
const RUN = 'as' + (Date.now() % 1e10).toString(36).padStart(6, '0');
/** what the database said to one statement of one business: '' when it took it, else its error code */
const tried = (biz, sql, params) => withEntity(biz, (h) => h.query(sql, params)).then(() => '', (failure) => String(failure.code));

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id", [bridgeId, 'Autopost ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return identity.identity_id;
}

async function main() {
  const M = await business('m'), N = await business('n');
  const rule = crypto.randomUUID(), person = crypto.randomUUID(), ref = 'bank:' + 'a'.repeat(24) + '-1';
  await withEntity(M, (h) => h.query("INSERT INTO bank_rule (entity_id, rule_id, side, when_json, answer, pack) VALUES ($1, $2, 'out', '{}'::jsonb, '{}'::jsonb, 'AU@1.0.0')", [M, rule]));
  const on = (limit) => tried(M, 'UPDATE bank_rule SET auto_at = now(), auto_by = $3, auto_max_minor = $4, auto_max_currency = $5 WHERE entity_id = $1 AND rule_id = $2', [M, rule, person, limit, limit === null ? null : 'AUD']);
  const noLimit = await on(null);
  ok('a rule cannot be on without a limit', noLimit === '23514', noLimit);
  ok('with a limit it can', (await on(2200)) === '');
  const add = (entry) => tried(M, 'INSERT INTO bank_rule_run (entity_id, entry_id, line_ref, rule_id, rule_made_at, answer, limit_minor, amount_minor, currency, allowed_by, posted_by) VALUES ($1, $2, $3, $4, now(), \'{}\'::jsonb, 2200, 1000, \'AUD\', $5, $5)', [M, entry, ref, rule, person]);
  ok('one record of one line is taken', (await add(crypto.randomUUID())) === '');
  const twice = await add(crypto.randomUUID());
  ok('a second record of the same line is refused: once, ever', twice === '23505', twice);
  const changed = await tried(M, 'UPDATE bank_rule_run SET amount_minor = 1 WHERE entity_id = $1', [M]);
  ok('the record cannot be changed', changed === '42501', changed);
  const removed = await tried(M, 'DELETE FROM bank_rule_run WHERE entity_id = $1', [M]);
  ok('nor deleted', removed === '42501', removed);
  const theirs = await withEntity(N, (h) => h.query('SELECT count(*)::int AS n FROM bank_rule_run'));
  ok('another business reads none of it', theirs.rows[0].n === 0, theirs.rows[0].n);
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
