// @stage tested
// @stage-note [COMPLIANCE] what a paper's record said before it was saved again (built, not run)
// CARD  21-compliance-attestation-and-trade/README
// ID    LIB
'use strict';
/**
 * lib/paper-history.js - the earlier records of a shop's papers (CMP-62, table compliance_paper_history, b974).
 * OWNS      there · keep(client, entity, key, next) · unmoved(client, entity, key, seen) · reading(read) with EARLIER (the read's two SQL pieces) · putBack(entity, standard_key, doc_key, seen)
 * CALLED BY lib/readiness.js (gatherDocument writes, gatheredFor reads) · routes/governance.js (POST /compliance/restore)
 * FLOW      a save ──▶ keep() copies the row as it stands, in the save's own transaction ──▶ the upsert. Nothing changed = nothing kept.
 * OWNER     cb-compliance
 * RISK      trust: a paper's proof must not be lost by saving over it
 * ⚠️ A database without the table still saves: the log says that no history could be kept. A lookup that fails is not that: the save and the put-back are refused.
 */
const { withEntity } = require('../db');
const log = require('./logger');

const TABLE = 'compliance_paper_history';
/** true or false as the database says; a lookup that fails refuses, so a paper is never saved over without its history */
const there = () => require('./schema').hasTable(TABLE, { strict: true }).catch((err) => { throw notRead(err); });

/** a read this write depends on did not answer: nothing is changed, the caller tries again */
function notRead(cause) {
  log.fellBack('paper-history: a read failed — the paper is not changed', cause);
  return Object.assign(new Error('The record could not be read just now, so nothing was changed. Try again.'), { status: 503, code: 'PAPER_NOT_READ' });
}

/** the row as it stands, copied before it is replaced; `next` = what the save brings. The signed-in actor is the one db.withEntity set */
const KEEP = `INSERT INTO compliance_paper_history (entity_id, standard_key, doc_key, evidence_ref, valid_until, status, verification, gathered_at, replaced_by)
  SELECT entity_id, standard_key, doc_key, evidence_ref, valid_until, status, verification, gathered_at,
         CASE WHEN current_setting('app.current_actor', true) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F-]{27}$' THEN current_setting('app.current_actor', true)::uuid END
    FROM entity_compliance
   WHERE entity_id = $1 AND standard_key = $2 AND doc_key = $3
     AND (evidence_ref IS DISTINCT FROM $4 OR valid_until IS DISTINCT FROM $5::date OR status IS DISTINCT FROM $6
          OR ($7::jsonb <> '{}'::jsonb AND verification IS DISTINCT FROM $7::jsonb))
     FOR UPDATE`;

async function keep(client, entity, { standard_key, doc_key }, next) {
  await client.query(KEEP, [entity, standard_key, doc_key, next.evidence_ref, next.valid_until, next.status, JSON.stringify(next.verification)]);
}

/** joined to the read of the held papers, so "earlier" costs no second round trip */
const EARLIER = {
  columns: ', earlier.valid_until AS earlier_until, earlier.replaced_at AS earlier_at',
  join: `LEFT JOIN LATERAL (SELECT valid_until, replaced_at FROM compliance_paper_history h
           WHERE h.entity_id = held.entity_id AND h.standard_key = held.standard_key AND h.doc_key = held.doc_key
           ORDER BY h.replaced_at DESC LIMIT 1) earlier ON true`
};

const LATEST = `SELECT evidence_ref, to_char(valid_until, 'YYYY-MM-DD') AS valid_until, status, verification, replaced_at FROM compliance_paper_history
        WHERE entity_id = $1 AND standard_key = $2 AND doc_key = $3 ORDER BY replaced_at DESC LIMIT 1`;

/** the latest earlier record is still the one the caller saw (to the millisecond, as it was sent) */
const isSeen = (row, seen) => Boolean(row) && new Date(row.replaced_at).getTime() === Date.parse(seen);
const moved = () => Object.assign(new Error('This paper has changed since you saw it, so nothing was changed. Look at it again.'), { status: 409, code: 'EARLIER_CHANGED' });

/** inside the save's own transaction: the paper's row is held, then the history is asked again, so of two put-backs one changes it and one is refused */
async function unmoved(client, entity, { standard_key, doc_key }, seen) {
  await client.query('SELECT 1 FROM entity_compliance WHERE entity_id = $1 AND standard_key = $2 AND doc_key = $3 FOR UPDATE', [entity, standard_key, doc_key]);
  const latest = await client.query(LATEST, [entity, standard_key, doc_key]);
  if (!isSeen(latest.rows[0], seen)) throw moved();
}

/* asked of the read itself, not of the catalogue first: a shop's readiness read spends no statement on finding out */
const NONE = { columns: '', join: '' };
let absentUntil = 0;
/** read(pieces) with the earlier record joined; a database without the table is read without it, and asked again after a minute, as lib/schema does */
async function reading(read) {
  if (Date.now() < absentUntil) return read(NONE);
  try {
    return await read(EARLIER);
  } catch (e) {
    if (e.code !== '42P01') throw e; /* undefined_table: b974 is not in this database */
    absentUntil = Date.now() + 60000;
    return read(NONE);
  }
}

const nothing = () => Object.assign(new Error('There is no earlier record of this paper, so nothing was changed.'), { status: 409, code: 'NOTHING_EARLIER' });

/** the latest earlier record, when it is the one the caller saw, is made current again through the one writer: the current one is kept in turn, nothing is deleted */
async function putBack(entity, standard_key, doc_key, seen) {
  if (!(await there())) throw nothing();
  const found = await withEntity(entity, (client) => client.query(LATEST, [entity, standard_key, doc_key]));
  const earlier = found.rows[0];
  if (!earlier) throw nothing();
  if (!isSeen(earlier, seen)) throw moved();
  /* trusted: the check comes from our own record, never from the caller */
  const { evidence_ref, valid_until, status, verification } = earlier;
  const saved = await require('./readiness').gatherDocument(entity, { standard_key, doc_key, evidence_ref, valid_until, status, verification, trusted: true, seen });
  log.info('paper-history: an earlier paper record was put back', { entity_id: entity });
  return saved;
}

module.exports = { reading, there, keep, unmoved, notRead, EARLIER, putBack };
