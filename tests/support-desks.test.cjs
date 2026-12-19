/**
 * ── ⭐⭐⭐ EVERY COMBINATION OF "WHERE DOES THIS TICKET GO" ───────────────────────────────────────────────────────
 *
 * The owner, 2026-09-14: *"what you are saying seems to work? can you check possible combination please"* — and the
 * three questions that produced the combinations:
 *
 *   *"how do we differentiate between raising an incident to the platform to raising an incident to the entity?"*
 *   *"a is an entity and b is an entity, a is calling b and accessing its catalogue and wants to raise an
 *     incident with b, how this will route to b?"*
 *   *"if a network child creates an incident where will it reach?"*
 *
 * ⚠️⚠️ THIS IS A STATIC CHECK, NOT A LIVE ONE, and that limit is the point. Three desks × routed/unrouted ×
 * network/no-network is twelve paths through ONE function, and eleven of them are the ones nobody will ever
 * click. A test that needs twelve entities in a live database is a test that gets skipped; this one reads the
 * source and fails the build when a branch stops existing. [[feedback-testing-ladder]] T0.
 *
 * ⭐ AND IT ASSERTS THE TWO RULES THAT ARE EASY TO BREAK BY ACCIDENT — a folder id used outside the entity that
 * owns it, and a tenant-local value inherited down a network. Both are silent when wrong.
 */
const fs = require('fs');
const path = require('path');
const { routeAt } = require('./support/src-find.cjs'); /* iter1: route anchors survive the formatter */

const R = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const raise = R('lib/raiseticket.js');
const route = R('lib/workroute.js');
const copy  = R('lib/supportcopy.js');
const test  = R('routes/testing.js');

let pass = 0, fail = 0;
const ok = (name, cond, why) => {
  if (cond) { pass++; console.log('   ok   ' + name); }
  else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); }
};

console.log('\n══ WHERE A TICKET GOES — every combination ══\n');

/* ── THE THREE DESKS ───────────────────────────────────────────────────────────────────────────────────────── */
ok('platform is the default desk',
  /String\(ticket\.audience \|\| 'platform'\)/.test(raise),
  'a caller that says nothing must still reach us — anything else loses every ticket that shipped before today');

ok("'here' resolves to the raiser itself",
  /audience === 'here' \? from\.entity_id/.test(raise));

ok("'them' resolves by BRIDGE ID, never by an entity id from the client",
  /audience === 'them'/.test(raise) && /bridge_id = \$1/.test(raise)
    && !/ticket\.to_entity_id/.test(raise),
  'an entity id is an internal key; accepting one from a caller turns it into an address');

/* ⚠️ THE RULE, NOT THE SPELLING. This was pinned to `raised: false` and broke the moment the resolver was
   lifted out of raise() and started answering `ok: false` — same refusal, different field. An assertion that
   fails on a rename teaches people to delete it. [[feedback-improvise-update-cases]] */
