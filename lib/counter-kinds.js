// @stage tested
// CALLED BY routes/chits.js (sendSeller stamps; checkCounterInvoice adopts)
// CARD      14-accounting/README
// @stage-note AG-F-01 (walk AG, UAE; AU the same): a till bill that carries no `_cb.kinds` posted every 0% line to plain Sales, so VAT 201 Box 4 / 5 (BAS G3 / G2) read 0. The server now reads the kind from the catalogue.
'use strict';
/**
 * counter-kinds.js — THE SERVER DOES NOT TRUST THE CLIENT FOR THE TAX KIND (AG-F-01, 21 Nov 2026).
 *
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the one rule for a counter bill's supply kinds (zero-rated · exempt · GST-free · input-taxed): the kind of each line is the CATALOGUE's, read through the
 *           reader the online sale uses (tax-lines.itemOf + resolveItem — the slab the product resolves to, its `tax_kind` / `nil_kind`). Two steps, one rule:
 *             stamp(lines, shelf, { note })  at send: each line the catalogue names takes the catalogue's kind; the client's own kind on a line the catalogue rates above 0 comes off;
 *                                            a line the catalogue is silent on (not found, or a 0% slab nobody answered) keeps what the client sent. A credit NOTE is fill-only: it
 *                                            carries the original bill's kind (the till's retKindOf), so only a missing kind is filled.
 *             adopt(invoice, server)         the invoice's `_cb.kinds` (what the books read: books-hooks byRateOf) takes the kinds of the server's own check compute (tax-copy serverCheckOf,
 *                                            the same engine over the stamped lines): a kind missing or different is set, and each change is one sentence in `_cb.notes` — the warning on the bill.
 *           No figure is touched: the issued amounts stand (the owner 2 Oct: computed once, read everywhere); only the kind tag that says which ledger and return box the 0% lands on.
 * CALLED BY routes/chits.js sendSeller (stamp), checkCounterInvoice (adopt)
 * FLOW      line_items + shelf ──▶ stamp ──▶ stamped line_items (+ changes) ──▶ tax-copy serverCheckOf ──▶ adopt(invoice, check.server_kinds, changes) ──▶ invoice._cb.kinds + _cb.notes
 */
const taxLines = require('./tax-lines');

/** the engine's own spelling of a named kind (lib/tax.js: trim, lower case, "-" → "_") */
const spell = (word) => String(word == null ? '' : word).trim().toLowerCase().replace(/-/g, '_');
/** the kind word a line names today: `tax_kind`, else the legacy `supply_kind`; '' when none */
const lineKind = (line) => spell(line && (line.tax_kind || line.supply_kind));

/**
 * stamp(lines, shelf, { note }) → { lines, changes } — `changes` is [{ line (0-based), from, to }] (from/to are kind words, '' for none), empty when the client was right.
 * Pure over the shelf the route already read (no query). A line whose catalogue answer cannot be read leaves the line as sent.
 */
function stamp(lines, shelf, options) {
  const find = taxLines.itemOf(shelf),
    changes = [],
    fillOnly = !!(options && options.note);
  const stamped = (Array.isArray(lines) ? lines : []).map((line, index) => {
    if (!line || typeof line !== 'object' || line.removed) return line;
    const itemData = find(line);
    if (!itemData) return line;
    const sent = lineKind(line);
    const to = catalogueKindOf(taxLines.resolveItem(itemData, shelf), sent);
    if (to === sent || (fillOnly && noteKeepsLine(line, sent))) return line;
    changes.push({ line: index, from: sent, to });
    return withKind(line, to);
  });
  return { lines: stamped, changes };
}
/** the kind the catalogue gives a line: its own word; else '' for a rated product (a rated product has no 0% kind); else what the client sent */
function catalogueKindOf(resolved, sent) {
  const rated = resolved.rate !== null && resolved.rate !== undefined && Number(resolved.rate) > 0;
  return spell(resolved.tax_kind) || (rated ? '' : sent);
}
/** a note fills only a missing kind, and only on a line the original bill took no tax on */
function noteKeepsLine(line, sent) {
  return !!(sent || Number(line.gst_rate || line.rate || 0) !== 0);
}
/** a copy of the line carrying the kind in `tax_kind` (the legacy `supply_kind` comes off; '' removes the kind) */
function withKind(line, kind) {
  const out = Object.assign({}, line);
  delete out.supply_kind;
  if (kind) out.tax_kind = kind;
  else delete out.tax_kind;
  return out;
}

/**
 * adopt(invoice, serverKinds, changes) → the sentences added to `_cb.notes` ([] when the invoice already named the server's kinds).
 * `serverKinds` is `_cb.kinds` of the server's compute over the stamped lines; undefined when the check could not run (nothing is touched).
 * A line the server names gets the server's row; a line the catalogue took the client's kind off (`changes[].to === ''`) loses it; every other carried row stays.
 */
function adopt(invoice, serverKinds, changes) {
  if (!invoice || typeof invoice !== 'object' || !Array.isArray(serverKinds)) return [];
  const cb = invoice._cb || {}; /* an invoice with no _cb stays without one unless there is something to say */
  const carried = new Map((Array.isArray(cb.kinds) ? cb.kinds : []).filter(Boolean).map((row) => [Number(row.line), row]));
  const said = [];
  serverKinds.forEach((row) => {
    const had = carried.get(Number(row.line));
    if (had && spell(had.kind) === spell(row.kind)) return;
    carried.set(Number(row.line), row);
    said.push('Line ' + (Number(row.line) + 1) + (had ? ': the till sent "' + spell(had.kind) + '", the catalogue says "' + spell(row.kind) + '"; the catalogue\'s kind is used.' : ': the till sent no tax kind; "' + spell(row.kind) + '" is taken from the catalogue.'));
  });
  (changes || []).filter((change) => !change.to && carried.has(change.line)).forEach((change) => {
    carried.delete(change.line);
    said.push('Line ' + (change.line + 1) + ': the till sent "' + spell(change.from) + '", the catalogue rates this product above 0%; the kind is taken off.');
  });
  if (!said.length) return [];
  invoice._cb = cb;
  const kinds = Array.from(carried.values()).sort((a, b) => Number(a.line) - Number(b.line));
  if (kinds.length) cb.kinds = kinds;
  else delete cb.kinds;
  cb.notes = (Array.isArray(cb.notes) ? cb.notes : []).concat(said);
  return said;
}

/** zeroRated(lines, shelf) → the lines, each 0% one saying why from its product (stamp's rule); a line with a rate is left alone, a reason would bill it at 0% */
function zeroRated(lines, shelf) {
  if (!shelf) return lines;
  const stamped = stamp(lines, shelf).lines;
  return lines.map((line, index) => (line.gst_rate != null && Number(line.gst_rate) === 0 ? stamped[index] : line));
}

module.exports = { stamp, adopt, lineKind, zeroRated };
