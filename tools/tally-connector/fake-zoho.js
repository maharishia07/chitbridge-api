/*
 * OWNS      a stand-in for the Zoho Books REST api, for the proof
 * CALLED BY by hand (node fake-zoho.js [port]), routes/integrations.js (kit file list)
 * FLOW      listens on the given port, answers the items and invoice calls, remembers the invoices
 * CARD      23-connectors-and-integrations/tally-connector
 */
/** fake-zoho.js — a stand-in for Zoho Books' REST API, for the proof. node fake-zoho.js [port] · GET /_invoices · GET /_reset */
'use strict';
const http = require('http');
const ITEMS = [{ item_id: 'z1', name: 'Basmati 25kg', sku: 'BAS-25', unit: 'bag', rate: 1000, hsn_or_sac: '1006', status: 'active' }, { item_id: 'z2', name: 'Groundnut Oil 1L', sku: 'GNO-1', unit: 'nos', rate: 240, hsn_or_sac: '1508', status: 'active' }];
/* GST groups (inside a state) and IGST (across states). FAKE_ZOHO_IGST_FIRST=1 puts IGST first; FAKE_ZOHO_NO_IGST=18 leaves that rate's IGST out */
const GST_GROUPS = [5, 12, 18].map((p) => ({ tax_id: 'gst' + p, tax_name: 'GST' + p, tax_percentage: p, tax_type: 'tax_group' }));
const IGST = [5, 12, 18].filter((p) => String(p) !== process.env.FAKE_ZOHO_NO_IGST).map((p) => ({ tax_id: 'igst' + p, tax_name: 'IGST' + p, tax_percentage: p, tax_type: 'tax', tax_specific_type: 'igst' }));
const TAXES = process.env.FAKE_ZOHO_IGST_FIRST ? IGST.concat(GST_GROUPS) : GST_GROUPS.concat(IGST);
/* Zoho answers a bill with its own tax figure, worked out from the lines' tax ids */
const taxOf = (lines) => Math.round((lines || []).reduce((sum, l) => { const t = TAXES.find((x) => x.tax_id === l.tax_id); const gross = Number(l.rate) * Number(l.quantity) * (1 - (parseFloat(l.discount) || 0) / 100); return sum + (t ? gross * t.tax_percentage / 100 : 0); }, 0) * 100) / 100;
const invoices = [];
const payments = [];   /* GET /_payments lists the customer payments applied */
const contacts = [];   /* GET /_contacts lists the contacts created (Walk-in, registered buyers with gst_no) */
const bills = [];      /* GET /_bills lists the vendor bills the buyer's side created */
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x'); res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/_invoices') return res.end(JSON.stringify(invoices));
  if (url.pathname === '/_reset') { invoices.length = 0; return res.end('{}'); }
  if (!/^Zoho-oauthtoken /.test(req.headers.authorization || '')) { res.statusCode = 401; return res.end(JSON.stringify({ code: 57, message: 'You are not authorized' })); }
  if (req.method === 'GET' && url.pathname === '/books/v3/items') return res.end(JSON.stringify({ code: 0, items: ITEMS, page_context: { has_more_page: false } }));
  /* contacts + the org's GST tax groups (what a real Indian org carries by default) — GET /_contacts lists what was created */
  if (url.pathname === '/_contacts') return res.end(JSON.stringify(contacts));
  if (req.method === 'GET' && url.pathname === '/books/v3/settings/taxes') return res.end(JSON.stringify({ code: 0, taxes: TAXES }));
  if (req.method === 'GET' && url.pathname === '/books/v3/contacts') { const q = String(url.searchParams.get('search_text') || '').toLowerCase(); return res.end(JSON.stringify({ code: 0, contacts: contacts.filter((c) => !q || String(c.contact_name).toLowerCase().includes(q)) })); }
  if (req.method === 'POST' && url.pathname === '/books/v3/contacts') { let b = ''; req.on('data', (c) => b += c); req.on('end', () => { const j = JSON.parse(b || '{}'); const c = Object.assign({ contact_id: 'c' + (contacts.length + 1) }, j); contacts.push(c); res.end(JSON.stringify({ code: 0, message: 'The contact has been added.', contact: c })); }); return; }
  if (req.method === 'POST' && url.pathname === '/books/v3/invoices') { let b = ''; req.on('data', (c) => b += c); req.on('end', () => { const j = JSON.parse(b || '{}'); const n = invoices.length + 1; invoices.push(Object.assign({ invoice_id: 'inv' + n, invoice_number: 'INV-' + String(n).padStart(5, '0') }, j)); res.end(JSON.stringify({ code: 0, message: 'The invoice has been created.', invoice: invoices[n - 1] })); }); return; }
  if (url.pathname === '/_payments') return res.end(JSON.stringify(payments));
  if (url.pathname === '/_bills') return res.end(JSON.stringify(bills));
  if (req.method === 'POST' && url.pathname === '/books/v3/bills') { let b = ''; req.on('data', (c) => b += c); req.on('end', () => { const j = JSON.parse(b || '{}'); const n = bills.length + 1; const bill = Object.assign({ bill_id: 'BILL' + n }, j, { tax_total: taxOf(j.line_items) }); bills.push(bill); res.end(JSON.stringify({ code: 0, message: 'The bill has been created.', bill })); }); return; }
  if (req.method === 'POST' && url.pathname === '/books/v3/customerpayments') { let b = ''; req.on('data', (c) => b += c); req.on('end', () => { const j = JSON.parse(b || '{}'); const n = payments.length + 1; const pay = Object.assign({ payment_id: 'PAY' + n, payment_number: String(n) }, j); payments.push(pay); res.end(JSON.stringify({ code: 0, message: 'The payment has been created.', payment: pay })); }); return; }
  res.statusCode = 404; res.end(JSON.stringify({ code: 5, message: 'Invalid URL' }));
}).listen(Number(process.argv[2] || 9200), () => console.log('fake Zoho on http://localhost:' + (process.argv[2] || 9200)));
