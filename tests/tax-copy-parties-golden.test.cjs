#!/usr/bin/env node
// @guard
/**
 * tax-copy-parties-golden.test.cjs — lib/tax-copy.js partiesFor picks the same seller and buyer after its readability split: unit, refusal and fail closed
 *
 * OWNS      the replay of tests/fixtures/tax-copy-parties-golden.json: partiesFor over every branch — my own counter sale (walk-in, a customer with a GSTIN, a customer on the rail),
 *           a captured message sale, a storefront order I received and one I sent, a rail invoice I received and one I sent, my copy of a counter bill I bought, a captured supplier bill
 *           (known supplier, named only, a typed vendor state), a seller with no country (trades in mine), a cross-border seller, a missing other party (no identity row), an Indian GSTIN
 *           versus an Australian ABN versus none, and the price-includes-tax flag of the selling row. Recorded from the code BEFORE the split (`--golden-write`); a changed seller,
 *           buyer, side or flag fails closed (exit 1).
 * CALLED BY scripts/guards.cjs · CI. No database: the month's identity rows are handed in (`known`).
 * FLOW      identity rows below → partiesFor(header, me, rows) → JSON → compared with the fixture byte for byte
 */
'use strict';
const fs = require('fs');
const path = require('path');
const taxCopy = require('../lib/tax-copy');

