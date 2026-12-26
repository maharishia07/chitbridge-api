'use strict';
/**
 * counter-gates.test.cjs — ⭐⭐⭐ G1: ONE DOOR TO A SHOP. [SPEC-counter-identity.md §2]
 *
 * The owner, 2026-09-28, after signing in as a second shop and still seeing the first shop's products: *"i can't trust
 * the till application at all … we should be having any number of inlet and many exit, but all should lead to
 * same path."*
 *
 * The count that day: FOUR pieces of page code wrote the counter's key (the background enrol, the shop PC's own
 * connect dialog, the ⚙ key box, the #key= link), three sign-outs removed it, and three of the writers repainted
 * in place — so the bill in hand, the day and the person carried into the next shop. becomeShop() is now the
 * only one, and it always reloads (browser) or restarts (shop PC).
 *
 * ⚠️ THESE READ THE SOURCE, AND SAY SO. The fault was never one write being wrong; each was right on its own.
 * It was there being MANY, and only a count of writers can see that. A new inlet that writes the key itself
 * fails here, by name, before it can open a second path.
 *
 * Run: node tests/counter-gates.test.cjs   · no DB, no network.
 * CARD      09-counter/counters-and-keys-pair-enrol-open-release
 */
const assert = require('assert'), fs = require('fs'), path = require('path');

