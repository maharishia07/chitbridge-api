// @guard
/**
 * acc-628-rcm-note.test.cjs — ACC-628: a note on a reverse-charge bill takes back what THE BOOKED BILL posted, never what is typed.
 *
 * Hand-worked (IN, 18%): bill 10,000.00, supplier owed 10,000.00, reverse charge 900 + 900.
 *   Full note → supplier 0, owed 0 (typed 18% or 0%: the same). Part 2,000.00 → supplier 8,000.00, owed 720 + 720, claim 720 + 720; composition: cost 9,440.00.
 *   6,000.00 then 6,000.00 → tax back 1,080.00 then 720.00, owed 0, supplier 2,000.00 in debit. 3,333.33 + 3,333.33 + 3,333.34 → owed exactly 0.
 *   Mixed bill (10,000.00 reverse charge + 1,000.00 ordinary): without the line it asks and nothing posts; with it, only that line's tax moves.
 * (AE, 5%): bill 10,000.00, full note → supplier 0, reverse-charge VAT 0, input 0, purchases under reverse charge 0, purchase returns 0 (Box 3 and Box 10 read those ledgers).
 * Posted through the real posting engine. Run on a server: node tests/acc-628-rcm-note.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-rcm-note.js · lib/books.js · lib/books-manual.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { rig, counter, SHOP, SUPP } = require('./support/books-manual-rig.cjs');
const RCM = require('../lib/books-rcm-note');
const { ok, eq, done } = counter();

const IN_BUYER = { Gstin: '33AAAAA0000A1Z5', LglNm: 'Example Shop', State: '33', Pos: '33', Country: 'IN', RegType: 'regular' };
const CARRIER = { LglNm: 'Example Transport', State: '33', Country: 'IN', RegType: 'unregistered' };
const AE_BUYER = { Gstin: '100000000000003', LglNm: 'Example Trading', Country: 'AE', RegType: 'regular' };
const AE_SELLER = { LglNm: 'Example Exporter', Country: 'CN' };
const carriage = (price, rate) => ({ particulars: 'Carriage', quantity: 1, price, hsn: '996511', gst_rate: rate, rcm_category: 'gta' });
const goods = (price, rate) => ({ particulars: 'Cartons', quantity: 1, price, hsn: '4819', gst_rate: rate });
const roles = ['creditors', 'rcm_cgst', 'rcm_sgst', 'rcm_igst', 'rcm_vat', 'input_cgst', 'input_sgst', 'input_igst', 'input_vat', 'purchases', 'purchase_returns', 'purchases_reverse_charge'];

/** one shop's books with chit bills the helper can read back: the invoice is frozen in `held`, the way the chit copy holds it */
async function shopOf(shopRow, setting) {
  const R = await rig(shopRow);
  if (!R) return null;
  const { X } = R, K = require('../lib/books-hooks'), taxCopy = require('../lib/tax-copy');
  let said = 'regular';
  require('../lib/country-setup').registrationOfShop = async () => said;
  const held = new Map();
  taxCopy.copyOn = async (handle, id) => (held.has(String(id)) ? { chit_id: String(id) } : null);
  taxCopy.entryFor = async (header) => ({ invoice: held.get(header.chit_id) });
  const roleOf = (code) => (X.T.accounts.find((account) => account.entity_id === SHOP && account.code === code) || {}).role;
  /** debit less credit, by ledger role, of the lines written since `from` */
  const moved = (from) => {
    const sums = Object.fromEntries(roles.map((role) => [role, 0]));
    X.T.lines.slice(from).forEach((line) => {
      const role = roleOf(line.code);
      sums[role] = Math.round(((sums[role] || 0) * 100 + Number(line.dr_minor) - Number(line.cr_minor))) / 100;
    });
    return sums;
  };
  const currency = setting.functional_currency;
  /** book a chit bill under `id` → the invoice */
  const bill = async (id, lines, seller, buyer) => {
    const invoice = require('../lib/tax-lines').invoiceFor({ lines, seller, buyer, currency, chit_id: id }).invoice;
    held.set(id, invoice);
    const verdict = K.classify({ chit: { chit_id: id, created_at: '2026-10-02T05:00:00Z', purpose: 'invoice', business_json: {}, currency_code: currency }, entry: { sells: false, seller: { entity_id: SUPP }, invoice },
      setting, status: 'accepted' });
    for (const event of verdict.events || [verdict.event]) {
      if (said !== 'regular') require('../lib/books-hooks-use').withoutCredit(event); /* what the shop's registration does to a bill at posting */
      const answer = await X.B.postEntry(X.db, SHOP, event);
      if (!answer.ok) throw new Error('bill not posted: ' + JSON.stringify(answer));
    }
    return invoice;
  };
  let count = 0;
  /** type "Note a difference" against a bill and post it → { answer } or { code, bills } */
  const note = async (id, lines) => {
    count += 1;
    const body = { kind: 'debit_note', supplier: SUPP, against_ref: id, reason: 'return', client_ref: 'n' + count, date: '2026-10-05', lines };
    try {
      const built = await require('../lib/books-manual').BUILD.debit_note({ entity: SHOP, s: setting, cur: currency, by: null }, body);
      const answer = await X.B.postEntry(X.db, SHOP, built.ev);
      return { answer };
    } catch (failure) {
      return { code: failure.code, bills: failure.bills, message: failure.message };
    }
  };
  /** the same note, previewed only → the supplier's debit in major units */
  const preview = async (id, lines) => {
    const body = { kind: 'debit_note', supplier: SUPP, against_ref: id, reason: 'return', client_ref: 'p-' + id, date: '2026-10-05', lines };
    const built = await require('../lib/books-manual').BUILD.debit_note({ entity: SHOP, s: setting, cur: currency, by: null }, body);
    const shown = await X.B.previewEntry(X.db, SHOP, built.ev);
    return (shown.lines || []).filter((row) => row.role === 'creditors').reduce((total, row) => total + Number(row.dr_minor || 0) - Number(row.cr_minor || 0), 0) / 100;
  };
  /** a bill accepted and not completed: nothing is frozen, and what is computed today no longer says reverse charge (the supplier has registered since) */
  const unfreeze = (id) => held.set(id, require('../lib/tax-lines').invoiceFor({ lines: [goods(10000, 18)], seller: CARRIER, buyer: IN_BUYER, currency, chit_id: id }).invoice);
  return { X, bill, note, preview, unfreeze, moved, mark: () => X.T.lines.length, say: (word) => { said = word; } };
}
const line = (price, rate, extra) => Object.assign({ name: 'Back', qty: 1, unit_price: price, gst_rate: rate }, extra || {});
const owed = (sums) => Math.round(-(sums.rcm_cgst + sums.rcm_sgst + sums.rcm_igst + sums.rcm_vat) * 100) / 100;

