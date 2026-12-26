/*
 * OWNS      printing the slip on paper: finding the thermal printer and sending it ESC/POS bytes. Also dayFiles(): the shop's day and the day files of till.js
 *            (CTR-303) - here because an older counter's update list already fetches this file
 * CALLED BY tools/tally-connector/till.js, tests/printer.test.js
 * FLOW      till.js hands it the slip, it builds the bytes and sends them to the chosen printer
 * CARD      23-connectors-and-integrations/tally-connector
 */
'use strict';
/**
 * printer.js — THE SLIP, ON PAPER (2026-09-08). Athi: *"can you detect the printer, I have now connected through USB, thermal
 * printer, not sure how to add it."*
 *
 * ── WHY THIS FILE EXISTS ──────────────────────────────────────────────────────────────────────────────────────
 * The browser can only ever offer a PRINT DIALOG: a person has to pick the printer, the margins and the paper, on every bill. At a
 * counter with a queue that is not printing, it is an interruption with a printer attached. The little program runs ON the shop PC,
 * so it can send the bill straight to the till printer and be done — which is the whole reason the desktop version exists.
 *
 * ── WHAT IT SENDS ─────────────────────────────────────────────────────────────────────────────────────────────
 * ESC/POS: the command language every thermal receipt printer speaks — Epson TM series, and the hundred clones that copied it. Bold
 * for the total, double height for the shop's name, a partial cut at the end, and the pulse that opens a cash drawer. A driver
 * rendering an HTML page cannot do the cut or the drawer, which is why this is raw bytes and not a document.
 *
 * ── HOW IT REACHES THE PRINTER ON WINDOWS ─────────────────────────────────────────────────────────────────────
 * Through the spooler, by name — no sharing, no port guessing, no extra install. PowerShell compiles a few lines of C# that call
 * winspool.drv the way every POS application has since 1995 (OpenPrinter · StartDocPrinter · WritePrinter). RAW means the bytes reach
 * the printer untouched, which is the only way a cut command survives.
 * ⚠️ It needs a QUEUE to exist: a USB thermal printer with no driver installed is invisible to the spooler however well the cable is
 * plugged in. `list()` reports exactly what Windows can see, so the screen can say which of the two problems it is.
 *
 * ⚠️ IT NEVER BLOCKS A SALE (rule 4). Every failure here is reported and swallowed: the bill is already on disk and already queued
 * before anything is printed, and a shop with a jammed printer must go on selling.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const ESC = 0x1b, GS = 0x1d;
const B = (...a) => Buffer.from(a);

/* ── the language ────────────────────────────────────────────────────────────────────────────────────────────── */
const CMD = {
  init: B(ESC, 0x40),                       // wake up, forget whatever the last job left set
  boldOn: B(ESC, 0x45, 1), boldOff: B(ESC, 0x45, 0),
  left: B(ESC, 0x61, 0), centre: B(ESC, 0x61, 1), right: B(ESC, 0x61, 2),
  big: B(GS, 0x21, 0x11), normal: B(GS, 0x21, 0x00),   // double width AND height, then back
  feed: (n) => B(ESC, 0x64, n),
  cut: B(GS, 0x56, 66, 0),                  // partial cut, after feeding the paper clear of the head
  /* ⚠️ THE DRAWER IS NOT A PRINTER COMMAND, it is a pulse on the printer's kick-out socket. 100 ms on, 100 ms off — the figures
     every drawer maker prints on the box. Sending it when no drawer is attached does nothing at all. */
  drawer: B(ESC, 0x70, 0, 25, 250),
};

/** what a receipt printer can hold on one line: 42 characters at 80 mm, 32 at 58 mm */
function widthOf(mm) { return Number(mm) === 58 ? 32 : 42; }

