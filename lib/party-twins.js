'use strict';
/**
 * lib/party-twins.js — POSSIBLE DUPLICATE PARTIES on the one list (cold walk 2026-11-29, finding 5: "Bean Co Roasters" P-00003 and
 * "Bean Co Roasters Pty Ltd (SIT AU R5)" P-00004 were one supplier twice: a CSV move-in minted the first by name, the rail added the second by bridge id).
 * OWNER     cb-crm
 * RISK      read-only hint (never blocks, never merges; the merge is the owner's, PATCH merged_into, lib/party-fields checkMergeTarget)
 * FLOW      GET /api/crm/parties → crm.list → mark(shown, all) → each row's possible_duplicates
 * OWNS      nameKey(name) · twinsOf(parties) → Map party_id → [{ party_id, party_no, name, why: 'tax_id' | 'name' }]
 * CALLED BY lib/crm.js list (every live party of the shop, before paging, so a twin on another page is still named)
 * MATCH     MDM practice (ABN / tax id first, then the normalised name): the same tax id value in the same scheme · or the same name once case, spaces,
 *           punctuation, a trailing "(note)" and a legal suffix (pty ltd, limited, llp, pvt, inc ...) are dropped. A name of one short word alone is NOT a match key.
 * // CARD 11-crm-and-marketing/party-twins
 */
const SUFFIX = /\b(pty|proprietary|ltd|limited|llp|llc|inc|incorporated|pvt|private|co|company|corp|corporation|plc|fzco|fze|trust)\b/g;

/** nameKey(name) → the comparison key, or '' when too thin to compare (under 4 letters after the cut) */
function nameKey(name) {
  const folded = String(name == null ? '' : name)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(SUFFIX, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return folded.replace(/\s/g, '').length >= 4 ? folded : '';
}

/** taxKey(taxId) → 'SCHEME:VALUE' with spaces and dashes dropped, or '' */
const taxKey = (t) => (t && t.scheme && t.value ? String(t.scheme) + ':' + String(t.value).toUpperCase().replace(/[\s-]/g, '') : '');

/** twinsOf(parties) → Map party_id → its possible duplicates, by tax id first and then by name key */
function twinsOf(parties) {
  const byTax = new Map(),
    byName = new Map(),
    out = new Map();
  /** collect(map, key, party) → files the party under its key (no key, no entry) */
  /** collect(map, key, party) files the party under its key; no key, no entry */
  const collect = (map, key, p) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(p);
  };
  (parties || []).forEach((p) => {
    if (!p || !p.party_id) return;
    (p.tax_ids || []).forEach((t) => collect(byTax, taxKey(t), p));
    collect(byName, nameKey(p.legal_name || p.display_name), p);
    if (p.legal_name) collect(byName, nameKey(p.display_name), p);
  });
  /** note(map, reason) → every group of two or more parties under one key names the others as possible duplicates */
  const note = (map, reason) =>
    map.forEach((group) => {
      const ids = new Set(group.map((p) => p.party_id));
      if (ids.size < 2) return;
      group.forEach((p) => {
        const list = out.get(p.party_id) || [];
        group.forEach((q) => {
          if (q.party_id === p.party_id || list.some((x) => x.party_id === q.party_id)) return;
          list.push({ party_id: q.party_id, party_no: q.party_no || null, name: q.display_name, why: reason });
        });
        out.set(p.party_id, list);
      });
    });
  note(byTax, 'tax_id');
  note(byName, 'name');
  return out;
}

/** mark(shown, all) → sets item.possible_duplicates on each shown party, twins found among ALL live parties (a twin on another page is still named) */
function mark(shown, all) {
  const found = twinsOf(all);
  shown.forEach((item) => {
    item.possible_duplicates = found.get(item.party_id) || [];
  });
}

module.exports = { nameKey, twinsOf, mark };
