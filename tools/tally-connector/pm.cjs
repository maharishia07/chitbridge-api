/*
 * OWNS      prints the profile-map answer of the integrations api for the connector in connector.json
 * CALLED BY by hand: node tools/tally-connector/pm.cjs
 * CARD      23-connectors-and-integrations/erp-ingest-and-hand-off
 * FLOW      reads connector.json, calls the profile-map route, prints each field with its source or MISSING
 */
const c = require('./connector.json');
fetch(c.api + '/api/integrations/profile-map', { headers: { 'X-Api-Key': c.key } })
  .then(r => r.json()).then(j => {
    const f = j.fields || {};
    for (const k of Object.keys(f))
      console.log((k + '                  ').slice(0, 20), '=', JSON.stringify(f[k].value), f[k].missing ? '  <== MISSING' : ('  (' + f[k].rung + ' / ' + f[k].source + ')'));
  }).catch(e => console.log('ERR', e.message));