/* ── laying out a line of a bill ─────────────────────────────────────────────────────────────────────────────── */
/** "Rice 25 kg .................. 1,180.00" — the two halves of every receipt line there has ever been */
function pair(left, right, w) {
  const l = String(left == null ? '' : left), r = String(right == null ? '' : right);
  if (l.length + r.length + 1 > w) return l.slice(0, Math.max(0, w - r.length - 1)) + ' ' + r;
  return l + ' '.repeat(w - l.length - r.length) + r;
}
const centre = (t, w) => { const s = String(t || ''); const pad = Math.max(0, Math.floor((w - s.length) / 2)); return ' '.repeat(pad) + s; };
const rule = (w, ch) => (ch || '-').repeat(w);
/** a long product name wraps rather than being cut off — a customer must be able to read what they bought */
function wrap(t, w) {
  const words = String(t || '').split(/\s+/).filter(Boolean);
  const out = []; let line = '';
  for (const word of words) {
    if (!line.length) line = word;
    else if ((line + ' ' + word).length <= w) line += ' ' + word;
    else { out.push(line); line = word; }
  }
  if (line.length) out.push(line);
  return out.length ? out : [''];
}
const money = (n) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);

/**
 * ⭐ THE SAME BILL THE SCREEN SHOWED, AS PAPER. It takes the document the counter already built — a sale, a goods receipt or a
 * despatch note — and lays it out for a roll. Nothing is recalculated here: a printer that did its own arithmetic would be a second
 * opinion about money.
 */
function slipBytes(doc, shop, opts) {
  const o = opts || {};
  const w = widthOf(o.mm);
  const parts = [CMD.init];
  const line = (t) => { parts.push(Buffer.from(String(t == null ? '' : t) + '\n', 'binary')); };
  const kind = doc.kind === 'receipt' ? 'receipt' : (doc.kind === 'despatch' ? 'despatch' : 'bill');

  parts.push(CMD.centre, CMD.big);
  line((shop && shop.name) || '');
  parts.push(CMD.normal);
  if (shop && shop.address) wrap(shop.address, w).forEach(line);
  if (shop && shop.phone) line('Ph ' + shop.phone);
  if (shop && shop.gstin && kind === 'bill' && doc.kind !== 'cash') line('GSTIN ' + shop.gstin);

  parts.push(CMD.boldOn);
  line(kind === 'receipt' ? 'GOODS RECEIVED' : (kind === 'despatch' ? 'PACKING SLIP' : title(doc)));
  parts.push(CMD.boldOff, CMD.left);
  line(rule(w));

  line(pair(doc.no || '', new Date(doc.at || Date.now()).toLocaleString(), w));
  if (kind === 'bill') line(pair((doc.by && doc.by.name) || '', (doc.customer && doc.customer.name) || 'Walk-in', w));
  /* ⭐ BOOKS v2 — a credit bill says so on the paper, and when it is due */
  if (kind === 'bill' && doc.terms) line(pair('ON CREDIT', doc.terms.due_date ? 'Due by ' + doc.terms.due_date : "shop's terms", w));
  if (kind === 'receipt') {
    line(pair('From', (doc.vendor && doc.vendor.name) || ''));
    if (doc.their_bill && doc.their_bill.no) line(pair('Their bill', doc.their_bill.no, w));
  }
  if (kind === 'despatch') {
    line(pair('To', (doc.against && doc.against.party) || '', w));
    if (doc.ref) line(pair('LR / vehicle', doc.ref, w));
    line(pair('Cartons', String(doc.cartons || 1) + (doc.weight ? ' · ' + doc.weight + ' kg' : ''), w));
  }
  line(rule(w));

  for (const l of (doc.lines || [])) {
    const qty = kind === 'receipt' ? l.counted : (kind === 'despatch' ? l.picked : l.qty);
    const amount = kind === 'despatch' ? (qty + ' ' + (l.unit || '')) : money(kind === 'receipt' ? l.value : l.net);
    wrap(l.name, w).forEach(line);
    let sub = '  ' + qty + ' ' + (l.unit || '');
    if (kind !== 'despatch' && l.price != null) sub += ' x ' + money(l.price);
    if (kind !== 'despatch' && l.rate != null) sub += ' x ' + money(l.rate);
    line(pair(sub, amount, w));
    if (kind === 'bill' && l.off) line('  offer -' + money(l.save));
    if (kind === 'receipt' && l.difference) line('  ' + (l.difference > 0 ? 'excess ' + l.difference : 'short ' + (-l.difference)) + (l.reason ? ' · ' + l.reason : ''));
    if (kind === 'despatch' && l.short > 0) line('  short ' + l.short + (l.reason ? ' · ' + l.reason : ''));
  }
  line(rule(w));

  if (kind === 'bill') {
    if (doc.saved > 0) line(pair('You saved', '-' + money(doc.saved), w));
    if (doc.kind === 'tax') { line(pair('Taxable', money(doc.taxable), w)); line(pair('GST', money(doc.tax), w)); }
    parts.push(CMD.boldOn); line(pair('TOTAL', money(doc.total), w)); parts.push(CMD.boldOff);
    for (const p of (doc.payments || [])) line(pair(p.how, money(p.amount), w));
    if (doc.change > 0) line(pair('Change', money(doc.change), w));
  } else if (kind === 'receipt') {
    line(pair('Goods', money(doc.goods), w));
    if (doc.extras > 0) line(pair('Freight and costs', money(doc.extras), w));
    parts.push(CMD.boldOn); line(pair('LANDED', money(doc.landed_total), w)); parts.push(CMD.boldOff);
    if (doc.their_bill && doc.their_bill.total != null) line(pair('Their bill says', money(doc.their_bill.total), w));
  }

  line(rule(w));
  parts.push(CMD.centre);
  if (kind === 'bill') line('Thank you · visit again');
  if (kind === 'receipt') line('What we counted.');
  if (kind === 'despatch') line('Check this before signing.');
  line('Billed on ChitBridge');
  parts.push(CMD.left, CMD.feed(4));
  if (o.drawer && kind === 'bill') parts.push(CMD.drawer);   /* only a sale opens a drawer */
  if (o.cut !== false) parts.push(CMD.cut);
  return Buffer.concat(parts);
}
function title(doc) { return doc.kind === 'tax' ? 'TAX INVOICE' : (doc.kind === 'supply' ? 'BILL OF SUPPLY' : 'CASH MEMO'); }