async function india() {
  const S = await shopOf(null, { enabled: true, walkin_grain: 'day', country: 'IN', functional_currency: 'INR' });
  if (!S) return false;
  const start = async (id, lines) => {
    const from = S.mark();
    await S.bill(id, lines || [carriage(10000, 18)], CARRIER, IN_BUYER);
    return () => S.moved(from);
  };

  for (const [id, rate] of [['b-full', 18], ['b-full-zero', 0]]) {
    const books = await start(id);
    const out = await S.note(id, [line(10000, rate)]);
    eq('IN full note, typed ' + rate + '%: supplier 0, owed 0, input 0', [books().creditors, owed(books()), books().input_cgst, books().input_sgst], [0, 0, 0, 0]);
    ok('IN full note, typed ' + rate + '%: the answer says what falls', /falls by .*1,800\.00/.test(String(out.answer && out.answer.note)), JSON.stringify(out));
  }

  await start('b-preview');
  eq('IN preview of the full note: the supplier is debited the bill, not the bill plus tax', await S.preview('b-preview', [line(10000, 18)]), 10000);

  let books = await start('b-part');
  await S.note('b-part', [line(2000, 18)]);
  eq('IN part 2,000.00: supplier 8,000.00, owed 720 + 720, claim 720 + 720', [-books().creditors, -books().rcm_cgst, -books().rcm_sgst, books().input_cgst, books().input_sgst], [8000, 720, 720, 720, 720]);

  books = await start('b-nofreeze');
  S.unfreeze('b-nofreeze');
  await S.note('b-nofreeze', [line(2000, 18)]);
  await S.note('b-nofreeze', [line(8000, 0)]);
  eq('IN bill with no frozen invoice, one rate: read from the books, part then the rest end every ledger at 0', [books().creditors, books().rcm_cgst, books().rcm_sgst, books().input_cgst, books().input_sgst], [0, 0, 0, 0, 0]);

  books = await start('b-over');
  await S.note('b-over', [line(6000, 18)]);
  eq('IN first 6,000.00: tax back 1,080.00', owed(books()), 720);
  await S.note('b-over', [line(6000, 18)]);
  eq('IN second 6,000.00: owed 0, supplier 2,000.00 in debit', [owed(books()), books().creditors, books().input_cgst], [0, 2000, 0]);

  books = await start('b-thirds');
  for (const value of [3333.33, 3333.33, 3333.34]) await S.note('b-thirds', [line(value, 18)]);
  eq('IN 3,333.33 + 3,333.33 + 3,333.34: exactly 0, CGST and SGST each', [books().rcm_cgst, books().rcm_sgst, books().input_cgst, books().input_sgst, books().creditors], [0, 0, 0, 0, 0]);

  S.say('composition');
  for (const [id, rate] of [['b-comp-full', 18], ['b-comp-zero', 0]]) {
    const whole = await start(id);
    await S.note(id, [line(10000, rate)]);
    eq('IN composition full note, typed ' + rate + '%: supplier 0, owed 0, no cost left, no input', [whole().creditors, owed(whole()), whole().purchases + whole().purchase_returns, whole().input_cgst], [0, 0, 0, 0]);
  }
  books = await start('b-comp');
  await S.note('b-comp', [line(2000, 18)]);
  eq('IN composition part: supplier 8,000.00, owed 720 + 720, cost net 9,440.00, no input', [-books().creditors, owed(books()), books().purchases + books().purchase_returns, books().input_cgst], [8000, 1440, 9440, 0]);
  S.say('regular');

  books = await start('b-mixed', [carriage(10000, 18), goods(1000, 18)]);
  const before = S.mark();
  const asked = await S.note('b-mixed', [line(10000, 18)]);
  eq('IN mixed bill, no line named: asks, nothing posts', [asked.code, S.mark() - before, (asked.bills || []).map((choice) => choice.ref)], ['DEBIT_NOTE_WHICH_LINE', 0, ['0', '1']]);
  await S.note('b-mixed', [line(10000, 18, { bill_line: '0' })]);
  eq('IN mixed bill, the reverse-charge line named: its tax only', owed(books()), 0);

  books = await start('b-plain', [goods(10000, 18)]);
  const plain = S.mark();
  await S.note('b-plain', [line(2000, 0)]);
  eq('IN ordinary bill: unchanged, no reverse charge on the note', owed(S.moved(plain)), 0);
  await refusals(S, start);
  return true;
}