const API = path.join(__dirname, '..');
const PAGE = fs.readFileSync(path.join(API, 'tools', 'tally-connector', 'till.html'), 'utf8').replace(/\r\n/g, '\n');
const PROG = fs.readFileSync(path.join(API, 'tools', 'tally-connector', 'till.js'), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

/** a top-level function's whole body, from its signature to the first line that is a bare `}` */
function body(src, sig) {
  const at = src.indexOf(sig);
  assert.ok(at >= 0, sig + ' is gone — this guard is measuring nothing');
  const end = src.indexOf('\n}\n', at);
  return { at: at, end: end + 3, text: src.slice(at, end + 3) };
}
/** every match of re in src that is NOT inside [gate.at, gate.end), with its line, for a readable failure */
function outside(src, re, gate, allow) {
  const out = [];
  let m; const g = new RegExp(re.source, 'g');
  while ((m = g.exec(src))) {
    if (m.index >= gate.at && m.index < gate.end) continue;
    const line = src.slice(0, m.index).split('\n').length;
    const text = src.split('\n')[line - 1].trim();
    if (allow && allow.some((a) => text.indexOf(a) >= 0)) continue;
    out.push('line ' + line + ': ' + text.slice(0, 110));
  }
  return out;
}
/* the door is becomeShop and the one helper that talks to the shop-PC program (readability split, batch 1126): one gate, from the helper to the end of becomeShop */
const G1 = (() => { const at = body(PAGE, 'function agentHeldAnswer(').at, end = body(PAGE, 'async function becomeShop(').end; return { at, end, text: PAGE.slice(at, end) }; })();

console.log('\nG1 · ONE DOOR TO A SHOP — the page\n');

it('becomeShop() stores the key, and nothing else in the page does', () => {
  assert.ok(/ls\.set\('cb_till_key'/.test(G1.text), 'becomeShop no longer stores the key — the door is empty');
  const w = outside(PAGE, /ls\.set\(\s*'cb_till_key'|localStorage\.setItem\(\s*'cb_till_key'/, G1);
  assert.deepStrictEqual(w, [], 'another writer of the key — a second door:\n      ' + w.join('\n      '));
});

it('nothing else REMOVES the key either (signing out is a change of shop)', () => {
  const w = outside(PAGE, /(?:ls\.del|localStorage\.removeItem)\(\s*'cb_till_key'/, G1);
  assert.deepStrictEqual(w, [], 'a sign-out that bypasses the door:\n      ' + w.join('\n      '));
});

it('CloudHost.key is assigned only by the door — and read once, at start-up', () => {
  const w = outside(PAGE, /CloudHost\.key\s*=(?!=)/, G1, ["CloudHost.key = ls.get('cb_till_key'"]);
  assert.deepStrictEqual(w, [], 'the key held in memory is changed outside the door:\n      ' + w.join('\n      '));
});

it('the page asks the shop-PC program to enrol or sign out ONLY through the door', () => {
  const w = outside(PAGE, /fetch\(\s*(?:enrol \? )?'\/api\/(?:signin\/finish|signout)'/, G1);
  assert.deepStrictEqual(w, [], 'a second way to change the program\'s shop:\n      ' + w.join('\n      '));
  assert.ok(/'\/api\/signin\/finish' : '\/api\/signout'/.test(G1.text), 'the door no longer reaches the program');
});

it('⭐⭐ the door never repaints — it reloads, or waits for the restart', () => {
  assert.ok(/location\.reload\(\)/.test(G1.text), 'the browser half no longer reloads');
  assert.ok(/counterRestarted\(/.test(G1.text), 'the shop-PC half no longer waits for the new process');
  assert.ok(!/\bS = null\b/.test(G1.text) && !/\brefresh\(\)/.test(G1.text), 'the door repaints in place — the fault, back');
});

it('⚠️ the old shop\'s copy is never deleted by a change of shop (a queued sale is money)', () => {
  assert.ok(!/deleteDatabase/.test(G1.text), 'the door deletes a shop\'s store');
});

it('the person crosses the reload as a PENDING sign-in, adopted only onto their own shop', () => {
  const adopt = body(PAGE, 'function whoAdoptPending(').text;
  assert.ok(/String\(p\.entity\) !== String\(S\.entity_id\)/.test(adopt), 'a pending person is adopted onto any shop');
  assert.ok(/usignAdopt\(p\)/.test(adopt), 'the pending person is not handed to the one person writer');
});

it('every inlet goes through the door: sign-in, #key= link, ⚙ key box, both sign-outs, closing the counter', () => {
  const need = [
    ['usignBecome', /becomeShop\(\{ token: pending\.token/],
    ['takeKeyFromAddress', /becomeShop\(\{ key: k, fixed: wantFixed, marker/],
    ['settingsKeySave', /becomeShop\(\{ key: val, fixed: true \}\)/],
    ['signoutDo', /becomeShop\(\{ key: null, force: !!force/],
    ['signoutCloudDo', /return becomeShop\(\{ key: null \}\)/],
  ];
  need.forEach(([fn, re]) => {
    const b = body(PAGE, (fn === 'signoutCloudDo' || fn === 'settingsKeySave') ? 'function ' + fn + '(' : 'async function ' + fn + '(').text;
    assert.ok(re.test(b), fn + ' no longer goes through becomeShop()');
  });
  assert.ok(/else becomeShop\(\{ key: null \}\)/.test(PAGE), 'closing the counter no longer goes through the door');
});

it('the shop PC has ONE sign-in: its own connect dialog is retired, "sign in again" opens the shared one', () => {
  assert.ok(!/function signinSend\(|function signinDo\(/.test(PAGE), 'the second connect dialog is back');
  assert.ok(/function pairAgain\(\)\{[\s\S]{0,400}return usignOpen\(true\);\n\}/.test(PAGE), 'pairAgain opens something else on some host');
});

console.log('\nM08 · A PHONE IS A PERSON ON A DEVICE — the session is kept, never spent on a key\n');

it('⭐⭐⭐ the person session (cb_till_person) is written only by the door, and read once at start-up', () => {
  const w = outside(PAGE, /ls\.set\(\s*'cb_till_person'|localStorage\.setItem\(\s*'cb_till_person'/, G1);
  assert.deepStrictEqual(w, [], 'another writer of the person session — a second door:\n      ' + w.join('\n      '));
  const r = outside(PAGE, /CloudHost\.person\s*=(?!=)/, G1, ['CloudHost.person = personLoad();']);
  assert.deepStrictEqual(r, [], 'the session held in memory is changed outside the door:\n      ' + r.join('\n      '));
  assert.ok(/ls\.set\('cb_till_person'/.test(G1.text), 'becomeShop no longer keeps the session — the door is empty');
});

it('⭐⭐⭐ a browser never calls /api/till/enrol and never asks for a counter — only the shop-PC program enrols', () => {
  assert.ok(!/['"`]\/api\/till\/enrol['"`]/.test(PAGE), 'the page still reaches /api/till/enrol');
  assert.ok(!/function enrolBrowser\(|function counterFree\(|function usignNewCounter\(/.test(PAGE), 'the browser enrol helpers are back');
  assert.ok(!/'\/api\/counters'/.test(PAGE), 'the page still asks /api/counters for a number');
  assert.ok(/\/api\/till\/enrol/.test(PROG), 'the program no longer enrols — the shop PC path moved');
});

it('⭐⭐ "Take counter … here" is painted for the shop PC only — a phone can never knock the PC off', () => {
  const m = PAGE.match(/onAgent\(\) \? '<button data-testid="till-signin-takeover"/);
  assert.ok(m, 'the takeover button is offered on a browser');
  assert.strictEqual((PAGE.match(/till-signin-takeover/g) || []).length, 1, 'a second takeover button');
});

it('⭐ the device id is device-wide and made once; every cloud call carries it; the store is per shop + device', () => {
  assert.ok(/ls\.get\('cb_device_id'/.test(body(PAGE, 'function deviceId(').text), 'deviceId() does not read cb_device_id');
  assert.ok(/o\.headers\['X-Device-Id'\] = deviceId\(\)/.test(body(PAGE, 'async function fetchBy_(').text), 'fetchBy_ does not send X-Device-Id');
  const ts = body(PAGE, 'function tillStore(').text;
  assert.ok(/CloudHost\.person\.entity_id[\s\S]{0,120}deviceId\(\)/.test(ts), 'the person store is not named per shop + device');
  assert.ok(ts.indexOf('CloudHost.person') < ts.indexOf('return keyStoreName(k)'), 'the key store is tried before the person store');
  assert.ok(/return keyStoreName\(k\)/.test(ts) && /'cb-till-' \+ h\.toString\(36\)/.test(body(PAGE, 'function keyStoreName(').text), 'the OLD key store name changed — every phone holding a key loses its queue');
});

it('⭐ one place signs a cloud call (CloudHost.auth) — no hand-written key header is left', () => {
  const hand = (PAGE.match(/'X-Api-Key': this\.key \}/g) || []).length;
  assert.strictEqual(hand, 0, hand + ' hand-written X-Api-Key header(s) beside CloudHost.auth()');
  assert.ok(/h\['Authorization'\] = 'Bearer ' \+ this\.person\.token/.test(PAGE), 'a person session is not sent as Bearer');
});

it('⭐ a person is never told "Due to maintenance" — words per code, and nothing is deleted on a 4xx', () => {
  const rf = body(PAGE, 'function refreshFailed(').text;
  assert.ok(/if \(personOn\(\) && \(status === 401 \|\| status === 403\)\)/.test(rf) && rf.indexOf('personOn()') < rf.indexOf("'Due to maintenance'"), 'refreshFailed asks the key story before the person one');
  const pr = body(PAGE, 'function personRefused(').text;
  ['DEVICE_REVOKED', 'DEVICE_MISMATCH', 'Sign in to send '].forEach((w) => assert.ok(pr.indexOf(w) >= 0, 'personRefused lost ' + w));
  assert.ok(!/maintenance/i.test(pr), 'personRefused says "maintenance"');
  const dr = PAGE.slice(PAGE.indexOf('async drain('), PAGE.indexOf('async drain(') + 20000);
  assert.ok(/if \(personOn\(\)\) \{ var pr = personRefused\(code/.test(dr), 'drain names a person refusal as "the key"');
});

it('⭐ the page checks its own build and the check touches no store (history is never cleared by a version check)', () => {
  const ps = body(PAGE, 'function pageStale(').text;
  assert.ok(/TILL_BUILD/.test(ps) && /location\.reload\(\)/.test(ps), 'pageStale does not compare and reload');
  assert.ok(!/localStorage\.(removeItem|clear)|indexedDB|deleteDatabase|caches\./.test(ps), 'the version check touches what the shop keeps');
  assert.ok(/sessionStorage\.getItem\('cb_till_reloaded_for'\)/.test(ps), 'a lagging CDN could loop the reload');
  assert.ok(/var TILL_BUILD = '\d{4}-\d{2}-\d{2}[^']*'/.test(PAGE), 'TILL_BUILD is not a dated build mark');
});

console.log('\nS1b · WHAT BELONGS TO A SHOP IS STORED UNDER THE SHOP — on the shop PC too\n');

it('the shop PC names its slot after the shop the program reports (it holds no key to hash)', () => {
  const ts = body(PAGE, 'function tillStore(').text;
  assert.ok(/HOST === AgentHost[\s\S]{0,200}STATE\.shop\.bridge_id/.test(ts), 'tillStore() still gives every shop on a PC the same name');
});

it('the page learns the PC\'s shop BEFORE anything reads a shop-scoped value', () => {
  const ph = body(PAGE, 'async function pickHost(').text;
  assert.ok(/STATE = st; HOST = AgentHost; shopSlotMove\(\); return AgentHost;/.test(ph), 'pickHost returns the agent before the shop is known');
});

it('every name shopLs() is asked for is in SHOP_KEYS — or the one-time move leaves it behind', () => {
  const m = PAGE.match(/var SHOP_KEYS = \[([^\]]*)\]/);
  assert.ok(m, 'SHOP_KEYS is gone');
  const listed = m[1].match(/'[a-z_]+'/g).map((x) => x.slice(1, -1));
  const used = Array.from(new Set((PAGE.match(/shopLs\('[a-z_]+'\)/g) || []).map((x) => x.slice(8, -2))));
  const draft = (PAGE.match(/DRAFT_KEY = '([a-z_]+)'/) || [])[1]; if (draft) used.push(draft);
  const missing = used.filter((k) => listed.indexOf(k) < 0);
  assert.deepStrictEqual(missing, [], 'shop-scoped names not in SHOP_KEYS: ' + missing.join(', '));
});

it('⚠️ the move happens ONCE and only into an EMPTY slot — a later switch never sweeps anything into a shop', () => {
  const mv = body(PAGE, 'function shopSlotMove(').text;
  assert.ok(/localStorage\.getItem\('cb_till_slotmoved'\)\) return/.test(mv), 'the move is not once-only');
  assert.ok(/if \(!filled\)/.test(mv), 'the move writes into a slot that already has values');
});

it('⚠️⚠️ parked bills are read again once the shop is known (they were read before the key and then saved over)', () => {
  const ld = body(PAGE, 'async function loadFirstTime(').text;
  assert.ok(/whoLoad\(\); breakLoad\(\); changedLoad\(\); parkedLoad\(\);/.test(ld), 'load() does not re-read parked bills after pickHost');
});

console.log('\nG2 · ONE DOOR FOR A PERSON — who is on is set only by the sign-in\n');

/** matches of re outside ALL of the named functions */
function outsideAll(src, re, names) {
  const gates = names.map((n) => body(src, n));
  let hits = null;
  gates.forEach((g, i) => {
    const h = outside(src, re, g);
    hits = hits === null ? h : hits.filter((x) => h.indexOf(x) >= 0);
  });
  return hits || [];
}

it('WHO is assigned only by the sign-in (usignAdopt), the sign-out (usignOut) and the start-up read (whoLoad)', () => {
  const w = outsideAll(PAGE, /\bWHO = (?!=)/, ['function usignAdopt(', 'function usignOut(', 'function whoLoad(']);
  const real = w.filter((x) => x.indexOf('var WHO = null') < 0);
  assert.deepStrictEqual(real, [], 'somebody is put on the counter outside the gate:\n      ' + real.join('\n      '));
});

it('the stored person is written only by the gate (adopt, sign out, the drawer\'s float, the break log)', () => {
  const w = outsideAll(PAGE, /ls\.set\(shopLs\('cb_till_who'\)/,
    ['function usignAdopt(', 'function usignOut(', 'function whoFloat(', 'function endBreak(']);
  assert.deepStrictEqual(w, [], 'a second writer of who is on:\n      ' + w.join('\n      '));
});

it('⚠️⚠️ picking a name no longer signs anybody in — the picker opens the gate', () => {
  assert.ok(!/function setWho\(/.test(PAGE), 'setWho() is back: a name set on one tap, no proof');
  assert.ok(!/onclick="setWho\(/.test(PAGE), 'the picker still calls setWho');
  const wp = body(PAGE, 'function whoPick(').text;
  assert.ok(/usignOpen\(\)/.test(wp) && !/WHO\s*=/.test(wp), 'whoPick sets WHO itself instead of opening the gate');
});

it('the hand-over frees the counter through the gate\'s own exit', () => {
  assert.ok(/SHIFT = null; usignOut\(\);/.test(body(PAGE, 'function shiftDone(').text), 'shiftDone clears WHO itself');
});

console.log('\nG2 · THE COUNTER PIN — kept per shop, never the PIN itself\n');

it('the PIN book is written in ONE place, under the shop', () => {
  const w = outside(PAGE, /shopLs\('cb_till_pins'\)/, body(PAGE, 'function pinBookSave('), ['function pinBook(){']);
  assert.deepStrictEqual(w, [], 'the PIN book is touched outside pinBook/pinBookSave:\n      ' + w.join('\n      '));
  assert.ok(/'cb_till_pins'[,\]]/.test(PAGE.match(/var SHOP_KEYS = \[[^\]]*\]/)[0]), 'the PIN book is not a SHOP key');
});

it('⚠️⚠️ what goes into the book comes from the engine (pinEntry / pinAfter) — a salt and a hash, never the PIN', () => {
  /* 2026-10-08: the book is the window's LOCAL credential — save() and check() live in usignLocal(), the contract CBSignin.mount is handed */
  const loc = body(PAGE, 'function usignLocal(').text;
  assert.ok(/SIGN\(\)\.pinEntry\(/.test(loc) && /await pinMake\(pin\)/.test(loc), 'a PIN is saved without the engine\'s record');
  assert.ok(/SIGN\(\)\.pinAfter\(/.test(loc), 'a local PIN is judged here, not by the engine');
  assert.ok(/local: usignLocal\(\)/.test(body(PAGE, 'function usignMount(').text), 'the book is not handed to the window as its local credential');
  assert.ok(/PBKDF2/.test(body(PAGE, 'async function pinDerive(').text), 'the PIN is no longer derived with PBKDF2');
});

it('⭐ the counter\'s own PIN is tried FIRST, and it works with the line down', () => {
  /* 2026-10-08: the ORDER is the window's (CBSignin.machine go(): the host's local credential before any post) — read off the kit's
     byte copy of the window, which scripts/vendor-till.cjs holds equal to web public/app/signin-ui.js */
  const WIN = fs.readFileSync(path.join(API, 'tools', 'tally-connector', 'signin-ui.js'), 'utf8').replace(/\r\n/g, '\n');
  /* iter1: go() is nested and indented now, so its end is found by brace depth, not by a closing brace at column 0 */
  const go = (() => { const at = WIN.indexOf('function go('); let depth = 0; for (let k = WIN.indexOf('{', at); k < WIN.length; k++) { if (WIN[k] === '{') depth++; else if (WIN[k] === '}' && --depth === 0) return WIN.slice(at, k + 1); } return ''; })();
  const pinAt = go.search(/\w+\.find\(/), netAt = go.indexOf('return askFor(w.value)');
  assert.ok(pinAt > 0 && netAt > pinAt, 'the network is asked before this counter\'s own PIN');
  const mnt = body(PAGE, 'function usignMount(').text;
  assert.ok(mnt.indexOf('if (!lineUp())') > 0 && mnt.indexOf('if (!lineUp())') < mnt.indexOf('SIGN().transport(c)'), 'offline with no PIN is not refused in words');
});

console.log('\nS3/S4 · 🔒 LOCK · 🔓 UNLOCK — the lock is the one sign-in over a covered screen\n');

it('a lock is written only by lockNow and lifted only by lockLift, under the shop', () => {
  const w = outsideAll(PAGE, /ls\.set\(lockKey\(\)/, ['function lockNow(', 'function lockLift(']);
  assert.deepStrictEqual(w, [], 'another writer of the lock:\n      ' + w.join('\n      '));
  assert.ok(/'cb_till_lock'[,\]]/.test(PAGE.match(/var SHOP_KEYS = \[[^\]]*\]/)[0]), 'the lock is not a SHOP key — it would not survive a reload per shop');
});

it('⭐ only a PROVED person lifts it: lockLift is called by personIn, and personIn by the sign-in alone', () => {
  /* ⚠️ MOVED, NOT DELETED (2026-09-29, critic H1): one more caller — lockStranded(), the way out when NO sign-in is
     possible (line down, no usable PIN). The next check pins that it can only run in that state. */
  const w = outsideAll(PAGE, /\blockLift\(\)/, ['function personIn(', 'function lockLift(', 'async function lockStranded(']);
  assert.deepStrictEqual(w, [], 'the lock comes off without a sign-in:\n      ' + w.join('\n      '));
  /* 2026-10-08: one caller — usignIn(), the mounted window's onIn (a code, a server PIN or the counter's own PIN all arrive there) */
  const w2 = outsideAll(PAGE, /\bpersonIn\(\w/, ['async function usignIn(', 'function personIn(']);
  assert.deepStrictEqual(w2, [], 'something other than the sign-in lets a person in:\n      ' + w2.join('\n      '));
});

it('⚠️⚠️ nothing behind the cover is reachable by keyboard ([TILL-30]: Escape once cleared a bill)', () => {
  assert.ok(/window\.addEventListener\('keydown', function\(e\)\{\n  if \(!LOCK\) return;[\s\S]{0,300}e\.stopImmediatePropagation\(\);\n\}, true\);/.test(PAGE),
    'the capture-phase key guard is gone');
});

it('⚠️⚠️ H1: never lock into a state nobody can leave; the unproven way out exists ONLY in that state', () => {
  assert.ok(/if \(!lockSafe\(\)\) \{/.test(body(PAGE, 'function lockNow(').text), 'lockNow locks with the line down and no PIN');
  assert.ok(/if \(!lockSafe\(\)\) \{ AUTOLOCK_T = setTimeout\(autoLockFire, 60000\); return; \}/.test(body(PAGE, 'function autoLockFire(').text),
    'auto-lock fires with the line down and no PIN');
  const st = body(PAGE, 'async function lockStranded(').text;
  assert.ok(/if \(lockSafe\(\)\) return lockOpen\(\);/.test(st) && /if \(!ok \|\| lockSafe\(\)\) return;/.test(st),
    'the unproven unlock is reachable while a sign-in is possible');
  assert.ok(/return lineUp\(\) \|\| pinsUsable\(\);/.test(PAGE), 'lockSafe no longer means "a sign-in is possible"');
});

it('⭐ signing out LOCKS the counter (Athi: "simply if we lock the screen and ask for sign-in")', () => {
  assert.ok(/lockNow\(\);\n\}/.test(body(PAGE, 'function usignOut(').text), 'signing out leaves the counter open with nobody on it');
});

it('the engine\'s unlock door opens the one sign-in', () => {
  assert.ok(/if \(d\.act === 'unlock'\)  return lockOpen\(\);/.test(PAGE), 'whoAct does not route the unlock door');
  assert.ok(/usignOpen\(\);/.test(body(PAGE, 'function lockOpen(').text), 'unlock is its own dialog instead of the sign-in');
});

it('☕ a break IS a lock: taking one locks, and only a sign-in (personIn) ends it', () => {
  assert.ok(/lockNow\('break'\);\n\}/.test(body(PAGE, 'function takeBreak(').text), 'a break no longer locks');
  const w = outsideAll(PAGE, /\bendBreak\(\)/, ['function personIn(', 'function endBreak(']);
  assert.deepStrictEqual(w, [], 'a break ends without a sign-in:\n      ' + w.join('\n      '));
  assert.ok(!/onclick="endBreak\(\)"/.test(PAGE), 'a button ends the break on a tap again');
});

it('⏱ auto-lock: 5 minutes by default, per shop, and it locks through lockNow — no second lock path', () => {
  assert.ok(/raw === '' \|\| raw == null \? 5/.test(body(PAGE, 'function autoLockMins(').text), 'the default is no longer 5 minutes');
  assert.ok(/'cb_till_autolock'[,\]]/.test(PAGE.match(/var SHOP_KEYS = \[[^\]]*\]/)[0]), 'the auto-lock minutes are not a SHOP key');
  const fire = body(PAGE, 'function autoLockFire(').text;
  assert.ok(/lockNow\(\);\n\}/.test(fire), 'auto-lock does not lock through lockNow()');
  assert.ok(/dialog\[open\]/.test(fire), 'auto-lock no longer waits for an open dialog');
  assert.ok(/autoLockPoke\(\);/.test(body(PAGE, 'function idlePoke(').text), 'activity no longer restarts the lock clock');
});

console.log('\nM10 · RETURNS AND EXPENSES ON THE SHOP PC — the program numbers, the page builds, one queue\n');

it('the program numbers a credit note and an expense in their OWN series, never the sales run', () => {
  /* MOVED 2026-09-29: the tag list gained R (money received, BOOKS v2) after EXP — CN and EXP are still their own runs */
  assert.ok(/kind === 'CN' \|\| kind === 'EXP'( \|\| kind === 'R')?\) \? kind : ''/.test(PROG), 'CN/EXP are not their own series in nextNumberOf');
  const num = PROG.slice(PROG.indexOf("url.pathname === '/api/number'"), PROG.indexOf("url.pathname === '/api/record'"));
  assert.ok(/nextNumberOf\(b\.kind\)/.test(num) && !/nextNumber\(\)/.test(num), '/api/number takes from the sales series');
});

it('⚠️ /api/record files ONLY a number this program issued for that kind — a record cannot invent its own', () => {
  const rec = PROG.slice(PROG.indexOf("url.pathname === '/api/record'"), PROG.indexOf("url.pathname === '/api/doc'"));
  assert.ok(/ISSUED\[doc\.no\] !== want/.test(rec), 'the issued-number check is gone');
  assert.ok(/chitBody\.client_ref !== doc\.no/.test(rec), 'a record and its chit can carry different numbers');
});

it('ONE chit builder: the program never builds a credit-note or expense chit of its own', () => {
  assert.ok(!/function chitOfCN|function chitOfExpense/.test(PROG), 'the program grew a second builder');
  assert.ok(/creditNote: function\(cn\)\{ return this\.record\('CN'[\s\S]{0,80}chitOfCN\)/.test(PAGE), 'AgentHost does not build with chitOfCN');
  assert.ok(/expense: function\(e\)\{ return this\.record\('EXP'[\s\S]{0,80}chitOfExpense\)/.test(PAGE), 'AgentHost does not build with chitOfExpense');
});

console.log('\nG1 · the program\n');

it('connector.json\'s key is written in ONE place (enrol) and removed in ONE place (sign out)', () => {
  assert.strictEqual((PROG.match(/cfgNow\.key = /g) || []).length, 1, 'the program writes its key in more than one place');
  assert.strictEqual((PROG.match(/delete cfgNow\.key/g) || []).length, 1, 'the program drops its key in more than one place');
  const fin = PROG.indexOf("url.pathname === '/api/signin/finish'"), out = PROG.indexOf("url.pathname === '/api/signout'");
  const w = PROG.indexOf('cfgNow.key = '), d = PROG.indexOf('delete cfgNow.key');
  assert.ok(fin > 0 && w > fin && w < fin + 6000, 'the key is written outside /api/signin/finish');
  assert.ok(out > 0 && d > out && d < out + 4000, 'the key is removed outside /api/signout');
});

it('both restart the program, so the shop\'s folder is chosen again from the new key ([TILL-120])', () => {
  const fin = PROG.slice(PROG.indexOf("url.pathname === '/api/signin/finish'"));
  const out = PROG.slice(PROG.indexOf("url.pathname === '/api/signout'"));
  assert.ok(/process\.exit\(0\)/.test(fin.slice(0, 6000)), 'enrolling no longer restarts');
  assert.ok(/process\.exit\(0\)/.test(out.slice(0, 4000)), 'signing out no longer restarts');
});

/**
 * ⭐⭐ BOOKS v2 (2026-09-29) — MONEY RECEIVED IS NOT A SALE, AND CREDIT NEEDS SOMEBODY. The day's totals (CBRollup)
 * count every row of the bills store / bills file as a sale, so a payment filed there would inflate the day's sales
 * by exactly the money collected on old bills. And a credit bill addressed to nobody is money nobody can be asked for.
 * [SPEC-books-v2 §4 · e2e/till-books-offline.cjs proves the behaviour; these pin the source]
 */
console.log('\nB2 · money received, and credit\n');

it('the browser files a payment received in its own list — never the bills store', () => {
  const at = PAGE.indexOf('\n  async payment(p){');
  assert.ok(at > 0, 'CloudHost.payment is gone — this guard is measuring nothing');
  const p = { text: PAGE.slice(at, PAGE.indexOf('\n  },\n', at)) };   /* a method ends at its own "  }," */
  assert.ok(/nextNumber\('R'[,)]/.test(p.text), 'payments are not numbered in their own R series');
  assert.ok(/DB\.put\('queue'/.test(p.text), 'a payment is not queued');
  assert.ok(!/DB\.put\('bills'/.test(p.text), 'a payment was written into the bills store — the day would count it as a sale');
});
it('the shop PC files a payment received with the day\'s documents — never the bills file', () => {
  assert.ok(/doc\.kind === 'payment' \? 'R'/.test(PROG), '/api/record no longer knows a payment');
  /* WHERE the row lands is asked of the running program: tests/till-agent-old-update.test.cjs records a payment and reads both files (CTR-303) */
  assert.ok(/payment: function\(p\)\{ return this\.record\('R'[\s\S]{0,80}chitOfPayment\)/.test(PAGE), 'AgentHost does not build with chitOfPayment');
});
it('a receipt number cannot take the shape of a sale number (tag first, for a kind the engine does not know)', () => {
  assert.ok(/R: 'payment'/.test(PAGE), 'DOC_TAGS lost the R series');
  assert.ok(/hasOwnProperty\.call\(engine\.KINDS, docKindOf\(kind\)\)\)\) return tag \+ '\/' \+ body;/.test(PAGE), 'an unknown kind would be composed like a sale');
});
it('On credit is offered only for ONE known customer, and a credit bill without one is refused', () => {
  assert.ok(/if \(credCust\) ways\.push\(\{ id:'credit', label:'On credit' \}\);\n  else if \(PICKED === 'On credit'\) PICKED = ways\[0\]\.label;/.test(PAGE), 'the credit tender is offered without a known customer, or stays picked after one is cleared');
  assert.ok(/if \(!cust\) \{ say\('On credit needs a customer/.test(PAGE), 'finish() lets a credit bill through with nobody on it');
  assert.ok(/return hits\.length === 1 \? hits\[0\] : null;/.test(body(PAGE, 'function custKnown(').text), 'custKnown() no longer insists on exactly one match');
});
/**
 * ⚠️⚠️ 2026-09-30 (review M5): both controls were offered to a shop whose ledger is OFF — the server posts nothing, so
 * the debt existed only as words on a chit. The snapshot says whether it is on; ONE function reads that, and every
 * control asks it. A second reader of the flag, or a control that asks custKnown() directly, fails here by name.
 */
it('On credit and Received need the shop\'s ledger ON — one reader of the flag, asked by every control', () => {
  const on = body(PAGE, 'function booksOn(');
  assert.ok(/snap\.books === true \|\| \(snap\.shop && snap\.shop\.books === true\) \|\| \(snap\.settings && snap\.settings\.books === true\)/.test(on.text), 'booksOn() no longer reads the snapshot\'s flag (top level, shop, settings)');
  assert.ok(/function creditCust\(\)\{ return booksOn\(\) \? custKnown\(\) : null; \}/.test(PAGE), 'creditCust() no longer asks booksOn()');
  const others = outside(PAGE, /\.books === true/, on);
  assert.deepStrictEqual(others, [], 'a second reader of the ledger flag:\n      ' + others.join('\n      '));
  assert.ok(/var credCust = creditCust\(\);/.test(PAGE), 'the On credit tender is offered without asking whether the ledger is on');
  assert.ok(/var c = creditCust\(\);\n  b\.hidden = !c;/.test(body(PAGE, 'function paintRcvPayBtn(').text), 'Received is shown without asking whether the ledger is on');
  assert.ok(/if \(!booksOn\(\)\) \{ say\(/.test(body(PAGE, 'function rcvPayOpen(').text), 'rcvPayOpen() opens with the ledger off');
  assert.ok(/var c = creditCust\(\); if \(!c\) return;/.test(body(PAGE, 'async function rcvPaySave(').text), 'rcvPaySave() records with the ledger off');
  assert.ok(/if \(credit\) \{\n[^\n]*\n    if \(!booksOn\(\)\) \{ say\(/.test(PAGE), 'finish() lets a credit bill through with the ledger off');
});
it('the offline limit counts credit bills not yet confirmed sent, whatever the snapshot\'s age (review F4)', () => {
  const c = body(PAGE, 'async function creditSinceRefresh(');
  assert.ok(/<= snapAt && !unsent\(b\)\) return;/.test(c.text), 'a bill older than the snapshot is dropped even when it never reached the shop');
  const u = body(PAGE, 'async function creditUnsentTest(');
  assert.ok(/queue_kinds\.oldest/.test(u.text) && /!b\._sent/.test(u.text), 'unsent is no longer read from the program\'s queue / the _sent stamp');
});
it('over the limit, only the OWNER\'s counter PIN allows it', () => {
  /* CTR-191: ownerApprove asks the credit-limit question and hands the PIN check to ownerPinAsk (also used by the money stop) */
  assert.ok(/return ownerPinAsk\(/.test(body(PAGE, 'async function ownerApprove(').text), 'the credit limit no longer goes through the one owner-PIN check');
  const o = body(PAGE, 'async function ownerPinAsk(');
  assert.ok(/e\.kind === 'entity'/.test(o.text), 'the override is no longer limited to the owner');
  assert.ok(/SIGN\(\)\.pinAfter\(/.test(o.text), 'a wrong PIN no longer counts against the PIN');
});

console.log('\n' + pass + ' checks passed\n');

console.log('\nM09 · EVERY ROW SAYS WHERE AND BY WHOM IT WAS MADE — and a session older than a day is renewed through the door\n');

it('⭐⭐⭐ business_json.till has ONE writer (tillStamp) — no builder writes the shape by hand', () => {
  const w = outside(PAGE, /till: \{ id: [a-z.]+, name: ls\.get\('cb_till_name'/, body(PAGE, 'function tillStamp('));
  assert.deepStrictEqual(w, [], 'a row builder writes till by hand (it would leave without device_id/by):\n      ' + w.join('\n      '));
  const n = (PAGE.match(/till: tillStamp\(/g) || []).length;
  assert.ok(n >= 7, 'only ' + n + ' builders stamp through tillStamp — a bill, credit note, expense, subscription, note, payment and shift make 7');
});

it('⭐⭐ a stamp names the device and the person: device_id off cb_device_id, by = the identity the server knows, by_name beside it', () => {
  const ts = body(PAGE, 'function tillStamp(').text;
  assert.ok(/t\.device_id = deviceId\(\)/.test(ts), 'the stamp does not carry the device id');
  assert.ok(/p\.identity_id/.test(ts) && /t\.by_name/.test(ts), 'the stamp does not name the person the way lib/holder.js checks (identity_id) with by_name beside it');
  assert.ok(/if \(!onAgent\(\)\) t\.device_id/.test(ts), 'the shop PC program is given a device id it does not have');
  const po = body(PAGE, 'function personOf(').text;
  assert.ok(/identity_id: claims\.identity_id/.test(po) && /iat: claims\.iat/.test(po), 'the kept session no longer records identity_id and iat');
});

it('⭐ renew is asked once per good snapshot, only after a day, and the new token goes through becomeShop (the one writer)', () => {
  const pr = body(PAGE, 'async function personRenew(').text;
  assert.ok(/RENEW_AFTER_MS/.test(pr) && /'\/api\/signin\/renew'/.test(pr), 'personRenew does not call /api/signin/renew after RENEW_AFTER_MS');
  assert.ok(/becomeShop\(\{ token: a\.token/.test(pr), 'personRenew keeps the token itself instead of handing it to the door');
  assert.ok(!/ls\.set\('cb_till_person'/.test(pr) && !/CloudHost\.person\s*=/.test(pr), 'personRenew writes the session beside the door');
  const w = outside(PAGE, /'\/api\/signin\/renew'/, body(PAGE, 'async function personRenew('));
  assert.deepStrictEqual(w, [], 'renew is called from somewhere else too:\n      ' + w.join('\n      '));
  assert.ok(/await DB\.set\('snapshot', snap\);\n\s*\/\*[^\n]*\n\s*if \(this\.person\) \{ try \{ await personRenew\(\); \}/.test(PAGE), 'renew does not follow a successful snapshot');
});

console.log('\nM10 · THE OLD KEY STORES COME ALONG — copy, prove, mark; nothing deleted; the key goes only through the door, only once its store is accounted for\n');

it('⭐⭐⭐ a store is moved by ONE engine (storeMoveIn): it proves the copy before it marks, and it never deletes a database', () => {
  const mv = body(PAGE, 'async function storeMoveIn(').text;
  assert.ok(/missing\.push\('bill '/.test(mv) && /missing\.push\('queued '/.test(mv), 'the copy is not proven row by row before the mark');
  assert.ok(mv.indexOf('missing.push') < mv.indexOf('ls.set(movedKey('), 'the moved note is written before the proof');
  assert.ok(/if \(missing\.length\) return \{ ok: false/.test(mv), 'a missing row does not stop the mark');
  assert.ok(/if \(q\._sent \|\| haveQ\[String\(q\.no\)\] \|\| \(kept && kept\._sent\)\)/.test(mv), 'a row already sent from here can be queued again — a bill sent twice');
  for (const fn of ['async function storeMoveIn(', 'async function moveOldStores(', 'async function rescueOrphans(', 'async function keyRetire(']) {
    assert.ok(!/deleteDatabase/.test(body(PAGE, fn).text), fn + ' deletes a store — the old copy must stay in this release');
  }
  /* allowed: peekStore undoing a database it created by peeking; closing the counter and a cold start, which clear THIS store (tillStore()) once the shop accepted */
  const w = outside(PAGE, /indexedDB\.deleteDatabase\(/, body(PAGE, 'async function wipeDevice('), ['indexedDB.deleteDatabase(name); } catch (e) { cbQuiet(\'rq.onsuccess:1\', e); } return res(null); }', 'var rq = indexedDB.deleteDatabase(name);']);
  assert.deepStrictEqual(w, [], 'a store is deleted somewhere other than "Clear everything" (peekStore only undoes a database it created by peeking):\n      ' + w.join('\n      '));
});

it('⭐⭐ the automatic move touches only THIS shop\'s stores, skips a moved one, and is asked once per open after the shop is read', () => {
  const mo = body(PAGE, 'async function moveOldStores(').text;
  assert.ok(/if \(s\.moved\) continue;/.test(mo), 'a store already moved is moved again');
  assert.ok(/if \(String\(s\.owner \|\| ''\) !== mine\) \{ if \(s\.bills \|\| s\.queue\) out\.strangers\+\+; continue; \}/.test(mo), 'a store of another shop is not left alone');
  assert.ok(/if \(!personOn\(\) \|\| onAgent\(\)\) return out;/.test(mo), 'the move runs on a key holder or the shop PC');
  assert.ok(/if \(this\.person && !this\._moved\) \{\n\s*this\._moved = true;\n\s*try \{ await moveOldStores\(\); \}/.test(PAGE), 'the move is not asked once per open from a successful snapshot');
  assert.ok(/this\.drain\(\)\.then\(function\(\)\{ return keyRetire\(\); \}\)/.test(PAGE), 'the key is not retired after the drain that follows the move');
});

it('⭐⭐⭐ the key is removed only by the door (retireKey), and only keyRetire() asks — after every row of the key\'s store is sent or here', () => {
  assert.ok(/if \(to\.retireKey\) \{[\s\S]{0,700}localStorage\.removeItem\('cb_till_key'\)/.test(G1.text), 'the door has no retireKey branch');
  assert.ok(/if \(!\(CloudHost\.person && CloudHost\.person\.token\)\) return \{ ok: false/.test(G1.text), 'the door lets a key go with no person session kept');
  const w = outside(PAGE, /becomeShop\(\{ retireKey: true \}\)/, body(PAGE, 'async function keyRetire('));
  assert.deepStrictEqual(w, [], 'something other than keyRetire() asks the door to let the key go:\n      ' + w.join('\n      '));
  const kr = body(PAGE, 'async function keyRetire(').text;
  assert.ok(/keyStoreName\(String\(CloudHost\.key\)\)/.test(kr) && /missing\+\+/.test(kr) && kr.indexOf('missing') < kr.indexOf('becomeShop({ retireKey: true })'), 'keyRetire does not check the key\'s own store before asking');
  assert.ok(/note && note\.to === tillStore\(\)/.test(kr), 'a moved note for ANOTHER store counts as this one\'s');
});

it('⭐ a browser holding a key keeps the person session on sign-in (the move follows the reload); the shop PC program does not', () => {
  const kb = body(PAGE, 'function keyedBrowser(').text;
  assert.ok(/!onAgent\(\)/.test(kb) && /!personOn\(\)/.test(kb), 'keyedBrowser() is not "a browser, a key, no person"');
  /* 2026-10-08: the window's onIn (usignIn) holds the token as `answer.token`; the shelf moved to v4 when /app/signin-ui.js joined the boot path */
  assert.ok(/if \(\(personOn\(\) \|\| keyedBrowser\(\)\) && answer\.token\)/.test(body(PAGE, 'async function usignIn(').text), 'a keyed browser\'s sign-in drops the session again');
  assert.ok(/const SHELF = 'cb-till-v11'/.test(fs.readFileSync(path.join(API, 'scripts', 'vendor-till.cjs'), 'utf8')), 'the service-worker shelf was not bumped for the new boot path');   /* v5: HX1 /config.js · v6: FX-F10W2 /app/their-bill.js · v7: F5 W1a rate menu · v8: 1128 /app/till-dayrep.js */
});

it('⭐ the move is also asked from load(), once the shop is known from the store itself — a reload mid-move finishes it without a line', () => {
  assert.ok(/if \(!onAgent\(\) && HOST\.person && OWNER && !HOST\._moved\) \{\n\s*HOST\._moved = true;\n\s*try \{ await moveOldStores\(\); \}/.test(body(PAGE, 'async function load(').text), 'load() does not finish a move from what the store already holds');
});

console.log('\nH20/T1 · THE OWNER SIGNED IN ON HOME OPENS THE COUNTER SIGNED IN — through the one door, no second pairing path\n');

it('⭐⭐ pickHost spends the apps\' session (cb_sess) through becomeShop({ token }) — once per sign-in, never when a FIXED counter, or the same shop\'s session or key, is held', () => {
  const ph = body(PAGE, 'async function spendAppSession(').text, ho = body(PAGE, 'function appSessionHandoff(').text + body(PAGE, 'function appSessionRead(').text;
  assert.ok(/if \(!CloudHost\.key \|\| !tillFixed\(\)\) \{[^\n]*\n\s*var ho = appSessionHandoff\(CloudHost\.person, keyShopHeld\(\)\);[\s\S]{0,400}becomeShop\(ho\)/.test(ph), 'pickHost does not hand the app session to the door');
  assert.ok(!/enrol|till\/key|ls\.set\('cb_till_person'/.test(ho), 'the hand-over mints a key or writes the session beside the door');
  assert.ok(/cb_sess/.test(ho) && /exp\) \* 1000 < Date\.now\(\)/.test(ho) && /String\(have\.entity_id\) === String\(ent\)\) return null/.test(ho) && /cb_till_handoff/.test(ho), 'expired / same-shop / already-spent guards are missing');
  assert.ok(/token: sess\.token,\s*idn:[\s\S]{0,400}who:/.test(ho), 'the hand-over does not name the person (the cashier must be adopted)');
});