const FIXTURE = path.join(__dirname, 'fixtures', 'tax-copy-parties-golden.json');
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RAVI = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SYD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const NOCOUNTRY = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const GONE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const row = (id, extra) => Object.assign({ identity_id: id, gstn: null, display_name: null, policy_flags: {}, country: null, address: null, timezone: null }, extra);
const rows = () => new Map([
  [ME, row(ME, { gstn: '27AAAAA0000A1Z5', display_name: 'My Shop', country: 'IN', timezone: 'Asia/Kolkata', address: '1 Main Rd', policy_flags: { price_includes_tax: 'yes' } })],
  [RAVI, row(RAVI, { gstn: '29BBBBB1111B1Z6', display_name: 'Ravi Traders', country: 'IN' })],
  [SUP, row(SUP, { gstn: '07CCCCC2222C1Z7', display_name: 'Delhi Supplies', country: 'IN', policy_flags: { price_includes_tax: 'yes' } })],
  [SYD, row(SYD, { gstn: '51824753556', display_name: 'Sydney Pty', country: 'AU' })],
  [NOCOUNTRY, row(NOCOUNTRY, { display_name: 'Drifter' })]
]);
const counterBill = { bill_no: 'C1/26-27/0007', till: { id: 't1' } };
const headers = {
  ownWalkIn: { sender_entity_id: ME, purpose: 'order', all_recipients: [{ entity_id: ME, role: 'receiver' }], business_json: { customer: { name: 'Walk Customer', phone: '999' }, ...counterBill } },
  ownGstinCustomer: { sender_entity_id: ME, purpose: 'order', all_recipients: [{ entity_id: ME, role: 'receiver' }], business_json: { customer: { name: 'Biz', gstin: ' 29bbbbb1111b1z6 ', email: 'b@example.com' }, ...counterBill } },
  ownRailCustomer: { sender_entity_id: ME, purpose: 'order', all_recipients: [{ entity_id: ME, role: 'sender' }, { entity_id: RAVI, role: 'receiver' }], business_json: { customer: { name: 'Ravi', entity_id: RAVI }, ...counterBill } },
  ownRailCustomerNoGstin: { sender_entity_id: ME, purpose: 'order', all_recipients: [{ entity_id: ME, role: 'sender' }, { entity_id: NOCOUNTRY, role: 'receiver' }], business_json: { customer: { name: 'Drift', entity_id: NOCOUNTRY }, ...counterBill } },
  ownCapturedMessage: { sender_entity_id: ME, purpose: 'order', all_recipients: [{ entity_id: ME, role: 'receiver' }], business_json: { via: { name: 'Asha', from: '+91 98', channel: 'whatsapp' } } },
  ownCounterWithDelivery: { sender_entity_id: ME, purpose: 'order', all_recipients: [{ entity_id: ME, role: 'receiver' }], business_json: { customer: { name: 'Far' }, delivery: { state_code: '29' }, ...counterBill } },
  ownCapturedDeliveryBillTo: { sender_entity_id: ME, purpose: 'order', all_recipients: [{ entity_id: ME, role: 'receiver' }], business_json: { via: { name: 'Zed' }, delivery: { bill_to_ship_to: true } } },
  orderReceived: { sender_entity_id: RAVI, purpose: 'order', all_recipients: [{ entity_id: RAVI, role: 'sender' }, { entity_id: ME, role: 'receiver' }], business_json: {} },
  orderSent: { sender_entity_id: ME, purpose: 'order', all_recipients: [{ entity_id: ME, role: 'sender' }, { entity_id: SUP, role: 'receiver' }], business_json: {} },
  offerReceivedDelivery: { sender_entity_id: RAVI, purpose: 'offer', all_recipients: [{ entity_id: RAVI, role: 'sender' }, { entity_id: ME, role: 'receiver' }], business_json: { delivery: { bill_to_ship_to: true } } },
  invoiceReceived: { sender_entity_id: SUP, purpose: 'invoice', all_recipients: [{ entity_id: SUP, role: 'sender' }, { entity_id: ME, role: 'receiver' }], business_json: {} },
  invoiceSent: { sender_entity_id: ME, purpose: 'invoice', all_recipients: [{ entity_id: ME, role: 'sender' }, { entity_id: RAVI, role: 'receiver' }], business_json: {} },
  invoiceSentCrossBorder: { sender_entity_id: ME, purpose: 'invoice', all_recipients: [{ entity_id: ME, role: 'sender' }, { entity_id: SYD, role: 'receiver' }], business_json: {} },
  invoiceFromSydney: { sender_entity_id: SYD, purpose: 'invoice', all_recipients: [{ entity_id: SYD, role: 'sender' }, { entity_id: ME, role: 'receiver' }], business_json: {} },
  invoiceFromNoCountry: { sender_entity_id: NOCOUNTRY, purpose: 'invoice', all_recipients: [{ entity_id: NOCOUNTRY, role: 'sender' }, { entity_id: ME, role: 'receiver' }], business_json: {} },
  invoiceFromMissingRow: { sender_entity_id: GONE, purpose: 'invoice', all_recipients: [{ entity_id: GONE, role: 'sender' }, { entity_id: ME, role: 'receiver' }], business_json: {} },
  invoiceSentToMissingRow: { sender_entity_id: ME, purpose: 'invoice', all_recipients: [{ entity_id: ME, role: 'sender' }, { entity_id: GONE, role: 'receiver' }], business_json: {} },
  invoiceNoRecipient: { sender_entity_id: ME, purpose: 'invoice', all_recipients: [], business_json: {} },
  theirCounterBill: { sender_entity_id: SUP, purpose: 'order', all_recipients: [{ entity_id: SUP, role: 'sender' }, { entity_id: ME, role: 'receiver' }], business_json: { ...counterBill, customer: { name: 'me', entity_id: ME } } },
  theirCounterBillInvoice: { sender_entity_id: SUP, purpose: 'invoice', all_recipients: [{ entity_id: SUP, role: 'sender' }, { entity_id: ME, role: 'receiver' }], business_json: { ...counterBill, delivery: { state_code: '07' } } },
  capturedKnownSupplier: { sender_entity_id: ME, purpose: 'receipt', all_recipients: [], business_json: { their_bill: { no: 'B-9', total: 1180 }, party: { party_id: SUP, name: 'Delhi Supplies' }, input_tax: { inclusive: true } } },
  capturedNamedOnly: { sender_entity_id: ME, purpose: 'receipt', all_recipients: [], business_json: { their_bill: { no: 'B-10', total: 500 }, party: { name: 'Corner Store' } } },
  capturedNoName: { sender_entity_id: ME, purpose: 'receipt', all_recipients: [], business_json: { their_bill: { no: 'B-11', total: 500 } } },
  capturedVendorState: { sender_entity_id: ME, purpose: 'receipt', all_recipients: [], business_json: { their_bill: { no: 'B-12', total: 500 }, party: { name: 'Hill Store' }, input_tax: { vendor_state: ' 33 ', inclusive: false } } },
  capturedSydneySupplier: { sender_entity_id: ME, purpose: 'receipt', all_recipients: [], business_json: { their_bill: { no: 'B-13', total: 500 }, party: { party_id: SYD } } },
  receiptWithoutTheirBill: { sender_entity_id: ME, purpose: 'receipt', all_recipients: [{ entity_id: ME, role: 'receiver' }], business_json: {} }
};
const run = async () => {
  const out = {};
  for (const [name, header] of Object.entries(headers)) {
    try {
      out[name] = await taxCopy.partiesFor(header, ME, rows());
    } catch (failure) {
      out[name] = { threw: String(failure && failure.message).slice(0, 100) };
    }
  }
  out.missingMeRow = await taxCopy.partiesFor(headers.invoiceReceived, GONE, rows()).catch((failure) => ({ threw: String(failure.message).slice(0, 100) }));
  return out;
};

(async () => {
  const text = JSON.stringify(await run(), null, 1);
  let checks = 0;
  if (process.argv.includes('--golden-write')) {
    fs.writeFileSync(FIXTURE, text);
    console.log('  recorded ' + text.length + ' bytes');
  } else {
    checks++;
    const same = fs.existsSync(FIXTURE) && fs.readFileSync(FIXTURE, 'utf8') === text;
    console.log((same ? '  ok    ' : '  FAIL  ') + 'partiesFor answers the recorded sides, parties and flags for every branch (a changed answer fails closed)');
    if (!same) process.exitCode = 1;
  }
  console.log(checks + ' checks');
  setTimeout(() => process.exit(process.exitCode || 0), 50);
})();
