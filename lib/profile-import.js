/**
 * lib/profile-import.js — WHAT AN IMPORT LEAVES THE SHOP PROFILE HOLDING, before it is written: the incoming fields merged over the held ones, then raised by the checks.
 * OWNER     cb-connect
 * RISK      personal-data
 * OWNS      settled(current, incoming, asOf) → { values, written, kept }
 * CALLED BY routes/integrations.js POST /profile
 * FLOW      profile-map merge → assess → a rung the checks earn is kept → a value the map derives is added where none was sent
 * CARD      23-connectors-and-integrations/tally-connector
 */
'use strict';
const profileMap = require('./profile-map');

/** a GSTIN with a good check digit becomes 'checked', and so on: the rung the checks give, where it is higher than the one that came */
function raised(values, checked) {
  for (const key of Object.keys(values))
    if (checked[key] && checked[key].rung && profileMap.rank(checked[key].rung) > profileMap.rank(values[key].rung)) values[key].rung = checked[key].rung;
}
/** what the map works out from the others (the state from the tax number) is added where the field is empty */
function derived(values, checked, asOf) {
  for (const [key, field] of Object.entries(checked))
    if (field.derived && !values[key]) values[key] = { value: field.value, source: field.source, as_of: asOf, rung: field.rung || 'declared' };
}

function settled(current, incoming, asOf) {
  const merged = profileMap.merge(current, incoming);
  const checked = profileMap.assess(merged.values).fields;
  raised(merged.values, checked);
  derived(merged.values, checked, asOf);
  return merged;
}

module.exports = { settled };