ok("'them' with no counterparty is REFUSED, not silently sent to us",
  /if \(!bridgeId\) return \{ (ok|raised): false, why: 'no counterparty/.test(raise),
  'falling back to the platform would answer a shop complaint with our own support queue');

ok("'them' pointing at an unknown or closed business is a sentence",
  /no active business known as/.test(raise));

/* ⚠️ EVERY STOREFRONT LINK THE APP BUILDS IS ?s=<user_id>, and a bridge-id-only lookup refused all of them
   AFTER the buyer's one-use code had been spent. Both public names, never an entity id. */
ok("a counterparty may be named by HANDLE as well as bridge id",
  /WHERE \(bridge_id = \$1 OR lower\(user_id\) = lower\(\$1\)\)/.test(raise),
  'prodShopHandle builds /shop.html?s=<user_id>, and resolveEntity accepts either');

/* ── WHOSE ROUTING ANSWERS ─────────────────────────────────────────────────────────────────────────────────── */
ok('the DESK decides the routing, not the raiser',
  /routeFor\(desk, ticket\.kind/.test(raise) && !/routeFor\(root,/.test(raise),
  'resolving against root is what made every shop’s own routing screen decide nothing');

ok('the destination is the routed team, else the desk itself',
  /const to = route\.route_to_entity_id \|\| desk;/.test(raise));

ok('same entity both ends = ONE copy, Task only',
  /const isSelf = String\(to\) === String\(from\.entity_id\)/.test(raise)
    && /copies = isSelf\s*\?\s*\[received\]/.test(raise),
  'a "sent" copy to yourself puts your own support requests in your own Order list');

/* ── THE FOLDER, WHICH BELONGS TO EXACTLY ONE ENTITY ───────────────────────────────────────────────────────── */
ok('a routed folder is used ONLY in the entity that declared it',
  /const sameDesk = String\(to\) === String\(desk\)/.test(raise)
    && /let folderId = \(sameDesk && route\.folder_id\) \|\| null;/.test(raise),
  'stamping a chit with a folder id its owner does not own does not error — the chit just disappears');

ok('sent onward, it lands in the receiver’s own default folder',
  /lower\(name\) = lower\(\$2\)/.test(raise) && /INSERT INTO folder \(entity_id, name\)/.test(raise));

ok('the receipt reports the folder it LANDED in, not the one we aimed at',
  /filedRows = updateResult\.rowCount/.test(raise) && /folder: filedRows \? folderName : null/.test(raise));

/* ── A NETWORK CHILD ───────────────────────────────────────────────────────────────────────────────────────── */
ok('a branch with no rule of its own asks the network above',
  /inheritedTeam\(entity_id, kind\)/.test(route));

ok('ancestors are tried NEAREST first',
  /ORDER BY nlevel\(c\.path\) DESC/.test(route),
  'head office must not win over the regional office that sits between');

ok('ONLY the destination is inherited — never the folder or the person',
  /route_to_entity_id: up\.route_to_entity_id/.test(route)
    && /folder_id: null,\s*assignee_actor_id: null,\s*notify_email: null,\s*route_to_entity_id: up\./.test(route),
  'a parent’s folder id does not exist in the child, and a parent’s staff are not the child’s');

ok('the walk is bounded',
  /MAX_HOPS/.test(route) && /LIMIT \$2/.test(route));

ok('inheritance fails open, like every other rung here',
  /* T2-HONEST: it still fails open — and now it logs the failure first (log.fellBack) */
  /catch \((_|e)\) \{\s*(log\.fellBack\('[^']*', e\);\s*)?\/\* no tree, no column, no answer/.test(route));

ok('and it SAYS it was inherited, and from whom',
  /why: 'inherited from '/.test(route),
  'a rule nobody set on this entity must not read as a rule this entity set');

/* ── THE WIRING, END TO END ────────────────────────────────────────────────────────────────────────────────── */
ok('audience and counterparty reach raiseticket through supportcopy',
  /audience: origin\.audience,\s*to_bridge_id: origin\.to_bridge_id/.test(copy));

ok('both doors — incidents and requirements — pass them on',
  (test.match(/audience: body\.audience,\s*to_bridge_id: body\.to_bridge_id/g) || []).length === 2,
  'one door wired and the other not is the silence this codebase keeps producing');

ok('the answer names the desk it used',
  /desk: audience/.test(raise) && /desk: out\.desk \|\| 'platform'/.test(copy),
  '"routed by kind" alone cannot tell a reader whether their fault reached us or stayed on their own board');

/* ── AND THE THREE DESKS ARE OFFERED, NOT JUST ACCEPTED ────────────────────────────────────────────────────── */
const web = (() => {
  for (const p of ['../chitbridge-web/public/app.html', '../../chitbridge-web/public/app.html']) {
    try { return fs.readFileSync(path.join(__dirname, '..', p), 'utf8'); } catch (_) {}
  }
  return null;
})();
if (web) {
  ok('the hub offers all three desks',
    /to: 'platform'/.test(web) && /to: 'here'/.test(web) && /to: 'them'/.test(web));
  /* ⚠️ SCOPED TO THE SUPPORT BLOCK. Scanning the whole file failed on compose's recipient picker and the
     entity search box — both of which are SUPPOSED to take a typed bridge id. A guard that fires on the right
     rule in the wrong place teaches the next person to widen the BASELINE instead of reading it. */
  const sup = (web.split('const SUPPORT_BOXES')[1] || '').split('function promptAsk')[0];
  ok('the counterparty is read from context, never typed',
    /function supportThem\(\)/.test(sup) && !/bridge/i.test(sup.match(/<input[^>]*>/g) || []),
    'a bridge id somebody types is a way to post a chit into a stranger’s Task');
  ok("the 'them' group is hidden when there is no counterparty",
    /filter\(function\s*\((\w+)\)\s*\{\s*return \1 !== 'them' \|\| supportThem\(\);\s*\}\)/.test(web),
    'a box that cannot work is worse than an absent one — the reader spends the typing before finding out');
  ok('a box is looked up by kind AND desk',
    /\w+\.kind \+ '@' \+ \w+\.to === id/.test(web),
    'there are two incident boxes; picking the first sends half of them to the wrong company');
} else {
  console.log('   ·    web checks skipped (chitbridge-web not beside this repo)');
}


/* ── THE NOTE, WHICH IS ONLY WORTH HAVING IF IT CANNOT DISAGREE WITH THE SEND ──────────────────────────────── */
ok('the note and the send share ONE resolver',
  /async function resolveDesk\(/.test(raise)
    && (raise.match(/await resolveDesk\(from, ticket, root\)/g) || []).length === 2,
  'a preview answering from its own copy of the rules is a second opinion, and the day they disagree the '
  + 'screen is confidently wrong — which is worse than no note at all');

ok('the preview writes nothing',
  /async function preview\(/.test(raise)
    && !/INSERT INTO folder[\s\S]{0,400}?^\}/m.test(raise.split('async function preview(')[1].split('\n}')[0] || ''),
  'a preview that creates 00-support leaves a folder on an entity that never received a ticket');

ok('the preview endpoint always answers 200',
  /router\.get\('\/routing\/preview'/.test(R('routes/entities.js'))
    && /catch \((?:e|err)\) \{\s*\r?\n\s*res\.json\(\{ ok: false/.test(R('routes/entities.js')),
  '"this will not work, and here is why" is the answer — a 500 puts a red box on an empty form and says nothing');

if (web) {
  ok('the form asks the SERVER where it will go, not itself',
    /api\('workRoutePreview'/.test(web) && /supportNoteLoad\(b\)/.test(web),
    'the client does not know whether that entity routes faults to a team, or whether the shop still exists');
  ok('and the send is held while it cannot land',
    /if \(btn && \w+ && \w+\.ok === false\) \{\s*btn\.disabled = true/.test(web));
  ok('a preview that fails does not block a real report',
    /a failed PREVIEW must not block a real report/.test(web)
      && /supportNoteHTML\(\{ ok: null/.test(web),
    'routing is a convenience; losing the words is not');
}


/* ── THE STOREFRONT BUYER — the one surface where nobody is signed in ──────────────────────────────────────── */
const cat = R('routes/catalogue.js');

ok('a storefront buyer has a door at all',
  routeAt(cat, 'post', '/:bridge_id/support') >= 0 && routeAt(cat, 'get', '/:bridge_id/support/preview') >= 0);

ok('it reuses the ORDER path’s identity, not a second anonymous sender',
  /crHandle\(c0\.channel, c0\.raw, entity\)/.test(cat.slice(routeAt(cat, 'post', '/:bridge_id/support') + 1))
    && /codeHolds\(c, req\.body\.otp, /.test(cat.slice(routeAt(cat, 'post', '/:bridge_id/support') + 1)) /* SEC-81c: the one code check of the public doors */
    && /async function codeHolds\(row, typed, names\) \{[\s\S]{0,80}verifyOtp\(query, row, typed, /.test(cat),
  'a second mechanism for who a shopper is ends up with two different answers');

ok('the code is SPENT, so one code is one ticket',
  /* SH-OTP1: the spend is lib/otp.js spendShopperOtp now — called before the ticket, and the helper clears the code */
  /await spendShopperOtp\(query, c\.identity_id\);\s*\r?\n\s*\r?\n\s*const SEV/.test(cat)
    && /otp_code=NULL[\s\S]{0,80}WHERE identity_id=\$1/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'otp.js'), 'utf8')),
  'verifyOtp does not clear it — without this one code posts tickets for fifteen minutes');

/* ⚠️ THE RESOLVED SHOP'S OWN BRIDGE ID, not the URL param — the link may carry a handle, and resolveEntity has
   already turned it into the real entity by this point. Still never a bridge id from the request body. */
ok('it raises with audience them, addressed to the RESOLVED shop',
  /audience: 'them',\s*to_bridge_id: entity\.bridge_id/.test(cat)
    && !/to_bridge_id: (req\.body|b)\./.test(cat),
  'the shop is the one the buyer is standing in front of — never one named in the body');

ok('a closed shop can actually be told — support has its own code step',
  routeAt(cat, 'post', '/:bridge_id/support/start') >= 0,
  '/order/start 403s a closed shop, so the case the support path carefully allows was unreachable at the '
  + 'first button, and the refusal talked about orders to somebody who was not ordering');

ok('the storefront ticket carries the SHOP’s population',
  /population: entity\.population \|\| 'live'/.test(cat)
    && /business_status, population\b/.test(cat),
  'without it every buyer ticket claimed the live world on the one path a real member of the public uses');

ok('severity is taken from the ENGINE’s list, not re-listed here',
  /require\('\.\.\/lib\/raiseticket'\)\.URGENCY/.test(cat) && !/'Sev-1'/.test(cat),
  'three sentences written twice is two wordings, and the shop sorting its queue gets both');

ok('a refused raise reaches the buyer as a sentence, not a green tick',
  /if \(!out\.raised\)[\s\S]{0,160}status: 502/.test(cat) /* API-1 slice 1e: a Problem that keeps the old body */,
  'raise() never throws and always answers — raised:false is a real outcome');

/* ⚠️ THE PAYLOAD, NOT THE BLOCK. Scanning the whole handler failed on the COMMENT that explains why there is
   no folder in it — a guard that cannot tell a rule from the prose about the rule is one people delete. */
ok('the PUBLIC preview does not publish the shop’s internal arrangement',
  (() => { const p = cat.split("router.get('/:bridge_id/support/preview'")[1] || '';
           /* comments are not the answer — strip them, then look only at what is actually sent */
           const payload = (p.replace(/\/\*[\s\S]*?\*\//g, '')
                             .match(/res\.json\(\{[\s\S]*?\}\);/g) || []).join('\n');
           return /to_name/.test(payload) && !/folder/i.test(payload) && !/assignee/i.test(payload); })(),
  '"filed in 00-support, for Ravi" on the open web is the shop’s arrangement handed to strangers');

const shop = (() => {
  for (const p of ['../chitbridge-web/public/shop.html', '../../chitbridge-web/public/shop.html']) {
    try { return fs.readFileSync(path.join(__dirname, '..', p), 'utf8'); } catch (_) {}
  }
  return null;
})();
if (shop) {
  ok('the storefront offers it, on the list and on a single product',
    (shop.match(/supLinkHtml\(\)/g) || []).length >= 3,
    'a buyer who arrived on one product page has the same problem as one browsing the list');
  /* ⚠️⚠️ THE DOOR WAS INSIDE THE PRODUCT LIST. A shop with an empty catalogue drew no support link at all —
     and the emptier a shop is, the more likely the person reading it is the one with a problem. */
  ok('an EMPTY shop still has a door',
    /nothing on display(?: yet)?[\s\S]{0,400}supLinkHtml\(\)/i.test(shop),
    'support belongs to the shop, not to its shelves');
  ok('and so does one whose catalogue is private or gone',
    /no public catalogue[\s\S]{0,300}supLinkHtml\(\)/.test(shop),
    'that is the case where a buyer is MOST likely to want somebody');

  ok('the storefront asks the server where it goes, before anything is typed',
    /support\/preview/.test(shop) && /function supNoteHtml\(\)/.test(shop));
  ok('and holds the send when it cannot land',
    /onclick="supSendCode\(\)"'\s*\+\s*\(_sup\.dead\s*\?\s*' disabled'\s*:\s*''\)/.test(shop));
  ok('the urgency words are the server’s, and absent rather than invented',
    /_sup\.urgency\s*=\s*\w+\.urgency/.test(shop) && !/Sev-1/.test(shop),
    'asking the question with wording the shop has never seen is worse than not asking it');
  ok('a failed check does not block a real report',
    /a failed CHECK must not block a real report/.test(shop));
  ok('the receipt names who has it',
    /has it<\/div>/.test(shop),
    '"Sent" on its own is the same silence as nothing at all');
}


/* ── THE POPULATION BOUNDARY — a test finding must not land beside a real shop's ───────────────────────────── */
const proot = R('lib/platformroot.js');

ok('there is a desk PER POPULATION, not one for everybody',
  /function rootFor\(population\)/.test(proot) && /PLATFORM_ROOT_ENTITY_TEST/.test(proot),
  'one root meant a test entity’s finding landed in the live queue beside a real shop’s');

/* ⚠️ the RULE: whatever the resolver is called, the argument must be the RAISER'S population and nothing else.
   Pinned to `rootFor` this broke the moment the desk moved from an env var to the b252 registry. */
ok('the raiser’s population picks it — nobody chooses',
  /platformroot\.(rootFor|deskFor)\(from\.population\)/.test(raise),
  'b249 stamps the population and b248 inherits it, so the desk cannot be pointed the wrong way');

ok('the desk comes from a ROW the operator can change, not a deploy',
  /FROM ops\.population/.test(proot) && /desk_entity_id/.test(proot),
  'Athi: "we should not write sql for all those" — a desk must be visible and changeable without a deploy');

ok('...and an unreadable registry falls back to exactly today’s behaviour',
  /no desk registry yet|desk registry unreadable/.test(proot),
  'Athi: "already it is working but do not want to disturb" — every fallback is the shipped behaviour');

ok('every ticket CARRIES why it went where it went',
  /const routed_by = \{/.test(raise) && /routed_by,/.test(raise)
    && /rung:/.test(raise) && /population:/.test(raise),
  'the routing row says where work goes NOW; a ticket from March went where March’s rules sent it, and '
  + 'reading the table to explain it answers today’s question about yesterday’s chit');

ok('an unconfigured population falls back rather than losing the report',
  /entity_id: ROOT,\s*\r?\n?\s*why: own === undefined/.test(proot),
  'losing a report to a missing environment variable is worse than a ticket in the wrong queue');

ok('...and SAYS it fell back, naming the population',
  /no desk for population/.test(proot) && /desk configured — sent to the live desk/.test(proot),
  '"the platform desk" would read as though this population had one');

ok('the receipt names WHICH platform desk',
  /resolved\.deskWhy \|\| 'the platform'/.test(raise),
  '"the platform" cannot tell a test run from a live one, and that is the whole point of the populations');

ok('the note carries it too',
  /desk_why: resolved\.deskWhy \|\| null/.test(raise),
  'the preview and the send answer from one resolver; a field on one and not the other re-opens the gap');


/* ── WHAT THE REVIEW FOUND, HELD DOWN ───────────────────────────────────────── */
ok('a preview about SOMEBODY ELSE tells you who, and nothing else',
  /const mine = String(r.desk) === String(from.entity_id) || r.audience !== .them./.test(raise),
  'it published another business’s folder name, the person who answers and its parent network to any '
  + 'account that asked, for any bridge id, with no relationship of any kind');

ok('assignment reports the OUTCOME, like filing does',
  /* W1-RAIL: the write is lib/assign-chit assignChit; its answer `rows` IS the UPDATE's rowCount */
  raise.includes('assignedRows = placed.rows')
    && raise.includes('assigned: assignedRows === null ? false : assignedRows > 0'),
  'a routed person who is not on the receiving desk is silently not assigned, and it said yes anyway');

ok('the counterparty copy carries no foreign folder id and no actor id',
  raise.includes("assignee: route.assignee_actor_id ? 'routed' : null")
    && raise.includes('String(to) === String(desk) && route.folder_id'),
  'summary_json sits on BOTH copies and is immutable — it was handing one business’s internal keys '
  + 'to the other, permanently, including to an anonymous shopper');

ok('here and them work without an operator entity at all',
  (raise.match(/if \(!root && String\(ticket\.audience \|\| 'platform'\) === 'platform'\)/g) || []).length === 2,
  'a shop could not log a fault against its OWN business because an entity nobody involved needed was missing '
  + '— and BOTH doors must agree, or the note and the send disagree');



/* ── THE MEMOS, WHICH THE REVIEW FOUND CACHING THE WRONG THINGS ────────────────────────────────────────────── */
ok('a routing read that FAILS is retried, not cached like an answer',
  route.includes("if (e.code === '42P01') memo.set(k, { at: Date.now(), v });"),
  'one blip froze "nothing routed" for a minute across every ticket for that entity — and those tickets were '
  + 'then filed in the default folder permanently, with the error string recorded in routed_by as a decision');

ok('a routing write clears the WHOLE memo',
  /function invalidate\(entity_id\) \{\s*\r?\n\s*memo\.clear\(\);/.test(route),
  'an inherited answer is cached under the CHILD’s key, so head office setting a destination stayed invisible '
  + 'to every branch for up to a minute, with no way to force it');

/* ── AND THE INVARIANT b252 ENFORCES ONCE, RE-CHECKED EVERY TIME ───────────────────────────────────────────── */
ok('the desk is re-validated on every read, not only when it was named',
  proot.includes("coalesce(d.population, 'live') AS desk_population")
    && proot.includes('String(row.desk_population).toLowerCase() === code'),
  'the trigger checks at write time against a column that is itself editable and inherited — move the desk to '
  + 'another population and every finding routes exactly as it did before b252, while the row looks deliberate');

ok('...and a drifted desk says so rather than silently crossing',
  proot.includes('the named desk has moved to the')
    && proot.includes('the named desk is not active'),
  'a setting that has quietly stopped meaning what it says is not the same as one nobody ever made');

/* the runner reads the LAST "<n> checks" from this output — without it a passing guard reports 0, which is
   indistinguishable from a guard that ran nothing. [[feedback-silence-is-the-bug]] */
console.log('\n  ' + pass + ' passed, ' + fail + ' failed · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