/** the helper refuses in words and posts nothing: a bill it cannot match, and a bill it cannot read */
async function refusals(S, start) {
  await start('b-two-rates', [carriage(10000, 18), carriage(1000, 5)]);
  S.unfreeze('b-two-rates');
  let before = S.mark();
  const unmatched = await S.note('b-two-rates', [line(2000, 18)]);
  eq('IN two rates and no frozen invoice: refused as DEBIT_NOTE_BILL_DIFFERS, nothing posted', [unmatched.code, unmatched.message, S.mark() - before], ['DEBIT_NOTE_BILL_DIFFERS', RCM.DIFFERS, 0]);

  /* a supplier's note that carries its own tax against such a bill: 1,000.00 + 180.00 must not reach the supplier as 2,180.00 */
  const BILL = '6b1f0c2a-7d51-4f0e-9a3b-2c8d5e4f1a90'; /* a note names its bill by a chit id */
  await start(BILL, [carriage(1000, 18)]);
  const registered = { Gstin: '33BBBBB0000B1Z4', LglNm: 'Example Transport', State: '33', Country: 'IN', RegType: 'regular' };
  const theirs = require('../lib/tax-lines').invoiceFor({ lines: [goods(1000, 18)], seller: registered, buyer: IN_BUYER, currency: 'INR', chit_id: 'cn-taxed' }).invoice;
  const verdict = require('../lib/books-hooks').classify({ chit: { chit_id: 'cn-taxed', created_at: '2026-10-05T05:00:00Z', purpose: 'credit_note', business_json: { against: { chit_id: BILL } }, currency_code: 'INR' },
    entry: { sells: false, seller: { entity_id: SUPP }, invoice: theirs }, setting: { enabled: true, walkin_grain: 'day', country: 'IN', functional_currency: 'INR' }, status: 'accepted' });
  before = S.mark();
  let said;
  try { const answer = await S.X.B.postEntry(S.X.db, SHOP, verdict.event); said = answer.code || (answer.ok ? 'posted' : JSON.stringify(answer)); } catch (failure) { said = failure.code; console.log('     ' + failure.message); }
  console.log('     the note, supplier debit: ' + S.moved(before).creditors);
  eq('IN a note carrying its own tax on a reverse-charge bill: refused, nothing posted', [said, S.mark() - before], ['DEBIT_NOTE_BILL_DIFFERS', 0]);

  await start('b-unread');
  const taxCopy = require('../lib/tax-copy'), readCopy = taxCopy.copyOn;
  taxCopy.copyOn = async () => { throw new Error('the chit could not be read'); };
  before = S.mark();
  const unread = await S.note('b-unread', [line(2000, 18)]);
  taxCopy.copyOn = readCopy;
  eq('IN the chit cannot be read: the note fails closed, nothing posted', [unread.answer, unread.message, S.mark() - before], [undefined, 'the chit could not be read', 0]);
}

