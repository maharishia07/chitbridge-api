'use strict';
/**
 * tests/crossing/lib/phases-database.cjs — phases of proof.cjs: the one read-only SELECT and the two-sided comparison (sql, verify).
 * proof.cjs passes its own helpers in; nothing here keeps state of its own.
 */
module.exports = ({ fs, path, OUT, state, check, note, topo, text, order, sha256 }) => ({
  /** one SELECT, the same on every installation: every row of this run's chits, and where the private markers occur */
  async sql() {
    const ids = [...new Set(Object.values(state.chits).map((c) => c.chit).filter(Boolean))];
    const list = ids.map((id) => "'" + String(id).replace(/[^0-9a-f-]/gi, '') + "'").join(',');
    const tables = ['chit_header', 'chit_detail', 'chit_status', 'chit_messages', 'chit_disputes', 'chit_proposal', 'ctp_event_out', 'chit_line_delivery', 'cb_attachment'];
    const part = (t) => "'" + t + "', (SELECT coalesce(json_agg(to_jsonb(r)), '[]'::json) FROM " + t + ' r WHERE r.chit_id IN (' + list + '))';
    const lit = (m) => "'%" + String(m).replace(/'/g, "''") + "%'";
    const scan = Object.entries(state.markers).map(([k, m]) => "'" + k + "', json_build_object(" + ['chit_header', 'chit_messages', 'chit_proposal', 'chit_line_delivery', 'catalogue_items', 'identities', 'ctp_event_out'].map((t) => "'" + t + "', (SELECT count(*) FROM " + t + ' r WHERE to_jsonb(r)::text LIKE ' + lit(m) + ')').join(', ') + ')');
    const subjects = Object.values(state.chits).map((c) => c.subject).filter(Boolean);
    const bySubject = subjects.map((s, i) => "'s" + i + "', (SELECT count(*) FROM chit_header r WHERE to_jsonb(r)::text LIKE " + lit(s.replace(/[[\]]/g, '_')) + ')');
    fs.writeFileSync(path.join(OUT, 'db.sql'), 'SELECT json_build_object(' + tables.map(part).join(', ') + ", 'markers', json_build_object(" + scan.join(', ') + "), 'subjects', json_build_object(" + bySubject.join(', ') + '));\n');
    console.log('wrote out/db.sql for ' + ids.length + ' chits');
  },

  /** ./out/db-<box>.json from each installation */
  async verify() {
    const boxes = ['sit-in', 'sit-au', 'sit-grund'].filter((b) => fs.existsSync(path.join(OUT, 'db-' + b + '.json')));
    const d = Object.fromEntries(boxes.map((b) => [b, JSON.parse(fs.readFileSync(path.join(OUT, 'db-' + b + '.json'), 'utf8'))]));
    const of = (box, table, chit) => ((d[box] || {})[table] || []).filter((r) => r.chit_id === chit);
    const md = (x) => sha256(JSON.stringify(x === undefined ? null : x));
    /* an unaccepted order holds its money in its lines (chit_detail), not in the header: the hand figure is quantity x price, read on each side */
    for (const [name, c] of Object.entries(state.chits).filter(([, x]) => x.net)) {
      const at = (k) => (topo.shops[k] || {}).installation;
      if (!d[at(c.buyer)] || !d[at(c.seller)]) continue;
      const side = (box) => {
        const row = of(box, 'chit_detail', c.chit)[0] || {};
        const lines = (row.line_items || []).map((l) => ({ quantity: Number(l.quantity), price: Number(l.price) }));
        return { lines, net: lines.reduce((n, l) => n + l.quantity * l.price, 0), currency: ((of(box, 'chit_header', c.chit)[0] || {}).business_json || {}).currency };
      };
      const A = side(at(c.buyer));
      const B = side(at(c.seller));
      check('DB.' + name, 'net ' + c.currency + ' ' + c.net + ' on both installations, in that currency', Math.abs(A.net - c.net) < 0.005 && Math.abs(B.net - c.net) < 0.005 && A.currency === c.currency && B.currency === c.currency, { buyer: A, seller: B });
    }
    for (const [name, o] of Object.entries(state.chits).filter(([k]) => /^order/.test(k))) {
      const from = (topo.shops[o.buyer] || {}).installation;
      const to = (topo.shops[o.seller] || {}).installation;
      if (!d[from] || !d[to]) continue;
      const A = of(from, 'chit_header', o.chit);
      const B = of(to, 'chit_header', o.chit);
      check('DB.' + name + '.both', 'the order is in both databases', A.length > 0 && B.length > 0, { [from]: A.length, [to]: B.length });
      const pick = (r) => ({ money: (r.summary_json || {}).money, invoice: (r.business_json || {}).invoice });
      if (A.length && B.length) {
        check('DB.' + name + '.money', 'header money identical on both after the accept', md(pick(A[0]).money) === md(pick(B[0]).money), { buyer: pick(A[0]).money, seller: pick(B[0]).money });
        check('DB.' + name + '.total', 'the header total is the hand figure ' + o.total, Number((pick(B[0]).money || {}).total) === o.total, pick(B[0]).money);
        check('DB.' + name + '.invoice', 'the invoice document is identical on both', md(pick(A[0]).invoice) === md(pick(B[0]).invoice), { buyer: md(pick(A[0]).invoice), seller: md(pick(B[0]).invoice) });
      }
      const rounds = (box) => of(box, 'chit_proposal', o.chit).map((r) => r.round + ':' + r.kind + ':' + r.status).sort();
      check('DB.' + name + '.rounds', 'the round history is identical', md(rounds(from)) === md(rounds(to)) && rounds(to).length > 0, { buyer: rounds(from), seller: rounds(to) });
      const del = (box) => of(box, 'chit_line_delivery', o.chit).reduce((n, r) => n + Number(r.quantity), 0);
      check('F3.' + name, 'the delivered quantity (4) is on the buyer\'s installation too', del(from) === 4, { buyer: del(from), seller: del(to) });
      for (const t of ['chit_status', 'chit_disputes', 'cb_attachment']) note('DB.' + name + '.' + t, 'rows per side', Object.fromEntries(boxes.map((b) => [b, of(b, t, o.chit).map((r) => r.current_status || r.status || r.name)])));
    }
    const o = state.chits.orderA;
    for (const [name, c] of Object.entries(state.chits)) {
      if (!c.chit) continue;
      note('DB.where.' + name, 'header rows per installation', Object.fromEntries(boxes.map((b) => [b, of(b, 'chit_header', c.chit).length])));
      const q = boxes.flatMap((b) => of(b, 'ctp_event_out', c.chit).filter((r) => r.status !== 'accepted').map((r) => ({ box: b, kind: r.kind, status: r.status, attempts: r.attempts, why: r.last_error })));
      if (q.length) note('DB.queue.' + name, 'events not accepted', q);
    }
    if (state.chits.chain && d['sit-in']) check('C.walls', 'the chain\'s second link is not on the first supplier\'s installation', of('sit-in', 'chit_header', state.chits.chain.chit).length === 0, 'rows on sit-in');
    if (o && d['sit-grund']) check('C.walls.2', 'the first link is not on the customer\'s installation', of('sit-grund', 'chit_header', o.chit).length === 0, 'rows on sit-grund');
    const home = { cost: 'sit-au', note: 'sit-au', sellerInternal: 'sit-au', sellerMark: 'sit-au', internal: 'sit-in', internalB: 'sit-au', internalG: 'sit-grund', internalH: 'sit-au' };
    for (const [k, box] of Object.entries(home)) {
      if (!state.markers[k] || !d[box]) continue;
      const count = (b) => Object.values((d[b].markers || {})[k] || {}).reduce((n, v) => n + Number(v), 0);
      const far = boxes.filter((b) => b !== box);
      if (!far.length) continue;
      check('DB.priv.' + k + '.home', 'positive control: the scan finds ' + k + ' at home (' + box + ')', count(box) > 0, d[box].markers[k]);
      const seen = Object.fromEntries(far.map((b) => [b, count(b)]));
      if (k === 'sellerMark') check('DB.priv.seen', 'positive control: the scan finds the external message on a far side', far.some((b) => seen[b] > 0), seen);
      else check('DB.priv.' + k, k + ' is in no row on any other installation', far.every((b) => seen[b] === 0), seen);
    }
    note('DB.subjects', 'rows by subject (double press, F5)', Object.fromEntries(boxes.map((b) => [b, d[b].subjects])));
  },
});
