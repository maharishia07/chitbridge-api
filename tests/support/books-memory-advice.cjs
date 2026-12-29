/* The in-memory twin of the payment-advice reads and writes (M30, b285), split out of books-memory.cjs for its size. T = the twin's tables; T.adviceReady = false stands in for "the migration has not run". */
'use strict';
module.exports = (T) => ({
    async adviceReady() { return T.adviceReady !== false; },
    async paymentsAdvice(db, e, ids) { return T.payments.filter((p) => p.entity_id === e && (ids || []).indexOf(p.payment_id) >= 0).map((p) => ({ payment_id: p.payment_id, advice_chit_id: p.advice_chit_id || null, advice_shared_at: p.advice_shared_at || null })); },
    async setAdvice(db, e, pid, patch) {
      const p = T.payments.find((x) => x.entity_id === e && x.payment_id === pid), q = patch || {}; if (!p) return null;
      const pick = () => ({ payment_id: p.payment_id, advice_chit_id: p.advice_chit_id || null, advice_shared_at: p.advice_shared_at || null });
      if (q.advice_chit_id && p.advice_chit_id && p.advice_chit_id !== q.advice_chit_id) return Object.assign({ conflict: true }, pick());
      if (q.advice_chit_id && !p.advice_chit_id) p.advice_chit_id = q.advice_chit_id;
      if (q.advice_shared_at && !p.advice_shared_at) p.advice_shared_at = q.advice_shared_at;
      return pick();
    },
    async adviceStates(db, e, ids) { const o = {}; (ids || []).forEach((id) => { const c = T.chits.find((x) => x.chit_id === id && x.entity_id === e); if (c) o[id] = { status: c.status || 'delivered', disputed: T.disputes.some((d) => d.entity_id === e && d.chit_id === id && d.status === 'open') }; }); return o; },
    async paymentsNeedingAdvice(db, e, limit) {
      return T.payments.filter((p) => p.entity_id === e && !p.advice_chit_id && !p.advice_shared_at).filter((p) => {
        const party = T.parties.find((x) => x.owner === e && x.party_id === p.party_id); if (!party || party.on_rail !== true) return false;
        const o = T.entries.find((h) => h.entity_id === e && h.source_ref === 'pay:' + p.payment_id); if (!o) return false;
        if (T.entries.some((h) => h.entity_id === e && h.reverses_entry_id === o.entry_id)) return false;
        if (p.mode === 'cheque' && !T.items.some((i) => i.entity_id === e && i.payment_id === p.payment_id && i.ref_kind === 'status' && i.status === 'cleared')) return false;
        return true;
      }).map((p) => ({ payment_id: p.payment_id, party_id: p.party_id, name: (T.parties.find((x) => x.owner === e && x.party_id === p.party_id) || {}).name || null, direction: p.direction, amount_minor: p.amount_minor, currency: p.currency, mode: p.mode, received_at: p.received_at }))
        .sort((a, b) => String(b.received_at).localeCompare(String(a.received_at))).slice(0, limit || 50);
    }
});
