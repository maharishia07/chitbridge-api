// OWNS  the Tally XML builders and the live Tally adapter.
// CALLED BY tools/tally-connector, lib/books-tally.
// FLOW  voucher object → builders (REMOTEID when given) → envelope → POST to Tally
// CARD 16-finance/tally-connector
/**
 * ADAPTER: Tally Prime / Tally.ERP 9 — over its own XML port (Gateway of Tally › F1 Help › Settings › Connectivity:
 * "Enable ODBC/XML" on port 9000). Two functions, as every adapter: readProducts() and pushOrder(order) — plus the optional
 * readStock() · readProfile() · pushReceipt(p) (a Receipt voucher when the seller marks the chit paid, 2026-09-05).
 *
 * ✅ FIRST LIVE READ 2026-09-05 (TallyPrime EDU 7.x, Athi's laptop): the company master, the stock items, the closing stock
 * and the GST/HSN details read correctly after three corrections found live — parse only the <DATA> part (the CMPINFO
 * counts collide with object names), the alias is the second NAME in NAME.LIST, "Primary" is no category.
 * ⚠️ THE VOUCHER IMPORT (pushOrder) IS STILL PROVEN AGAINST fake-tally.js ONLY. Run with --dry first: it prints the
 * voucher XML instead of posting it; the first live voucher may need a ledger name or a sign convention corrected here.
 */
'use strict';
const XML_HEADERS = { 'Content-Type': 'text/xml' };