/* ── Windows: what is installed, and sending bytes to it ─────────────────────────────────────────────────────── */
const ps = (script, cb) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
  { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, cb);

/**
 * every printer Windows can see, and whether one of them looks like a receipt printer.
 * ⚠️ A USB THERMAL PRINTER WITH NO DRIVER IS NOT IN THIS LIST however well the cable is plugged in — so the screen can tell the
 * difference between "no printer" and "no driver", which are two completely different jobs for the shopkeeper.
 */
function list(cb) {
  if (process.platform !== 'win32') return cb(null, { printers: [], why: 'this is not Windows' });
  ps('Get-Printer | Select-Object Name,DriverName,PortName,PrinterStatus | ConvertTo-Json -Compress', (err, out) => {
    if (err) return cb(null, { printers: [], why: String(err.message || err).slice(0, 200) });
    let rows = [];
    try { const j = JSON.parse(String(out || '[]').trim() || '[]'); rows = Array.isArray(j) ? j : [j]; } catch (e) { console.warn('the printer list could not be read: ' + e.message); rows = []; }
    const looksThermal = (r) => /tm-|thermal|receipt|pos-?\d|epson|star |bixolon|rongta|tvs |80mm|58mm/i.test(String(r.Name) + ' ' + String(r.DriverName));
    cb(null, { printers: rows.map((r) => ({ name: r.Name, driver: r.DriverName, port: r.PortName, status: r.PrinterStatus, thermal: looksThermal(r) })) });
  });
}

/**
 * ⭐ RAW, THROUGH THE SPOOLER, BY NAME. The few lines of C# below are the Win32 calls every POS application has used for thirty
 * years; PowerShell compiles them on the spot, so there is nothing to install and nothing to share.
 * ⚠️ RAW is the point. Anything that renders — Out-Printer, a driver's own dialog — will silently drop the cut and the drawer pulse,
 * because those are not characters.
 */