/** the helper's own two doors, with no books behind them */
async function ownRules() {
  const others = [{ type: 'purchase', against_ref: 'b1', party: 'p1' }, { type: 'purchase_return', party: 'p1' }, { type: 'purchase_return', against_ref: 'b1' },
    { type: 'purchase_return', against_ref: 'b1', party: 'p1', rcm_settled: true }];
  const given = JSON.stringify(others);
  for (const event of others) await RCM.settle(null, SHOP, {}, event); /* a null handle: any read would throw */
  eq('settle: another event, no bill named, no supplier, or already settled: nothing is read and nothing rewritten', JSON.stringify(others), given);
  const asked = RCM.askWhichLine({ currency: 'INR', lines: [{ ref: '0', name: 'Carriage', base: 1000000, rcm: true }, { ref: '1', name: 'Cartons', base: 100000, rcm: false }] });
  eq('askWhichLine: the code, and each line says who charged its tax', [asked.code, asked.bills.map((choice) => /tax you pay yourself$/.test(choice.words)), /tax charged by the supplier$/.test(asked.bills[1].words)],
    ['DEBIT_NOTE_WHICH_LINE', [true, false], true]);
}

async function emirates() {
  const S = await shopOf({ country: 'AE', currency_code: 'AED', gstn: '100000000000003', timezone: 'Asia/Dubai', policy_flags: { gst_registration: 'regular' } },
    { enabled: true, walkin_grain: 'day', country: 'AE', functional_currency: 'AED' });
  if (!S) return false;
  const from = S.mark();
  await S.bill('a-full', [{ particulars: 'Imported goods', quantity: 1, price: 10000, gst_rate: 5, rcm_category: 'import_goods' }], AE_SELLER, AE_BUYER);
  const out = await S.note('a-full', [line(10000, 5)]);
  const books = S.moved(from);
  console.log('   said: ' + JSON.stringify(out).slice(0, 300) + ' · lines: ' + JSON.stringify(S.X.T.lines.slice(from).map((row) => [row.code, Number(row.dr_minor) - Number(row.cr_minor)])));
  eq('AE full note: supplier, reverse-charge VAT, input, reverse-charge purchases, purchase returns all 0', [books.creditors, books.rcm_vat, books.input_vat, books.purchases_reverse_charge, books.purchase_returns], [0, 0, 0, 0, 0]);
  return true;
}

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');
ok('guard: the composition of every entry asks the one helper', /books-rcm-note'\)\.settle\(/.test(read('books.js')));
ok('guard: the typed note asks it before any tax question', /books-rcm-note'\)\.typedBill\(/.test(read('books-manual.js')));

(async () => {
  if (!(await india())) return console.log('   SKIP: no engines source');
  await emirates();
  await ownRules();
  done();
})().catch((failure) => { console.log('   CRASH ' + (failure && failure.stack)); process.exitCode = 1; });
