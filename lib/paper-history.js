// @stage tested
// @stage-note [COMPLIANCE] what a paper's record said before it was saved again (built, not run)
// CARD  21-compliance-attestation-and-trade/README
// ID    LIB
'use strict';
/**
 * lib/paper-history.js - the earlier records of a shop's papers (CMP-62, table compliance_paper_history, b974).
 * OWNS      there · keep(client, entity, key, next) · reading(read) with EARLIER (the read's two SQL pieces) · putBack(entity, standard_key, doc_key)
 * CALLED BY lib/readiness.js (gatherDocument writes, gatheredFor reads) · routes/governance.js (POST /compliance/restore)
 * FLOW      a save ──▶ keep() copies the row as it stands, in the save's own transaction ──▶ the upsert. Nothing changed = nothing kept.
 * OWNER     cb-compliance
 * RISK      trust: a paper's proof must not be lost by saving over it
 * ⚠️ A database without the table still saves: the log says that no history could be kept.
 */
const { withEntity } = require('../db');
const log = require('./logger');

const TABLE = 'compliance_paper_history';
const there = () => require('./schema').hasTable(TABLE);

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

/* asked of the read itself, not of the catalogue first: a shop's readiness read spends no statement on finding out */
const NONE = { columns: '', join: '' };
let absent = false;
/** read(pieces) with the earlier record joined; a database without the table is read without it, and remembered */
async function reading(read) {
  if (absent) return read(NONE);
  try {
    return await read(EARLIER);
  } catch (e) {
    if (e.code !== '42P01') throw e; /* undefined_table: b974 is not in this database */
    absent = true;
    return read(NONE);
  }
}

const nothing = () => Object.assign(new Error('There is no earlier record of this paper, so nothing was changed.'), { status: 409, code: 'NOTHING_EARLIER' });

/** the latest earlier record is made current again, through the one writer: the current one is kept in turn, nothing is deleted */
async function putBack(entity, standard_key, doc_key) {
  if (!(await there())) throw nothing();
  const found = await withEntity(entity, (client) =>
    client.query(
      `SELECT evidence_ref, to_char(valid_until, 'YYYY-MM-DD') AS valid_until, status, verification FROM compliance_paper_history
        WHERE entity_id = $1 AND standard_key = $2 AND doc_key = $3 ORDER BY replaced_at DESC LIMIT 1`,
      [entity, standard_key, doc_key]
    )
  );
  const earlier = found.rows[0];
  if (!earlier) throw nothing();
  /* trusted: the check comes from our own record, never from the caller */
  await require('./readiness').gatherDocument(entity, Object.assign({ standard_key, doc_key, trusted: true }, earlier));
  log.info('paper-history: an earlier paper record was put back', { entity_id: entity });
}

module.exports = { reading, there, keep, EARLIER, putBack };
