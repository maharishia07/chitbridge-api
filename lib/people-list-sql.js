'use strict';
/**
 * lib/people-list-sql.js — the ONE statement of GET /api/people: the shop's human people (not removed), the owner's handle and the shop's country, with who gave each person's last first code.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      listQuery(entity) → { text, params } for readBatch (ONE trip) · split out of routes/people.js unchanged (PPL-59), so the route file stays small
 * CALLED BY routes/people.js GET /
 * FLOW      routes/people.js ──▶ listQuery ──▶ readBatch (the shop's own scope) ──▶ lib/people.view
 * CARD      17-people-employees-hr-and-payroll/people-list-with-may-why
 */
const people = require('./people');

/** the list statement for one shop: access_level / whole_entity are b173 columns read with to_jsonb-safe casts, so a shop that has not had them yet still answers (the level then comes from the old hat, lib/access.js) */
const listQuery = (entity_id) => ({
  text: `SELECT i.identity_id, i.display_name, i.actor_key, i.user_id, i.actor_role, i.phone, i.hat, i.break_status,
              i.can_see_costs, i.current_task_count, i.last_active_at, i.delegate_actor_id,
              (i.access_level::text) AS access_level, ((i.whole_entity::text)::boolean) AS whole_entity,
              i.email, (i.email IS NOT NULL AND i.email <> '') AS has_email,
              e.user_id AS entity_handle, e.country AS entity_country, ${people.firmSql('e')} AS entity_firm,
              ci.at AS code_at, ci.by_name AS code_by, ci.channel AS code_channel
         FROM identities e
         LEFT JOIN identities i ON i.parent_entity_id = e.identity_id AND ${people.peopleSql('i')}
         LEFT JOIN LATERAL (
              SELECT ev.at, ev.after_value->>'channel' AS channel, g.display_name AS by_name
                FROM access_events ev LEFT JOIN identities g ON g.identity_id = ev.changed_by
               WHERE ev.subject_identity_id = i.identity_id AND ev.action = 'code_issued'
               ORDER BY ev.at DESC LIMIT 1) ci ON true
        WHERE e.identity_id = $1
        ORDER BY (i.break_status = 'deactivated'), i.display_name`,
  params: [entity_id]
});
module.exports = { listQuery };