const RAW_CS = [
  'using System;using System.IO;using System.Runtime.InteropServices;',
  'public class CBRaw{',
  ' [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public class DOCINFO{ [MarshalAs(UnmanagedType.LPWStr)] public string pDocName; [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile; [MarshalAs(UnmanagedType.LPWStr)] public string pDataType; }',
  ' [DllImport("winspool.drv",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool OpenPrinter(string src,out IntPtr h,IntPtr pd);',
  ' [DllImport("winspool.drv",SetLastError=true)] static extern bool ClosePrinter(IntPtr h);',
  ' [DllImport("winspool.drv",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool StartDocPrinter(IntPtr h,int level,[In,MarshalAs(UnmanagedType.LPStruct)] DOCINFO di);',
  ' [DllImport("winspool.drv",SetLastError=true)] static extern bool EndDocPrinter(IntPtr h);',
  ' [DllImport("winspool.drv",SetLastError=true)] static extern bool StartPagePrinter(IntPtr h);',
  ' [DllImport("winspool.drv",SetLastError=true)] static extern bool EndPagePrinter(IntPtr h);',
  ' [DllImport("winspool.drv",SetLastError=true)] static extern bool WritePrinter(IntPtr h,IntPtr buf,int count,out int written);',
  ' public static void Send(string printer,string file){',
  '  byte[] bytes=File.ReadAllBytes(file); IntPtr h; if(!OpenPrinter(printer,out h,IntPtr.Zero)) throw new Exception("the spooler would not open "+printer);',
  '  try{ DOCINFO di=new DOCINFO(); di.pDocName="ChitBridge slip"; di.pDataType="RAW";',
  '   if(!StartDocPrinter(h,1,di)) throw new Exception("the printer refused the job");',
  '   StartPagePrinter(h); IntPtr p=Marshal.AllocCoTaskMem(bytes.Length); Marshal.Copy(bytes,0,p,bytes.Length); int wrote;',
  '   WritePrinter(h,p,bytes.Length,out wrote); Marshal.FreeCoTaskMem(p); EndPagePrinter(h); EndDocPrinter(h);',
  '  } finally { ClosePrinter(h); } } }',
].join('');

function sendRaw(printer, buf, cb) {
  if (process.platform !== 'win32') return cb(new Error('printing straight to a printer is Windows-only for now'));
  const file = path.join(os.tmpdir(), 'cb-slip-' + Date.now() + '.bin');
  try { fs.writeFileSync(file, buf); } catch (e) { return cb(e); }
  const script = "Add-Type -TypeDefinition @'\n" + RAW_CS + "\n'@ ; [CBRaw]::Send('" + String(printer).replace(/'/g, "''") + "','" + file.replace(/'/g, "''") + "')";
  ps(script, (err, out, errOut) => {
    try { fs.unlinkSync(file); } catch (e) { console.warn('the printed slip file could not be removed: ' + e.message); }
    if (err) return cb(new Error(String((errOut || err.message || '')).split('\n')[0].slice(0, 200)));
    cb(null, { ok: true });
  });
}

/** the whole job: lay the document out and send it. Never throws — a printer is never allowed to cost a sale. */
function print(doc, shop, opts, cb) {
  const o = opts || {};
  if (!o.printer) return cb(null, { ok: false, why: 'no printer chosen yet' });
  let buf;
  try { buf = slipBytes(doc, shop, o); } catch (e) { return cb(null, { ok: false, why: 'the slip could not be laid out: ' + e.message }); }
  sendRaw(o.printer, buf, (err) => cb(null, err ? { ok: false, why: err.message } : { ok: true }));
}

/** a page of proof: every width, the cut, and the drawer if one is attached */
function testPage(shop, opts) {
  const w = widthOf((opts || {}).mm);
  return slipBytes({
    kind: 'cash', no: 'TEST', at: new Date().toISOString(),
    customer: { name: 'Test print' }, by: { name: 'ChitBridge' },
    lines: [{ name: 'If you can read this line, the printer is set up', qty: 1, unit: 'test', price: 0, net: 0 },
            { name: 'A long product name that has to wrap onto a second line so the customer can still read what they bought', qty: 2, unit: 'piece', price: 12.5, net: 25 }],
    total: 25, payments: [{ how: 'Cash', amount: 25 }], change: 0, saved: 0,
  }, shop || { name: 'Test print', address: String(w) + ' characters wide' }, opts);
}