function xmlEscape(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function tag(name, xml) { const re = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i'); const m = re.exec(xml); return m ? m[1].trim() : ''; }
function tags(name, xml) { const re = new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'gi'); const out = []; let m; while ((m = re.exec(xml))) out.push(m[1]); return out; }
/** ⚠️ FIRST LIVE TALLY (2026-09-05): every reply opens with a CMPINFO block whose element names COLLIDE with the object
 *  names (<COMPANY>1</COMPANY>, <STOCKITEM>0</STOCKITEM> are COUNTS) — parse only the <DATA> part */
function dataOf(xml) { const m = /<DATA>([\s\S]*?)<\/DATA>/i.exec(String(xml || '')); return m ? m[1] : String(xml || ''); }
function aliasOf(it) { const list = tags('NAME.LIST', it)[0] || ''; const names = tags('NAME', list).map(unesc).map((x) => x.trim()).filter(Boolean); return names.length > 1 ? names[1] : ''; }
/** LIVE TALLY (2026-09-05): the item's GST rate sits in GSTDETAILS.LIST › STATEWISEDETAILS.LIST › RATEDETAILS.LIST as
 *  { GSTRATEDUTYHEAD: IGST, GSTRATE: 5 } — absent when "As per Company/Stock Group"; the HSN in HSNDETAILS.LIST › HSNCODE */
function gstRateOf(it) { const heads = tags('RATEDETAILS.LIST', it); for (const h of heads) { if (/IGST/i.test(tag('GSTRATEDUTYHEAD', h))) { const r = num(tag('GSTRATE', h)); if (r != null) return r; } } return null; }
function hsnOf(it) { const d = tags('HSNDETAILS.LIST', it)[0] || ''; return unesc(tag('HSNCODE', d)) || unesc(tag('HSN', d)) || unesc(tag('HSNCODE', it)) || null; }
function unesc(s) { return String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#4;/g, ''); }
function num(s) { const m = /-?[\d,]*\.?\d+/.exec(String(s || '').replace(/,/g, '')); return m ? Number(m[0]) : null; }
/**
 * ⚠️ TALLYPRIME EDUCATIONAL MODE accepts vouchers dated the 1st, 2nd or 31st of a month only (its "Voucher date is missing"
 * refusal on 2026-09-05, Athi's laptop, said nothing of the kind). With tally.eduDates:true the voucher date snaps to the
 * 2nd of its month (or stays on the 1st/2nd/31st) and the narration keeps the real date. Off for a licensed Tally.
 */
function eduDate(d, on) { const x = d ? new Date(d) : new Date(); if (!on) return x; const day = x.getDate(); if (day === 1 || day === 2 || day === 31) return x; return new Date(x.getFullYear(), x.getMonth(), 2, 12); }
function tallyDate(d) { const x = d ? new Date(d) : new Date(); return x.getFullYear() + String(x.getMonth() + 1).padStart(2, '0') + String(x.getDate()).padStart(2, '0'); }

/** the Export Data request: a TDL collection of stock items with the fields we need */
function exportRequest(company) {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>CBStockItems</ID></HEADER>
<BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company ? '<SVCURRENTCOMPANY>' + xmlEscape(company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES>
<TDL><TDLMESSAGE><COLLECTION NAME="CBStockItems" ISMODIFY="No"><TYPE>StockItem</TYPE>
<FETCH>NAME, PARENT, BASEUNITS, PARTNO, GSTAPPLICABLE, STANDARDPRICE, CLOSINGRATE, HSNCODE, CLOSINGBALANCE, GSTDETAILS.LIST, HSNDETAILS.LIST</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}
/** the company master: name · formal name · address lines · state · PIN · country · phone · email · GSTIN · PAN */
function companyRequest(company) {
  return `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>CBCompany</ID></HEADER>
<BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company ? '<SVCURRENTCOMPANY>' + xmlEscape(company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES>
<TDL><TDLMESSAGE><COLLECTION NAME="CBCompany" ISMODIFY="No"><TYPE>Company</TYPE>
<FETCH>NAME, BASICCOMPANYFORMALNAME, ADDRESS, STATENAME, PINCODE, COUNTRYNAME, PHONENUMBER, MOBILENUMBERS, EMAIL, GSTREGISTRATIONNUMBER, GSTREGISTRATIONTYPE, INCOMETAXNUMBER, BASECURRENCYSYMBOL</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
}
/** the Import Data request: one Sales voucher for the order (invoice view, inventory entries, party + sales ledger) */
/** GST state codes → the names Tally uses (Place of Supply, LEDSTATENAME). The first two digits of a GSTIN. */
const STATES = { '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory' };
function stateName(code) { const c = String(code || '').padStart(2, '0'); return STATES[c] || String(code || ''); }
/** the party ledger a registered buyer books under — their legal name, so the ledger reads as the ledger they would keep for us */
function partyLedgerName(buyer) { return String(buyer.name || buyer.gstin || 'Customer').trim().slice(0, 60); }
/**
 * ⭐ ONE BUILDER FOR A PARTY'S LEDGER MASTER (2026-09-29): a buyer under Sundry Debtors, a supplier under Sundry Creditors,
 * bill-wise on, GSTIN · registration type · state · mailing address. ensureParty and ensureSupplier build theirs here, and so
 * does the ledger pack (lib/books-tally.js) — one writer of a Tally party master, not two. A party with no GSTIN is
 * Unregistered (ensureParty only ever passes a registered buyer, so its output is unchanged).
 */
/** a plain ledger master under its Tally group (a GST duty head when it is one) — ensure() and the ledger pack build theirs here */
function ledgerMasterXML(n, g, duty) {
  return `<LEDGER NAME="${xmlEscape(n)}" ACTION="Create"><NAME.LIST><NAME>${xmlEscape(n)}</NAME></NAME.LIST><PARENT>${xmlEscape(g)}</PARENT>${g === 'Bank Accounts' || g === 'Sundry Debtors' ? '<ISBILLWISEON>Yes</ISBILLWISEON>' : ''}${duty ? '<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>' + xmlEscape(duty) + '</GSTDUTYHEAD>' : ''}</LEDGER>`;
}
function partyLedgerXML(p, parent) {
  const name = partyLedgerName(p), st = stateName(p.state_code);
  const addr = [p.addr, p.loc].filter(Boolean).map((a) => '<ADDRESS>' + xmlEscape(a) + '</ADDRESS>').join('');
  const gst = p.gstin ? '<PARTYGSTIN>' + xmlEscape(p.gstin) + '</PARTYGSTIN><GSTREGISTRATIONTYPE>' + xmlEscape(p.reg_type || 'Regular') + '</GSTREGISTRATIONTYPE>' : '<GSTREGISTRATIONTYPE>Unregistered</GSTREGISTRATIONTYPE>';
  return `<LEDGER NAME="${xmlEscape(name)}" ACTION="Create"><NAME.LIST><NAME>${xmlEscape(name)}</NAME></NAME.LIST><PARENT>${xmlEscape(parent)}</PARENT><ISBILLWISEON>Yes</ISBILLWISEON>
${gst}<LEDSTATENAME>${xmlEscape(st)}</LEDSTATENAME><COUNTRYNAME>India</COUNTRYNAME>
<LEDGERMAILINGDETAILS.LIST><APPLICABLEFROM>${tallyDate(new Date(new Date().getFullYear() - (new Date().getMonth() < 3 ? 1 : 0), 3, 1))}</APPLICABLEFROM><MAILINGNAME>${xmlEscape(name)}</MAILINGNAME>${addr ? '<ADDRESS.LIST>' + addr + '</ADDRESS.LIST>' : ''}<STATE>${xmlEscape(st)}</STATE><COUNTRY>India</COUNTRY>${p.pin ? '<PINCODE>' + xmlEscape(p.pin) + '</PINCODE>' : ''}</LEDGERMAILINGDETAILS.LIST>
</LEDGER>`;
}

/** the offers that shaped the lines, for the accountant's eye — Tally has no field for them, the narration carries the names */
function offerNote(order) {
  const seen = new Map();
  for (const l of order.lines || []) if (l.offer && l.offer.label) seen.set(l.offer.label, (seen.get(l.offer.label) || 0) + (Number(l.offer.off) || 0));
  if (!seen.size) return '';
  return ' · offers: ' + [...seen.entries()].map(([k, v]) => k + (v ? ' −' + Math.round(v * 100) / 100 : '')).join(', ');
}
/** one sales voucher as Tally import XML, the amounts being the chit's own */
function voucherXML(order, opt) {
  const b2bInfo = order.b2b || null;
  const party = b2bInfo ? partyLedgerName(b2bInfo.buyer) : (opt.partyLedger || 'Cash'), sales = opt.salesLedger || 'Sales', vtype = opt.voucherType || 'Sales';
  const taxes = b2bInfo ? b2bInfo.taxes : { cgst: 0, sgst: 0, igst: 0, cess: 0 };
  const taxTotal = Math.round(((taxes.cgst || 0) + (taxes.sgst || 0) + (taxes.igst || 0) + (taxes.cess || 0)) * 100) / 100;
  const goods = Math.round(order.total * 100) / 100;
  /* the party owes goods + tax; a walk-in order has no tax lines and the two figures coincide */
  const total = b2bInfo && b2bInfo.total ? Math.round(b2bInfo.total * 100) / 100 : Math.round((goods + taxTotal) * 100) / 100;
  const invLines = order.lines.map((line) => {
    /* ⚠️ THE AMOUNT IS THE CHIT'S LINE TOTAL, NEVER RATE × QTY (Athi, 2026-09-05: "how will our offer module behave to
       Tally?"). Tally has no offers; it has a listed RATE, a DISCOUNT %, and the AMOUNT. An offer (percent off, a bundle, a
       threshold) lowered l.total and left l.price listed — sending rate × qty booked MORE than the chit says. Now: rate =
       the listed price, amount = the chit's total, discount = the difference as a percentage; a free item (buy 1 get 1,
       a reward) is a zero-rate line that still leaves stock. */
    const listed = line.list_price != null ? line.list_price : line.price, quantity = line.qty, unit = line.unit || 'nos';
    const gross = Math.round(listed * quantity * 100) / 100;
    const amount = line.total != null && Number.isFinite(Number(line.total)) ? Math.round(Number(line.total) * 100) / 100 : gross;
    const rate = listed;
    const disc = gross > 0 && amount < gross ? Math.round((1 - amount / gross) * 10000) / 100 : 0;
    const gstRate = line.gst_rate != null ? line.gst_rate : (b2bInfo && (b2bInfo.items.find((x) => x.name === line.name) || {}).rate);
    return `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${xmlEscape(line.name)}</STOCKITEMNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
<RATE>${rate}/${xmlEscape(unit)}</RATE>${disc ? '<DISCOUNT>' + disc + '</DISCOUNT>' : ''}<AMOUNT>${amount}</AMOUNT><ACTUALQTY>${quantity} ${xmlEscape(unit)}</ACTUALQTY><BILLEDQTY>${quantity} ${xmlEscape(unit)}</BILLEDQTY>${b2bInfo && gstRate != null ? '<GSTOVRDNTAXABILITY>Taxable</GSTOVRDNTAXABILITY><GSTOVRDNIGSTRATE>' + gstRate + '</GSTOVRDNIGSTRATE>' : ''}
<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>${xmlEscape(sales)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${amount}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`;
  }).join('\n');
  /* the tax heads as ledger lines — CGST+SGST within the state, IGST across; the frozen invoice decided which */
  const taxLines = !b2bInfo ? '' : [['CGST', taxes.cgst], ['SGST', taxes.sgst], ['IGST', taxes.igst], ['Cess', taxes.cess]].filter(([, v]) => v > 0)
    .map(([n, v]) => `<LEDGERENTRIES.LIST><LEDGERNAME>${xmlEscape((opt.taxLedgers || {})[n.toLowerCase()] || n)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${Math.round(v * 100) / 100}</AMOUNT></LEDGERENTRIES.LIST>`).join('\n');
  const b2bHead = !b2bInfo ? '' : `<PARTYGSTIN>${xmlEscape(b2bInfo.buyer.gstin)}</PARTYGSTIN><PLACEOFSUPPLY>${xmlEscape(stateName(b2bInfo.place_of_supply))}</PLACEOFSUPPLY><STATENAME>${xmlEscape(stateName(b2bInfo.buyer.state_code))}</STATENAME><GSTREGISTRATIONTYPE>${xmlEscape(b2bInfo.buyer.reg_type || 'Regular')}</GSTREGISTRATIONTYPE>`;
  return `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>
<STATICVARIABLES>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">
<VOUCHER VCHTYPE="${xmlEscape(vtype)}" ACTION="Create" OBJVIEW="Invoice Voucher View"><DATE>${tallyDate(eduDate(order.at, opt.eduDates))}</DATE><VOUCHERTYPENAME>${xmlEscape(vtype)}</VOUCHERTYPENAME>
<REFERENCE>CB-${xmlEscape(String(order.chit_id).slice(0, 8))}</REFERENCE><NARRATION>${xmlEscape('ChitBridge order ' + order.chit_id + ' from ' + order.buyer + offerNote(order) + (opt.eduDates ? ' (ordered ' + String(order.at || '').slice(0, 10) + '; EDU date)' : ''))}</NARRATION>
<PARTYLEDGERNAME>${xmlEscape(party)}</PARTYLEDGERNAME><PARTYNAME>${xmlEscape(b2bInfo ? b2bInfo.buyer.name : order.buyer)}</PARTYNAME><ISINVOICE>Yes</ISINVOICE>${b2bHead}
${invLines}
<LEDGERENTRIES.LIST><LEDGERNAME>${xmlEscape(party)}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>-${total}</AMOUNT>${b2bInfo ? '<BILLALLOCATIONS.LIST><NAME>CB-' + xmlEscape(String(order.chit_id).slice(0, 8)) + '</NAME><BILLTYPE>New Ref</BILLTYPE><AMOUNT>-' + total + '</AMOUNT></BILLALLOCATIONS.LIST>' : ''}</LEDGERENTRIES.LIST>
${taxLines}
</VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}

/**
 * RECEIPT (payment loop, level 1 → Tally, 2026-09-05): the seller marked the chit paid in ChitBridge; Tally gets a Receipt
 * voucher — Dr the cash/bank ledger, Cr the party ledger, against the sale's reference CB-<ref> (Agst Ref) so the bill
 * closes. A CASH SALE (partyLedger is the cash ledger) is already settled by the Sales voucher: no receipt is booked.
 *   opt.cashLedger (default 'Cash') for method cash · opt.bankLedger (default 'Bank') for upi/card/bank/other
 */
function receiptXML(p, opt) {
  const party = opt.partyLedger || 'Cash';
  const into = p.method === 'cash' ? (opt.cashLedger || 'Cash') : (opt.bankLedger || 'Bank');
  const amount = Math.round(Number(p.amount) * 100) / 100, ref = 'CB-' + String(p.chit_id).slice(0, 8);
  return vouchersEnvelope([accountingVoucherBody({ vtype: 'Receipt', date: tallyDate(eduDate(p.at, opt.eduDates)), ref,
    narration: 'ChitBridge payment ' + (p.method || '').toUpperCase() + (p.ref ? ' ' + p.ref : '') + ' for order ' + p.chit_id + ' from ' + (p.buyer || 'customer'),
    party, entries: [{ ledger: party, cr: amount, is_party: true, bills: [{ name: ref, type: 'Agst Ref', amount }] }, { ledger: into, dr: amount }] })], opt);
}
/**
 * ⭐ ONE ACCOUNTING VOUCHER, ANY TYPE (2026-09-29) — the Receipt voucher's own shape, which is live-proven, made general so the
 * ledger pack (lib/books-tally.js) writes Payment, Journal, Credit Note, Debit Note and accounting-mode Sales / Purchase through
 * THIS adapter rather than a second Tally writer. receiptXML is built on it (byte-identical to what it sent before).
 *   v: { vtype, date: 'YYYYMMDD', ref, narration, party? (the party ledger's name),
 *        entries: [{ ledger, dr | cr (one of them; a number or an exact decimal string), is_party?, bills?: [{ name, type, amount }] }] }
 * Tally's sign rule, as the Receipt already does it: a DEBIT line is ISDEEMEDPOSITIVE Yes with a NEGATIVE amount; a credit is No and
 * positive; a bill allocation carries its line's sign. type: 'New Ref' · 'Agst Ref' · 'Advance' · 'On Account'.
 * ⚠️ Only Receipt has been imported into a real TallyPrime. The other types share its structure and are NOT yet proven there.
 */
function accountingVoucherBody(voucher) {
  const lines = (voucher.entries || []).map((e) => {
    const dr = e.dr != null && e.dr !== '';
    const bills = (e.bills || []).map((b) => `<BILLALLOCATIONS.LIST><NAME>${xmlEscape(b.name)}</NAME><BILLTYPE>${xmlEscape(b.type)}</BILLTYPE><AMOUNT>${dr ? '-' : ''}${b.amount}</AMOUNT></BILLALLOCATIONS.LIST>`).join('');
    return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xmlEscape(e.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${dr ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>${e.is_party ? '<ISPARTYLEDGER>Yes</ISPARTYLEDGER>' : ''}<AMOUNT>${dr ? '-' + e.dr : e.cr}</AMOUNT>${bills ? '\n' + bills : ''}</ALLLEDGERENTRIES.LIST>`;
  }).join('\n');
  /* PRICE-FIX F4: a stable REMOTEID (the journal entry's id) so importing the same file again alters the voucher, never doubles it */
  const remote = voucher.remote_id ? ` REMOTEID="${xmlEscape(voucher.remote_id)}"` : '';
  return `<VOUCHER${remote} VCHTYPE="${xmlEscape(voucher.vtype)}" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>${voucher.date}</DATE><VOUCHERTYPENAME>${xmlEscape(voucher.vtype)}</VOUCHERTYPENAME>
<REFERENCE>${xmlEscape(voucher.ref)}</REFERENCE><NARRATION>${xmlEscape(voucher.narration)}</NARRATION>
${voucher.party ? '<PARTYLEDGERNAME>' + xmlEscape(voucher.party) + '</PARTYLEDGERNAME>\n' : ''}${lines}
</VOUCHER>`;
}
/** the import envelope around one or more vouchers */
function vouchersEnvelope(bodies, opt) {
  return `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>
<STATICVARIABLES>${opt && opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">
${bodies.join('\n')}</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}
/** the import envelope around ledger masters (what ensure / ensureParty / ensureSupplier send, for many at once) */
function mastersEnvelope(masters, opt) {
  return `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES>${opt && opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">\n${masters.join('\n')}\n</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}
/* ⭐ the pure builders, without an adapter instance (no Tally, no network) — lib/books-tally.js and the tests */
const BUILDERS = { voucherXML, receiptXML, partyLedgerXML, ledgerMasterXML, accountingVoucherBody, vouchersEnvelope, mastersEnvelope, partyLedgerName, stateName };
/** fill the GSTIN (and the registration type / state when empty) from the latest voucher; Tally keeps them there, not on the company */
async function gstinFromVouchers(post, opt, out, log) {
  try {
    const voucherQuery = `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>CBVchG</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$SysName:XML</SVEXPORTFORMAT>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}<SVFROMDATE>${tallyDate(new Date(Date.now() - 400 * 86400000))}</SVFROMDATE><SVTODATE>${tallyDate(new Date(Date.now() + 400 * 86400000))}</SVTODATE></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="CBVchG" ISMODIFY="No"><TYPE>Voucher</TYPE><FETCH>CMPGSTIN, CMPGSTSTATE, CMPGSTREGISTRATIONTYPE</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
    const voucherReply = dataOf(await post(voucherQuery));
    /* ⚠️ THE LAST VOUCHER, NOT THE FIRST (2026-09-07). The GSTIN read here is the one the company was registered under WHEN THAT
       VOUCHER WAS WRITTEN, so the oldest voucher answers with the oldest registration — a placeholder typed in on day one would
       keep winning after the real GSTIN was set, and the handshake would go on calling it a mismatch. */
    const withG = tags('VOUCHER', voucherReply).filter((x) => unesc(tag('CMPGSTIN', x)).trim());
    const lastVoucher = withG.length ? withG[withG.length - 1] : null;
    if (lastVoucher) {
      out.gstin = unesc(tag('CMPGSTIN', lastVoucher)).trim();
      const registrationType = unesc(tag('CMPGSTREGISTRATIONTYPE', lastVoucher)); if (registrationType && !out.reg_type) out.reg_type = /composition/i.test(registrationType) ? 'composition' : 'regular';
      const registeredState = unesc(tag('CMPGSTSTATE', lastVoucher)).trim(); if (registeredState && !out.state) out.state = registeredState;
      out.gstin_source = 'voucher';
    }
  } catch (skipped) { log('profile: no GSTIN from vouchers yet (' + (skipped && skipped.message) + ')'); /* no vouchers yet, or Tally busy — the profile simply has no GSTIN until the first voucher */ }
}
/** the live Tally adapter for one connection: read the company, ensure masters, push vouchers */
module.exports = function tallyAdapter(cfg) {
  const url = (cfg.tally && cfg.tally.url) || 'http://localhost:9000';
  const opt = Object.assign({ company: null, partyLedger: 'Cash', salesLedger: 'Sales', voucherType: 'Sales' }, cfg.tally || {});
  const dryRun = !!cfg.dry, log = cfg.log || (() => {});
  async function post(xml) {
    const r = await fetch(url, { method: 'POST', headers: XML_HEADERS, body: xml });
    const text = await r.text(); if (!r.ok) throw new Error('Tally ' + r.status + ': ' + text.slice(0, 120)); return text;
  }
  return {
    name: 'tally',
    async readProducts() {
      const xml = dataOf(await post(exportRequest(opt.company)));
      return tags('STOCKITEM', xml).map((it) => ({
        /* LIVE TALLY (2026-09-05): the alias is the SECOND <NAME> inside LANGUAGENAME.LIST/NAME.LIST; PARTNO only exists when enabled */
        name: unesc(tag('NAME', it)), code: unesc(tag('PARTNO', it)) || aliasOf(it) || unesc(tag('NAME', it)), unit: unesc(tag('BASEUNITS', it)) || 'nos',
        price: num(tag('STANDARDPRICE', it)) != null ? num(tag('STANDARDPRICE', it)) : (num(tag('CLOSINGRATE', it)) || 0),
        category: (unesc(tag('PARENT', it)).trim() && !/^primary$/i.test(unesc(tag('PARENT', it)).trim())) ? unesc(tag('PARENT', it)).trim() : null, hsn: hsnOf(it), gst_rate: gstRateOf(it), ref: unesc(tag('NAME', it)) })).filter((p) => p.name);
    },
    /** closing stock per item — Tally's CLOSINGBALANCE reads "12 bag"; a negative balance is stock in hand in Tally's sign convention */
    async readStock() {
      const xml = dataOf(await post(exportRequest(opt.company))); const at = new Date().toISOString();
      return tags('STOCKITEM', xml).map((it) => { const q = num(tag('CLOSINGBALANCE', it)); return { code: unesc(tag('PARTNO', it)) || aliasOf(it) || unesc(tag('NAME', it)), qty: q == null ? null : Math.abs(q), at }; }).filter((r) => r.code && r.qty != null);
    },
    /** the store's profile from the company master — every value 'copied' with source tally; the API checks and ranks */
    async readProfile() {
      const companyXml = dataOf(await post(companyRequest(opt.company))); const company = tags('COMPANY', companyXml)[0] || companyXml;
      const lines = tags('ADDRESS', company).map(unesc).map((s) => s.trim()).filter(Boolean);
      const out = { trade_name: unesc(tag('NAME', company)), legal_name: unesc(tag('BASICCOMPANYFORMALNAME', company)) || unesc(tag('NAME', company)), address: lines.join(', '), city: lines.length > 1 ? lines[lines.length - 1].replace(/[\d-]+$/, '').trim() : '',
        state: unesc(tag('STATENAME', company)), pincode: unesc(tag('PINCODE', company)), country: /india/i.test(unesc(tag('COUNTRYNAME', company))) ? 'IN' : unesc(tag('COUNTRYNAME', company)), phone: unesc(tag('PHONENUMBER', company)) || unesc(tag('MOBILENUMBERS', company)), email: unesc(tag('EMAIL', company)),
        gstin: unesc(tag('GSTREGISTRATIONNUMBER', company)), reg_type: /composition/i.test(unesc(tag('GSTREGISTRATIONTYPE', company))) ? 'composition' : (unesc(tag('GSTREGISTRATIONTYPE', company)) ? 'regular' : ''), pan: unesc(tag('INCOMETAXNUMBER', company)), currency: /₹|Rs|INR/i.test(unesc(tag('BASECURRENCYSYMBOL', company))) ? 'INR' : '' };
      /* ⭐ THE GSTIN LIVES ON THE VOUCHERS (found live 2026-09-05 with Athi at the keyboard). TallyPrime Release 3+ keeps the
         registration in a "GST Registration" master the Company object does not expose and whose TDL type FREEZES Tally when
         asked for; every voucher, though, carries CMPGSTIN · CMPGSTSTATE · CMPGSTREGISTRATIONTYPE — the Voucher object is one
         Tally answers all day. So: no GSTIN on the company → read it off the most recent voucher, if any exists yet. */
      if (!out.gstin) await gstinFromVouchers(post, opt, out, log);
      for (const k of Object.keys(out)) if (!out[k]) delete out[k];
      return out;
    },
    /**
     * ⭐ THE LEDGERS THE VOUCHERS NEED, CREATED BY THE CONNECTOR (Athi, 2026-09-05, after creating "Sales" by hand: "you create
     * the ledgers"). Reads the Ledger collection, creates what is missing through Tally's own master import — the party
     * under Sundry Debtors (unless it is the cash ledger), sales under Sales Accounts, the bank under Bank Accounts, cash
     * under Cash-in-Hand. Never alters an existing ledger; a group that does not exist makes Tally refuse, and we say so.
     */
    async ensure() {
      const req = `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>CBLed</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="CBLed" ISMODIFY="No"><TYPE>Ledger</TYPE><FETCH>NAME, PARENT</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
      const have = new Set(tags('LEDGER', dataOf(await post(req))).map((l) => unesc(tag('NAME', l)).trim().toLowerCase()));
      const want = [];
      const cashName = opt.cashLedger || 'Cash';
      if (opt.partyLedger && opt.partyLedger.toLowerCase() !== cashName.toLowerCase() && !/^cash$/i.test(opt.partyLedger)) want.push([opt.partyLedger, 'Sundry Debtors']);
      want.push([opt.salesLedger || 'Sales', 'Sales Accounts']);
      want.push([opt.bankLedger || 'Bank', 'Bank Accounts']);
      want.push([cashName, 'Cash-in-Hand']);
      /* the GST tax ledgers a B2B voucher books its heads to (Duties & Taxes, duty head set) — unless told not to */
      if (opt.gstLedgers !== false) { const taxLedgers = opt.taxLedgers || {}; want.push([taxLedgers.cgst || 'CGST', 'Duties & Taxes', 'CGST'], [taxLedgers.sgst || 'SGST', 'Duties & Taxes', 'SGST/UTGST'], [taxLedgers.igst || 'IGST', 'Duties & Taxes', 'IGST']); }
      /* the buyer's side: the purchase ledger and the input-tax ledgers (my ITC claim) */
      if (/buyer|both/.test(String(opt.role || cfg.role || 'seller'))) { const inputLedgers = opt.inputTaxLedgers || {}; want.push([opt.purchaseLedger || 'Purchase', 'Purchase Accounts'], [inputLedgers.cgst || 'Input CGST', 'Duties & Taxes', 'CGST'], [inputLedgers.sgst || 'Input SGST', 'Duties & Taxes', 'SGST/UTGST'], [inputLedgers.igst || 'Input IGST', 'Duties & Taxes', 'IGST']); }
      const missing = want.filter(([n]) => !have.has(String(n).toLowerCase()));
      if (!missing.length) return { existing: want.map((w) => w[0]), created: [] };
      const masters = missing.map(([n, g, duty]) => ledgerMasterXML(n, g, duty)).join('\n');
      const requestXml = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">\n${masters}\n</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
      if (dryRun) { log('[dry] ledger masters:\n' + requestXml); return { existing: want.map((w) => w[0]).filter((n) => have.has(n.toLowerCase())), created: [], would_create: missing.map((m) => m[0] + ' (' + m[1] + ')') }; }
      const res = await post(requestXml);
      const created = num(tag('CREATED', res)) || 0, errors = num(tag('ERRORS', res)) || 0;
      if (errors || created < missing.length) throw new Error('Tally refused a ledger: ' + (tag('LINEERROR', res) || res.slice(0, 200)));
      log('ledgers created in Tally: ' + missing.map((m) => m[0] + ' (' + m[1] + ')').join(' · '));
      return { existing: want.map((w) => w[0]).filter((n) => have.has(n.toLowerCase())), created: missing.map((m) => m[0]) };
    },
    /**
     * ⭐ A REGISTERED BUYER'S PARTY LEDGER (B2B, 2026-09-05): named after their legal name, under Sundry Debtors, carrying
     * their GSTIN · registration type · state · address — created once, never altered (a buyer who changes their GSTIN is
     * a new ledger in the books, which is what an accountant would do too).
     */
    async ensureParty(buyer) {
      const name = partyLedgerName(buyer);
      const req = `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>CBLed1</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="CBLed1" ISMODIFY="No"><TYPE>Ledger</TYPE><FETCH>NAME, PARENT, PARTYGSTIN</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
      const have = tags('LEDGER', dataOf(await post(req))).map((l) => unesc(tag('NAME', l)).trim().toLowerCase());
      if (have.includes(name.toLowerCase())) return { name, created: null };
      const requestXml = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">
${partyLedgerXML(buyer, 'Sundry Debtors')}</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
      if (dryRun) { log('[dry] party ledger:\n' + requestXml); return { name, created: null, would_create: name }; }
      const res = await post(requestXml);
      const created = num(tag('CREATED', res)) || 0, errors = num(tag('ERRORS', res)) || 0;
      if (errors || !created) throw new Error('Tally refused the party ledger: ' + (tag('LINEERROR', res) || res.slice(0, 200)));
      return { name, created: name };
    },
    /* ══ THE BUYER'S SIDE (2026-09-05): the seller as a supplier, the materials as stock items, the Purchase voucher with ITC ══ */
    /** the seller → a ledger under Sundry Creditors with their GSTIN · registration type · state · mailing address, once */
    async ensureSupplier(seller) {
      const name = partyLedgerName(seller);
      const req = `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>CBLed2</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="CBLed2" ISMODIFY="No"><TYPE>Ledger</TYPE><FETCH>NAME, PARENT</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
      const have = tags('LEDGER', dataOf(await post(req))).map((l) => unesc(tag('NAME', l)).trim().toLowerCase());
      if (have.includes(name.toLowerCase())) return { name, created: null };
      const requestXml = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">
${partyLedgerXML(seller, 'Sundry Creditors')}</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
      if (dryRun) { log('[dry] supplier ledger:\n' + requestXml); return { name, created: null, would_create: name }; }
      const res = await post(requestXml);
      const created = num(tag('CREATED', res)) || 0, errors = num(tag('ERRORS', res)) || 0;
      if (errors || !created) throw new Error('Tally refused the supplier ledger: ' + (tag('LINEERROR', res) || res.slice(0, 200)));
      return { name, created: name };
    },
    /**
     * the materials I bought → stock items I hold. Matched by name (Tally's key); a material I never stocked is created with the
     * seller's unit (created too if my Tally lacks it), HSN and GST rate. Never alters an existing item — my price, my group.
     * ⚠️ the GST-details shape mirrors what Tally EXPORTS (GSTDETAILS.LIST › STATEWISEDETAILS.LIST › RATEDETAILS.LIST); proven on
     * fake-tally, to be watched on the first live purchase.
     */
    async ensureItems(items) {
      const existsQuery = (type, id) => `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${id}</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="${id}" ISMODIFY="No"><TYPE>${type}</TYPE><FETCH>NAME</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`;
      const haveItems = new Set(tags('STOCKITEM', dataOf(await post(existsQuery('StockItem', 'CBItems')))).map((x) => unesc(tag('NAME', x)).trim().toLowerCase()));
      const haveUnits = new Set(tags('UNIT', dataOf(await post(existsQuery('Unit', 'CBUnits')))).map((x) => unesc(tag('NAME', x)).trim().toLowerCase()));
      const seen = new Set(); const newItems = [], newUnits = [];
      for (const it of items) {
        const name = String(it.name || '').trim(); if (!name || seen.has(name.toLowerCase())) continue; seen.add(name.toLowerCase());
        const unit = String(it.unit || 'nos').trim() || 'nos';
        if (!haveUnits.has(unit.toLowerCase()) && !newUnits.some((u) => u.toLowerCase() === unit.toLowerCase())) newUnits.push(unit);
        if (!haveItems.has(name.toLowerCase())) newItems.push({ name, unit, hsn: it.hsn || null, gst_rate: it.gst_rate });
      }
      if (!newItems.length && !newUnits.length) return { created: [], units: [] };
      const from = tallyDate(new Date(new Date().getFullYear() - (new Date().getMonth() < 3 ? 1 : 0), 3, 1));
      const unitXml = newUnits.map((u) => `<UNIT NAME="${xmlEscape(u)}" ACTION="Create"><NAME>${xmlEscape(u)}</NAME><ISSIMPLEUNIT>Yes</ISSIMPLEUNIT><DECIMALPLACES>3</DECIMALPLACES></UNIT>`).join('\n');
      const itemXml = newItems.map((it) => {
        const gst = it.gst_rate != null && it.gst_rate >= 0 ? `<GSTAPPLICABLE>&#4; Applicable</GSTAPPLICABLE><GSTTYPEOFSUPPLY>Goods</GSTTYPEOFSUPPLY>
<GSTDETAILS.LIST><APPLICABLEFROM>${from}</APPLICABLEFROM><SRCOFGSTDETAILS>Specify Details Here</SRCOFGSTDETAILS><TAXABILITY>Taxable</TAXABILITY><STATEWISEDETAILS.LIST><STATENAME>&#4; Any</STATENAME>
<RATEDETAILS.LIST><GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${it.gst_rate / 2}</GSTRATE></RATEDETAILS.LIST>
<RATEDETAILS.LIST><GSTRATEDUTYHEAD>SGST/UTGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${it.gst_rate / 2}</GSTRATE></RATEDETAILS.LIST>
<RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE>${it.gst_rate}</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST>` : '';
        const hsn = it.hsn ? `<HSNDETAILS.LIST><APPLICABLEFROM>${from}</APPLICABLEFROM><SRCOFHSNDETAILS>Specify Details Here</SRCOFHSNDETAILS><HSNCODE>${xmlEscape(it.hsn)}</HSNCODE></HSNDETAILS.LIST>` : '';
        return `<STOCKITEM NAME="${xmlEscape(it.name)}" ACTION="Create"><NAME.LIST><NAME>${xmlEscape(it.name)}</NAME></NAME.LIST><PARENT>&#4; Primary</PARENT><BASEUNITS>${xmlEscape(it.unit)}</BASEUNITS>${gst}${hsn}</STOCKITEM>`;
      }).join('\n');
      const requestXml = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">\n${unitXml}\n${itemXml}\n</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
      if (dryRun) { log('[dry] stock masters:\n' + requestXml); return { created: [], units: [], would_create: newItems.map((i) => i.name), would_create_units: newUnits }; }
      const res = await post(requestXml);
      const created = num(tag('CREATED', res)) || 0, errors = num(tag('ERRORS', res)) || 0;
      if (errors || created < newItems.length + newUnits.length) throw new Error('Tally refused a stock master: ' + (tag('LINEERROR', res) || res.slice(0, 200)));
      return { created: newItems.map((i) => i.name), units: newUnits };
    },
    /**
     * the Purchase voucher (invoice view): the goods in (ISDEEMEDPOSITIVE Yes), the purchase ledger, the input tax lines — my
     * ITC claim — and the supplier credited for goods + tax against a New Ref bill that carries the seller's reference.
     */
    async pushPurchase(purchase) {
      const party = partyLedgerName(purchase.seller), purch = opt.purchaseLedger || 'Purchase';
      const inputLedgers = opt.inputTaxLedgers || {}; const names = { cgst: inputLedgers.cgst || 'Input CGST', sgst: inputLedgers.sgst || 'Input SGST', igst: inputLedgers.igst || 'Input IGST', cess: inputLedgers.cess || 'Input Cess' };
      const total = Math.round(Number(purchase.total) * 100) / 100;
      const invItems = purchase.items.map((it) => {
        const qty = it.qty, unit = it.unit || 'nos', gross = Math.round(it.rate * qty * 100) / 100, amount = Math.round((it.ass || gross) * 100) / 100;
        const disc = gross > 0 && amount < gross ? Math.round((1 - amount / gross) * 10000) / 100 : 0;
        return `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${xmlEscape(it.name)}</STOCKITEMNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
<RATE>${it.rate}/${xmlEscape(unit)}</RATE>${disc ? '<DISCOUNT>' + disc + '</DISCOUNT>' : ''}<AMOUNT>-${amount}</AMOUNT><ACTUALQTY>${qty} ${xmlEscape(unit)}</ACTUALQTY><BILLEDQTY>${qty} ${xmlEscape(unit)}</BILLEDQTY>
<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>${xmlEscape(purch)}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-${amount}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`;
      }).join('\n');
      const taxLines = [['cgst', purchase.taxes.cgst], ['sgst', purchase.taxes.sgst], ['igst', purchase.taxes.igst], ['cess', purchase.taxes.cess]].filter(([, v]) => v > 0)
        .map(([k, v]) => `<LEDGERENTRIES.LIST><LEDGERNAME>${xmlEscape(names[k])}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-${Math.round(v * 100) / 100}</AMOUNT></LEDGERENTRIES.LIST>`).join('\n');
      const inputTax = Math.round(((purchase.taxes.cgst || 0) + (purchase.taxes.sgst || 0) + (purchase.taxes.igst || 0) + (purchase.taxes.cess || 0)) * 100) / 100;
      const requestXml = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>
<STATICVARIABLES>${opt.company ? '<SVCURRENTCOMPANY>' + xmlEscape(opt.company) + '</SVCURRENTCOMPANY>' : ''}</STATICVARIABLES></REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">
<VOUCHER VCHTYPE="Purchase" ACTION="Create" OBJVIEW="Invoice Voucher View"><DATE>${tallyDate(eduDate(purchase.at, opt.eduDates))}</DATE><VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME>
<REFERENCE>${xmlEscape(purchase.ref)}</REFERENCE><REFERENCEDATE>${tallyDate(eduDate(purchase.at, opt.eduDates))}</REFERENCEDATE><NARRATION>${xmlEscape('ChitBridge purchase ' + purchase.chit_id + ' from ' + purchase.seller.name + ' · seller invoice ' + purchase.ref + ' · ITC ' + inputTax + (opt.eduDates ? ' (EDU date)' : ''))}</NARRATION>
<PARTYLEDGERNAME>${xmlEscape(party)}</PARTYLEDGERNAME><PARTYNAME>${xmlEscape(purchase.seller.name)}</PARTYNAME><ISINVOICE>Yes</ISINVOICE>${purchase.seller.gstin ? '<PARTYGSTIN>' + xmlEscape(purchase.seller.gstin) + '</PARTYGSTIN>' : ''}${purchase.buyer_state ? '<PLACEOFSUPPLY>' + xmlEscape(stateName(purchase.buyer_state)) + '</PLACEOFSUPPLY>' : ''}${purchase.seller.state_code ? '<STATENAME>' + xmlEscape(stateName(purchase.seller.state_code)) + '</STATENAME>' : ''}
${invItems}
<LEDGERENTRIES.LIST><LEDGERNAME>${xmlEscape(party)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>${total}</AMOUNT><BILLALLOCATIONS.LIST><NAME>${xmlEscape(purchase.ref)}</NAME><BILLTYPE>New Ref</BILLTYPE><AMOUNT>${total}</AMOUNT></BILLALLOCATIONS.LIST></LEDGERENTRIES.LIST>
${taxLines}
</VOUCHER></TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
      if (dryRun) { log('[dry] purchase XML for ' + purchase.chit_id + ':\n' + requestXml); return { ref: 'dry-run', input_tax: inputTax }; }
      const res = await post(requestXml);
      const created = num(tag('CREATED', res)) || 0, errors = num(tag('ERRORS', res)) || 0;
      if (errors || !created) throw new Error('Tally refused the purchase: ' + (tag('LINEERROR', res) || res.slice(0, 200)));
      return { ref: tag('VCHID', res) || tag('LASTVCHID', res) || ('created:' + created), input_tax: inputTax };
    },
    /** a payment recorded in ChitBridge → a Receipt voucher (skipped for a cash sale — the Sales voucher settled it) */
    async pushReceipt(receipt) {
      const cashy = /^cash$/i.test(String(opt.partyLedger || 'Cash')) || /^cash$/i.test(String(opt.cashLedger || 'Cash')) && opt.partyLedger === (opt.cashLedger || 'Cash');
      if (cashy) return { ref: null, skipped: 'cash sale (partyLedger ' + (opt.partyLedger || 'Cash') + ') is settled by the Sales voucher' };
      if (!(Number(receipt.amount) > 0)) return { ref: null, skipped: 'no amount on the payment' };
      const requestXml = receiptXML(receipt, opt);
      if (dryRun) { log('[dry] receipt XML for ' + receipt.chit_id + ':\n' + requestXml); return { ref: 'dry-run' }; }
      const res = await post(requestXml);
      const created = num(tag('CREATED', res)) || 0, errors = num(tag('ERRORS', res)) || 0;
      if (errors || !created) throw new Error('Tally refused the receipt: ' + (tag('LINEERROR', res) || res.slice(0, 200)));
      return { ref: tag('VCHID', res) || tag('LASTVCHID', res) || ('created:' + created) };
    },
    async pushOrder(order) {
      const xml = voucherXML(order, opt);
      if (dryRun) { log('[dry] voucher XML for ' + order.chit_id + ':\n' + xml); return { ref: 'dry-run' }; }
      const res = await post(xml);
      const created = num(tag('CREATED', res)) || 0, errors = num(tag('ERRORS', res)) || 0;
      if (errors || !created) throw new Error('Tally refused the voucher: ' + (tag('LINEERROR', res) || res.slice(0, 160)));
      return { ref: tag('VCHID', res) || tag('LASTVCHID', res) || ('created:' + created) };
    },
    /* the pure builders, for a caller that wants the XML without posting it (tests; the ledger pack, lib/books-tally.js) */
    _xml: Object.assign({ exportRequest, companyRequest }, BUILDERS),
  };
};
module.exports.builders = BUILDERS;
/* PR1 (2026-10-13): the XML READERS, for a caller that reads a Tally export FILE instead of the port (lib/parallel-run.js reads a trial balance / P&L / balance sheet
   exported from Tally) — the same five functions this adapter reads Tally's answers with, so there is one Tally XML reader, not two */
module.exports.readers = { tag, tags, dataOf, unesc, num };
