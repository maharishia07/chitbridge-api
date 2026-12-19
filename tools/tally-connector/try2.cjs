/*
 * OWNS      posts the first two Tally test catalogue products to /api/products/bulk and prints the answer
 * CALLED BY by hand: node tools/tally-connector/try2.cjs
 * CARD      23-connectors-and-integrations/erp-ingest-and-hand-off
 * FLOW      reads connector.json and the test catalogue, posts two items, prints the status and the first 900 characters
 */
const c = require('./connector.json');
const all = require('../seed/tallytest-catalogue.json');
(async () => {
  const r = await fetch(c.api + '/api/products/bulk', { method: 'POST',
    headers: { 'X-Api-Key': c.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: all.slice(0, 2) }) });
  const t = await r.text();
  console.log('HTTP', r.status);
  console.log(t.slice(0, 900));
})();