/**
 * ── THE DAY'S FILES ── not printing: this file is here because a counter that updates itself fetches only the files its OLD
 * list names, and this one is small. It takes what it needs from till.js and hands the day functions back.
 */
/* what till.js hands over once, at boot: its data folder, its file names and its readers */
let DIR, dayPaths, log, rollup, readLines, appendLine, readSummary, queuedDays, todayTotals, currentSnapshot;
/** → the day functions below, working on till.js's own files */
function dayFiles(given) {
  ({ DIR, paths: dayPaths, log, rollup, readLines, appendLine, readSummary, queuedDays, todayTotals, currentSnapshot } = given);
  return { shopDay, today, dayShifted, rowsOfDay, appendRow, rowsByDay, summariesHolding, unsummed, daysOnDisk, summaryKeys, billsAnswer, filesDue, namesToRoll };
}

/** the YYYY-MM-DD of a moment in an IANA zone (none named = this PC's), the twin of the page's dayInZone (till.html); '' for no moment or a zone Intl refuses */
function dayInZone(moment, zone) {
  const at = new Date(moment);
  if (isNaN(at)) return '';
  const parts = {}, format = dayFormat(zone);
  if (!format) return '';
  format.formatToParts(at).forEach((part) => { parts[part.type] = part.value; });
  return parts.year + '-' + parts.month + '-' + parts.day;
}
/** one formatter a zone: the roll-up asks this for every bill on disk */
const DAY_FORMATS = new Map();
function dayFormat(zone) {
  if (!DAY_FORMATS.has(zone)) DAY_FORMATS.set(zone, newDayFormat(zone));
  return DAY_FORMATS.get(zone);
}
/** null for a zone Intl refuses, said once */
function newDayFormat(zone) {
  const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
  if (zone) options.timeZone = zone;
  try { return new Intl.DateTimeFormat('en-US', options); }
  catch (e) { console.warn('the time zone ' + zone + ' is not known here, so this PC\'s own day is used: ' + e.message); return null; }
}

/**
 * ── THE SHOP'S DAY (CTR-303) ── never the UTC day: in Sydney that turns at 10:00 or 11:00, so a report left the morning out.
 * The zone is read the way the page reads it (shopTz): the shop's own, else its pack's single zone, else this PC's.
 */
function shopZone() {
  const snapshot = currentSnapshot();
  const shop = (snapshot && snapshot.shop) || {};
  return shop.timezone || (shop.country ? packZone(shop.country) : undefined);
}
/** the pack's zone when the country has one only, read from the tax engine this PC cached — a browser file, so it is given a window */
const PACK_ZONES = new Map();
let taxEngineAskedAt = 0;
function packZone(country) {
  if (!PACK_ZONES.has(country)) {
    /* no tax engine cached yet: this PC's zone, and asked again a minute later - not once a bill */
    if (Date.now() - taxEngineAskedAt < 60000) return undefined;
    if (!fs.existsSync(dayPaths.engine('tax'))) { taxEngineAskedAt = Date.now(); return undefined; }
    PACK_ZONES.set(country, readPackZone(country));
  }
  return PACK_ZONES.get(country);
}
function readPackZone(country) {
  try {
    const page = {}; page.window = page;
    require('vm').runInNewContext(fs.readFileSync(dayPaths.engine('tax'), 'utf8'), page);
    const pack = page.CBRegulation.packFor(country);
    return pack && pack.timeZones && pack.timeZones.length === 1 ? pack.timeZones[0] : undefined;
  } catch (e) { log('the pack zone of ' + country + ' could not be read, so this PC\'s zone is used: ' + e.message); return undefined; }
}
/** one answer a quarter hour and zone: every zone's midnight falls on a quarter hour, and formatting each bill's time was the slow part */
const QUARTER_DAYS = new Map();
/** the shop's day of a moment, '' for no moment */
function shopDay(at) {
  const zone = shopZone(), moment = new Date(at);
  if (isNaN(moment)) return '';
  const key = zone + '|' + Math.floor(moment.getTime() / 900000);
  if (!QUARTER_DAYS.has(key)) QUARTER_DAYS.set(key, dayOfMoment(moment, zone));
  return QUARTER_DAYS.get(key);
}
function dayOfMoment(moment, zone) {
  const zoned = dayInZone(moment, zone) || dayInZone(moment);
  if (zoned) return zoned;
  const pad = (n) => String(n).padStart(2, '0');
  return moment.getFullYear() + '-' + pad(moment.getMonth() + 1) + '-' + pad(moment.getDate());
}
const today = () => shopDay(Date.now());
const dayShifted = (day, by) => new Date(Date.parse(day + 'T00:00:00Z') + by * 86400000).toISOString().slice(0, 10);
/**
 * The rows of one shop day. A file written before CTR-303 is named by the UTC day, one day either side at most: the three are
 * read and each row is placed by its own time. No file is renamed or rewritten. `file` is dayPaths.bills or dayPaths.docs.
 */
function rowsOfDay(file, day) {
  return [-1, 0, 1].flatMap((by) => {
    const name = dayShifted(day, by), path = file(name);
    if (holdsNone(path, day)) return [];
    return dayRows(path, name).filter(([held]) => held === day).map(([, row]) => row);
  });
}
/* the shop days each file held when it was last parsed: a file without the day asked for is not parsed again until it changes */
const HELD = new Map();
const stampOf = (path) => { const state = fs.statSync(path, { throwIfNoEntry: false }); return (state ? state.size + '/' + state.mtimeMs : 'none') + '/' + shopZone(); };
function holdsNone(path, day) {
  const held = HELD.get(path);
  return !!held && !held.days.has(day) && held.stamp === stampOf(path);
}
/** every row of a file with its shop day (the file's name for a row without a time) → [[day, row]] */
function dayRows(path, name) {
  const stamp = stampOf(path), rows = readLines(path).map((row) => [shopDay(row.at) || name, row]);
  HELD.set(path, { stamp, days: new Set(rows.map(([day]) => day)) });
  return rows;
}
/** a row is filed under the shop day of its own time */
function appendRow(file, row) { appendLine(file(shopDay(row.at) || today()), row); }
/** every row of these files under its shop day → Map(day → rows) */
function rowsByDay(file, names) {
  const out = new Map();
  names.forEach((name) => dayRows(file(name), name).forEach(([day, row]) => {
    if (!out.has(day)) out.set(day, []);
    out.get(day).push(row);
  }));
  return out;
}
/** the day summaries, of this day and its neighbours, that already hold a bill of `rows` */
function summariesHolding(day, rows) {
  const near = [-1, 0, 1].map((by) => readSummary('day', dayShifted(day, by))).filter(Boolean);
  return near.filter((sum) => rows.some((row) => (sum.bill_nos || []).includes(row.no)));
}
/** the rows of a day that no written day summary holds yet: a number summed under the old UTC day is never summed again */
function unsummed(day, rows) {
  const held = new Set(summariesHolding(day, rows).flatMap((sum) => sum.bill_nos));
  return rows.filter((row) => !(row.no && held.has(row.no)));
}

/**
 * ── ⭐⭐⭐ THE ROLLUP: DAY → WEEK → MONTH ([TILL-122]) ───────────────────────────────
 *
 * Athi: *"assuming we are summarising once per day, we have to set the status that summarised … each week
 * summarise day chit to week chit. summarise, summarise month chit, so we will have 365 chit per year, if we
 * want to check trend on weekly basis we have 52 chit, monthly trend we can look at 12 chit, that is all."*
 *
 * ⚠️⚠️ ONLY A CLOSED PERIOD IS EVER SUMMARISED. A summary of today would change after it was published, and
 * once the bills behind it are gone nobody could correct it. rollup.isClosed decides, against a clock passed
 * in, so the boundary is testable rather than whatever the machine believes at the time.
 *
 * ⚠️ AND IT IS FOLDED, NOT RE-READ. A week is built from its seven DAY summaries, which is the whole reason
 * the daily detail can eventually go — tests/rollup.test.js holds fold() equal to summarising the bills
 * directly, and that equality is the only thing that makes purging safe.
 */
function daysOnDisk() {
  if (!fs.existsSync(DIR)) return [];
  try {
    return fs.readdirSync(DIR).map((n) => (/^bills-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n) || [])[1]).filter(Boolean).sort();
  } catch (e) { log('the day files could not be listed: ' + e.message); return []; }
}
/**
 * ⭐ WHICH PERIODS ARE ALREADY SUMMARISED ON DISK ([TILL-184]). daysOnDisk() reads the BILLS; a year is folded
 * from months long after those bills are gone, so it has to read the summary folder instead — which is exactly
 * what makes the record survive a purge.
 */
function summaryKeys(period) {
  if (!fs.existsSync(dayPaths.summaryDir())) return [];
  try {
    const re = new RegExp('^' + period + '-(.+)\\.json$');
    /* ⚠️ dayPaths.summaryDir(), not a second path.join of the same folder — the two would drift the day the folder moves */
    return fs.readdirSync(dayPaths.summaryDir())
      .map((n) => (re.exec(n) || [])[1]).filter(Boolean).sort();
  } catch (e) { log('the summaries could not be listed: ' + e.message); return []; }
}
/** the shop day of the last bill in a file, from its last bytes only */
function lastDayOfFile(name) {
  const file = dayPaths.bills(name), size = fs.statSync(file).size, tail = Buffer.alloc(Math.min(size, 65536));
  const handle = fs.openSync(file, 'r');
  try { fs.readSync(handle, tail, 0, tail.length, size - tail.length); } finally { fs.closeSync(handle); }
  const last = tail.toString('utf8').trimEnd().split('\n').pop();
  try { return shopDay(JSON.parse(last).at) || name; } catch (e) { log('the last bill of ' + name + ' could not be read: ' + e.message); return dayShifted(name, 1); }
}
/**
 * The files the roll-up must read: a day without its summary, or a file (named by the old UTC day) whose last bill belongs to a
 * next day without one - each with its neighbours. A summed day's file is not opened again, as before CTR-303.
 */
function namesToRoll() {
  const names = daysOnDisk(), onDisk = new Set(names);
  /* a file named today or later holds no day that is closed and not also reachable tomorrow, when its name is past: not opened for itself */
  const before = today(), summed = new Set(summaryKeys('day'));   /* the next day is asked by name only: one summary read a day, as before */
  const open = names.filter((name) => name < before && (!readSummary('day', name) || (!summed.has(dayShifted(name, 1)) && lastDayOfFile(name) > name)));
  return [...new Set(open.flatMap((name) => [-1, 0, 1].map((by) => dayShifted(name, by))))].filter((name) => onDisk.has(name)).sort();
}
/** GET /api/bills: every row of today with its totals, or of the last `days` shop days; newest first */
function billsAnswer(days) {
  const newest = (rows) => rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (days <= 1) return { day: today(), bills: newest(rowsOfDay(dayPaths.bills, today())), totals: todayTotals() };
  const since = dayShifted(today(), -days);   /* calendar days: a clock change makes one 23 or 25 hours long */
  const names = daysOnDisk().filter((name) => name >= dayShifted(since, -1));
  return { days, bills: newest([...rowsByDay(dayPaths.bills, names)].filter(([day]) => day >= since).flatMap(([, rows]) => rows)) };
}
/** the file names (bills or documents) old enough to go: every row in BOTH files of the name belongs to a day that is due */
function filesDue(plan) {
  const old = daysOnDisk().filter((name) => name < plan.cutoff);
  if (!old.length) return [];   /* nothing past the floor: neither the bills nor the queue is read */
  const bills = rowsByDay(dayPaths.bills, old), queued = queuedDays(), due = new Set(plan.due);
  const free = (day) => due.has(day) || (!bills.has(day) && day < plan.cutoff && !queued.has(day));
  return old.filter((name) => readLines(dayPaths.bills(name)).concat(readLines(dayPaths.docs(name))).every((row) => free(shopDay(row.at) || name)));
}

module.exports = { dayFiles, list, print, testPage, slipBytes, sendRaw, widthOf, pair, wrap };
