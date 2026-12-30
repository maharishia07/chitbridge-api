/* signin-ui.js — CBSignin.mount: THE ONE SIGN-IN WINDOW, for every app (M14, DECISIONS 2026-10-08).
 * OWNS      CBSignin.mount: the one sign-in window for every app, its state machine (id, choose, secret, set PIN, in) and its paint; the rules stay in /engine/signin.js
 * CALLED BY app/shell.js (the Home sign-in), public/accounts.html, crm.html, finance.html, signin-lab.html and till.html (CBSignin.mount); the script tag is on 13 pages (accounts, authority-forms, catalogue, crm, employees, finance, know-your-business, network, operations, settings, signin-lab, tasks, till); the api's kit carries a byte copy of this file
 * FLOW      mount(host, opts) ──▶ id ──▶ [choose account] ──▶ secret (PIN or code) ──▶ [set PIN] ──▶ in ──▶ onIn(session, answer)
 * CARD      18-identity-sign-in-and-access/sign-in
 *
 * Athi: *"the register, sign-in module should be a common module and the very first page anyone is going to see is the index
 * app"* · *"only the mobile number or email should be used for sign-in … .br / .cr can be combined behind the scene"* · *"the
 * first time pin setting should appear in any app across the board"* · *"in that module only, we need to have social sign-in,
 * sso and so on."*
 *
 * ⭐ WHAT THIS FILE IS. /engine/signin.js (chitbridge-engines `signin`, window.CBSignin) holds the RULES — what was typed
 * (who), what to send (ask), what a code is (code), what a refusal means (refusal), what a PIN is (pinPair). This file adds
 * ONE thing to that global: `mount` — the state machine and the paint. There is no second rule set here; a page mounts it
 * and paints nothing of its own. The till mounts the same file next (docs: "the till change", M14 report).
 *
 *   CBSignin.mount(host, {
 *     apiBase,                      // '' on the same origin, or the API origin (CFG.API_BASE / CBShell.apiBase())
 *     surface: 'index'|'accounts'|'crm'|'till'|'shop'|'lab',
 *     need: 'person' | 'customer',  // person → cb_sess (the apps' session); customer → sessionStorage cb_cust@<shop>, never cb_sess
 *     shop,                         // customer only: the shop's entity_id (the storefront)
 *     deviceId,                     // OPTIONAL. A string or () => string. X-Device-Id rides every sign-in call and the server
 *                                   //   mints a LISTED, revocable session bound to this device (M05). Every later call must send
 *                                   //   X-Device-Id too (auth answers 401 DEVICE_MISMATCH otherwise): the till does it itself, every
 *                                   //   other page through /app/device-id.js (CBDevice, K-SEC PR A). ABSENT → CBDevice.id() when the
 *                                   //   page loaded device-id.js; false, or no CBDevice, or no storage → today's token (7 d, unlisted).
 *     methods: { google:true, … },  // the method SLOTS switched on by the host — hidden until a method ships AND the host says so
 *     onMethod(name),               // what a switched-on slot does (the provider flow lives here, nowhere else)
 *     registerHref,                 // OPTIONAL: the register door ("New shop? Register") — the window itself never creates an account
 *     onIn(session, answer), onOut(), // the page's hooks; session = { token, role, name, entity, bridgeId, person, exp, device_id, surface };
 *                                   //   answer = the server's verify body as it came (identity, token) — the till reads identity.entity_id
 *     io: { post, store },          // OPTIONAL: a host's own transport and session store. io.store given → cb_sess is NEVER written here
 *                                   //   (the till keeps cb_till_person itself, through its one door becomeShop)
 *     local,                        // OPTIONAL (the till): a credential the HOST holds with the line down — the counter PIN book.
 *                                   //   { find(id) → entry|null, check(entry, pin) → Promise<{ ok, why, locked, person }>,
 *                                   //     has(person) → bool, save(person, pin) → Promise<{ ok, why }> }
 *                                   //   go() asks find() FIRST; a hit opens the PIN box and nothing is posted; check() judges it (the
 *                                   //   engine's pinAfter, in the host). A sign-in by local PIN carries NO token and keeps NO session.
 *                                   //   offerPin() (called by the host from onIn, once a person proved themselves online) opens the
 *                                   //   same setpin screen for the LOCAL book: save() keeps it, "Not now" skips it.
 *     online,                       // OPTIONAL: () => bool. false hides "Use a code instead" — a dead button is not offered
 *     words                         // optional overrides of WORDS
 *   }) → { destroy(), state(), machine }
 *
 * ⭐ THE STATE MACHINE (one, here — tests/signin-ui.test.cjs drives it with no browser; the lab and every page drive the same one):
 *   out ──go()──► credential (ONE box: a PIN or the code)  ──verify()──► in
 *                                  └─(409 CHOOSE_IDENTITY, only AFTER a correct secret)──► choose ──choose(i)──► verify again with the STORED id
 *   ⭐ SEC-143 (API-STANDARD S6): ask answers every person the same, so nothing before the secret says whether the person exists, has a PIN or
 *      gets a code. The box takes either; the SHAPE of what is typed (4 digits = PIN, else code) picks pin or otp for verify. `resolved`
 *      is what was typed. The one exception is the host's LOCAL book (the till): found on this device, it is a PIN box named for what it is.
 *   credential ──(200 + requires_pin_setup)──► setpin ──setPin(a,b)──► in
 *   ⚠️ A SPENT CODE IS NEVER RE-SENT: ask() is posted once per id; Continue again with the same id goes straight to the code box;
 *      a wrong code never re-asks; only "Send a new code" (again()) asks the server for another; once in, nothing asks.
 *   ⚠️ FAIL-CLOSED: this window never posts to a register door. NO_ACCOUNT is a refusal with a sentence; the register door is a link
 *      the host may give (registerHref) and nothing else.
 *
 * Reuse: CBSignin (engine) · CBOnePerson.claim / who (one browser, one shop) · CBAvatar (the sign-out side; signOut is there, not here).
 */
(function (root) {
  'use strict';
  var doc = root.document;
  var E = root.CBSignin;
  if (!E || typeof E.who !== 'function' || typeof E.ask !== 'function') {
    throw new Error('CBSignin.mount needs /engine/signin.js loaded first — window.CBSignin is the engine; /app/signin-ui.js only adds mount');
  }

  /* ── the words, one place (copy budget: a label, a verb, a sentence) ────────────────────────────────────────────── */
  var WORDS = {
    title: 'Sign in',
    id: 'E-mail or user ID', /* no SMS is wired (api lib/notify.js): a mobile cannot be sent a code, so it is not offered as a way in */
    go: 'Continue',
    code: 'The code we sent',
    pin: 'Your PIN',
    verify: 'Sign in',
    again: 'Send a new code',
    back: 'Not you? Start again',
    which: 'Which one are you?',
    secret: 'PIN or code',
    either: 'Enter your PIN or the code we sent.',
    setTitle: 'Choose a PIN',
    setWhy: 'Four digits, for next time.',
    pin1: 'Your new PIN',
    pin2: 'Type it again',
    save: 'Save PIN',
    customerOnly: 'This sign-in is for the staff of a shop. Customers sign in on the shop page itself.',
    signedIn: function (name) {
      return name + ' is signed in.';
    },
    sent: 'Code sent.',
    noAccount: 'No account found. Check the e-mail or user ID.',
    tooMany: 'Too many tries. Wait 15 minutes.',
    pinSet: 'You already have a PIN. Sign in with it, and change it in Settings with your current PIN.',
    expired: 'Your sign-in timed out. Sign in again.',
    working: 'Working…',
    register: 'New shop? Register',
    pinName: 'Your PIN',
    kinds: { owner: 'owner', employee: 'employee', customer: 'customer' },
    at: 'at',
    /* the host's own credential (the till's counter PIN) — the same screens, named for what they are */
    localPin: 'Counter PIN',
    localWhy: 'Four digits. Works without internet.',
    line: 'Use a code instead',
    later: 'Not now',
  };
  /* ⭐ OTHER WAYS TO SIGN IN is its own capability (app/signin-more-ways.js, loaded before this file): its words, landed code, row and address come through CBSignin.provider.
     Absent → a loud console.warn with a code and no provider door; the window itself still signs in by mobile, e-mail, PIN and code. */
  /* what a sign-in leaves (the claims, the session, the keeping of it) is app/signin-session.js, loaded before this file */
  var sessionApi = E.session;
  if (!sessionApi) throw new Error('CBSignin.mount needs /app/signin-session.js loaded before /app/signin-ui.js');
  var jwtClaims = sessionApi.claims, sessionOf = sessionApi.of, verifyRefused = sessionApi.refused, isCustomerOnApps = sessionApi.customerOnApps, keep = sessionApi.keep;
  /** the connect-or-register step of a page whose provider module did not load: it does nothing and draws nothing */
  function inertConnect() {
    var none = function () { return ''; };
    var steps = function (env) { var idle = function () { return Promise.resolve(env.S); }; return { setLive: function () { return env.S; }, providerHandoff: idle, providerChoose: idle, spendTicket: function () { return Promise.resolve(''); }, registerWithTicket: function () { return false; } }; };
    return { said: none, steps: steps, banner: none, registerButton: none, registerLink: none, goRegister: none };
  }
  var providerApi = E.provider;
  if (!providerApi) {
    root.console.warn('SIGNIN_PROVIDER_MODULE_MISSING: /app/signin-more-ways.js was not loaded before /app/signin-ui.js; no provider sign-in is offered');
    providerApi = { connect: inertConnect(), words: { connect: {}, sso: {}, step: {} }, take: function () { return null; }, soonRow: function () { return ''; }, soonParts: function () { return { top: '', more: '' }; }, isKey: function () { return false; }, start: function () { return ''; }, ask: function () {}, arrive: function () {} };
  }
  var connect = providerApi.connect; /* the connect-or-register step: its provider-ticket steps and buttons are signin-more-ways.js's (P1b) */
  WORDS.connect = providerApi.words.connect;
  WORDS.sso = providerApi.words.sso;
  WORDS.step = providerApi.words.step;
  /**
   * ⭐ THE METHOD SLOTS (DECISIONS 2026-10-08: every sign-in method lives only in CBSignin). A slot is CONFIG, hidden by default:
   * a button is drawn only when the host switches the slot on (contract.methods[name] === true) AND gives onMethod — so nothing on
   * screen ever promises a provider that is not wired. The names are b282's method CHECK (google · apple · microsoft · passkey) + sso.
   */
  var METHODS = {
    google: { label: 'Continue with Google' },
    apple: { label: 'Continue with Apple' },
    microsoft: { label: 'Continue with Microsoft' },
    sso: { label: 'Use company account' },
    passkey: { label: 'Use your passkey' }
  };
  /* the provider doors (the "More ways to sign in" row, the address to the provider) are /app/signin-ui.js's other half: app/signin-more-ways.js */
  function soonRow(intent, skip, live) {
    return providerApi.soonRow(intent, skip, live, addCss);
  }
  function soonParts(intent, skip, live) {
    return providerApi.soonParts(intent, skip, live, addCss);
  }
  function providerStart(c, key) {
    return providerApi.start(c, key, deviceOf(c));
  }
  function methodsOn(c) {
    var on = (c && c.methods) || {};
    return typeof (c && c.onMethod) === 'function'
      ? Object.keys(METHODS).filter(function (item) {
          return on[item] === true;
        })
      : [];
  }

  /* ── small helpers ──────────────────────────────────────────────────────────────────────────────────────────────── */
  /** P2WAVE-SEC L-ux-web-screens-27#L55: what a host's own PIN book threw (a storage or browser error: its text names internals) is logged for the developer; the person reads our sentence */
  function hostFailed(failure, words) {
    console.error('signin-ui: the host PIN book failed', (failure && failure.message) || failure);
    return words;
  }
  /** the {ok,data,error} envelope, when a host wraps it (core.js unwrap) — the sign-in routes answer bare JSON */
  function unwrap(j) {
    if (!isEnvelope(j)) return j || {};
    return j.ok ? j.data || {} : Object.assign({}, j, j.error && typeof j.error === 'object' ? j.error : {});
  }
  /** does this answer carry the {ok, data|error} wrapper? */
  function isEnvelope(j) {
    return !!j && typeof j === 'object' && 'ok' in j && ('data' in j || 'error' in j);
  }
  function deviceOf(c) {
    var d = c && c.deviceId;
    /* K-SEC PR A: a host that names no device gets this browser's (public/app/device-id.js) — every web door is a session */
    if (d === undefined && root.CBDevice && typeof root.CBDevice.id === 'function') d = root.CBDevice.id;
    if (typeof d === 'function') {
      try {
        d = d();
      } catch (_) {
        d = null;
      }
    }
    return d ? String(d) : null;
  }
  /** the default transport: fetch. A host (the lab, a test) may hand its own io.post(path, body, token) → { status, body }. */
  function httpPost(c) {
    return function (path, body, token) {
      var headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = 'Bearer ' + token;
      var device = deviceOf(c);
      if (device) {
        headers['X-Device-Id'] = device;
        body = Object.assign({}, body, { device_id: device, surface: c.surface || 'web' });
      }
      return root
        .fetch((c.apiBase || '') + path, { method: 'POST', headers: headers, body: JSON.stringify(body), cache: 'no-store' })
        .then(function (reply) {
          return reply
            .json()
            .catch(function () {
              return {};
            })
            .then(function (payload) {
              return { status: reply.status, body: unwrap(payload) };
            });
        })
        .catch(function () {
          return { status: 0, body: {} };
        });
    };
  }

  /** why a person is at the sign-in window: the page's own reason, else the one the frame kept when their access ended (BOOKS_GRANT_ENDED, ACCOUNT_SWITCHED_OFF: the server's sentence, read once) */
  function endedWhy(c) {
    return c.why ? String(c.why) : root.CBFrame && root.CBFrame.endedNote ? root.CBFrame.endedNote() : '';
  }

  /** the sentence for a refused call: the page's words for the known codes, else the server's own sentence, else the shared refusal wording */
  function refusalWords(words, failed) {
    var said = failed.body || {}, code = said.code;
    if (code === 'NO_ACCOUNT') return words.noAccount;
    if (failed.status === 429) return words.tooMany;
    if (code === 'PIN_ALREADY_SET') return words.pinSet; /* 409: a first-PIN write on a person who has one — the change-PIN door (PUT /api/actors/change-pin, current PIN) is the way */
    if (code === 'SESSION_EXPIRED') return words.expired;
    /* a NAMED refusal (DEVICE_REVOKED, AMBIGUOUS_NAME, …) already carries the sentence the server chose — say that, not "wrong code" */
    if (code && said.message) return String(said.message);
    return E.refusal({ status: failed.status, message: said.message || said.error });
  }
  /** a person proved by the host's own credential: no token, no session — an identity, exactly what a counter keeps */
  function localSessionOf(person, surface) {
    person = person || {};
    var kind = person.kind === 'entity' ? 'owner' : person.kind || 'employee';
    return {
      token: '',
      role: kind === 'owner' ? 'entity' : 'actor',
      name: person.name || '',
      entity: '',
      bridgeId: '',
      person: { id: person.id || null, identity_id: person.identity_id || person.id || null, kind: kind, shop: person.entity || null },
      exp: null,
      device_id: null,
      surface: surface || null,
      jti: null,
      local: true
    };
  }
  /* SEC1 · a TESTER code (the api's TESTER_CODE: 8+ characters, any kind) is sent as typed — the engine's code() knows only a
     4-digit PIN and a 6-digit code (chitbridge-engines signin.code; widening it is queued for the engines round). Only on the
     code step, never for a PIN or the host's local credential; the SERVER decides whether it is good. */
  function longCode(S, cred) {
    var text = String(cred == null ? '' : cred).trim();
    return S.need === 'either' && !S.local && text.length >= 8 && text.length <= 64 ? { ok: true, value: text, isPin: false } : null;
  }
  /* ── the state machine ──────────────────────────────────────────────────────────────────────────────────────────── */
  /** the host's onIn, after the sign-in is complete (best effort: the host failing changes nothing the user sees) */
  function handOn(c, session, answer) {
    if (typeof c.onIn !== 'function') return;
    try {
      c.onIn(session, answer || null);
    } catch (_) { /* best effort */ }
  }
  function machine(c, io) {
    c = c || {};
    io = io || {};
    var W = Object.assign({}, WORDS, c.words || {});
    var post = io.post || httpPost(c);
    var S = {
      at: 'out',
      typed: '',
      kind: '',
      need: '',
      resolved: '',
      sent: null,
      choices: [],
      why: endedWhy(c),
      said: '',
      busy: false,
      token: null,
      session: null,
      asks: 0,
      verifies: 0,
      /* the host's local credential (c.local): the entry found for the typed id; viaLine = the person chose the line instead;
               localPin = the setpin screen is for the LOCAL book, not the server */
      local: null,
      viaLine: false,
      localPin: false,
      live: [], /* providers the api says are ready (GET /api/signin/providers, live:true) */
      connect: null, provTicket: null /* P1b: the provider ticket of a person not linked yet (spent by the account they prove) · the ticket of a provider chooser */
    };
    var list = c.local && typeof c.local.find === 'function' && typeof c.local.check === 'function' ? c.local : null;
    function onLine() {
      if (typeof c.online !== 'function') return true;
      try {
        return !!c.online();
      } catch (_) {
        return true;
      }
    }
    /** a person proved by the host's own credential: no token, no session — an identity, exactly what a counter keeps */
    function localSession(p) {
      return localSessionOf(p, c.surface);
    }
    var subs = [];
    function emit() {
      subs.forEach(function (fn) {
        try {
          fn(S);
        } catch (_) { /* best effort: failing here changes nothing the user sees */ }
      });
    }
    function set(p) {
      Object.assign(S, p);
      emit();
      return S;
    }
    /* the secret typed before a choice of account, kept in this closure only until the person picks (never in S, never painted) */
    var held = null;

    /** ask about an id (typed, or repeated by "Send a new code", sent whole so a .br / .cr handle is never split). One answer for everyone (SEC-143). */
    function askFor(typedId, stored) {
      var a = stored ? { ok: true, body: { mode: 'login', id: String(typedId) }, say: W.either } : E.ask(typedId);
      if (!a.ok) {
        set({ why: a.why });
        return Promise.resolve(S);
      }
      set({ busy: true, why: '' });
      S.asks++;
      return post('/api/signin/ask', a.body).then(function (reply) {
        var b = reply.body || {};
        if (reply.status < 200 || reply.status >= 300) return set({ busy: false, why: refusalWords(W, reply) });
        var resolved = String(typedId);
        return set({
          busy: false,
          at: 'credential',
          need: 'either',
          kind: '',
          resolved: resolved,
          local: null,
          sent: { id: resolved, typed: resolved, kind: '', at: Date.now() },
          said: b.message || W.either
        });
      });
    }
    function go() {
      if (S.at === 'in') return Promise.resolve(S); /* signed in: nothing asks */
      var w = E.who(S.typed);
      if (!w.ok) {
        set({ why: w.why });
        return Promise.resolve(S);
      }
      /* ⚠️ a code already on its way for this very id: no second ask — back to the box that takes it */
      if (S.sent && S.at !== 'in' && (w.value === S.sent.typed || w.value === S.sent.id)) {
        return Promise.resolve(set({ at: 'credential', need: 'either', kind: '', resolved: S.sent.id, why: '', said: W.either }));
      }
      /* ⭐ THE HOST'S OWN CREDENTIAL FIRST (the till's counter PIN, SPEC-counter-identity §3): somebody who set one here signs in
       with it, line or no line — the shift change that happens forty times a day needs no code in a mailbox. Nothing is posted. */
      if (list && !S.viaLine) {
        var e = null;
        try {
          e = list.find(w.value);
        } catch (_) {
          e = null;
        }
        if (e) return Promise.resolve(set({ at: 'credential', need: 'pin', local: e, kind: e.kind || '', resolved: w.value, why: '', said: '' }));
      }
      return askFor(w.value);
    }
    /** the person picked an account from the list the server gave AFTER a correct secret: verify again with the STORED id and the same secret */
    function choose(i) {
      var ch = S.choices[i];
      if (S.provTicket && ch && !S.busy) return providerDoors.providerChoose(ch.id); /* the choices came from a provider ticket (several accounts linked to it) */
      if (S.busy || !ch || !held) return Promise.resolve(S); /* a second tap while the first verify is out must not repost the one-time code */
      return sendVerify(String(ch.id), held);
    }
    function verify(cred) {
      var code = longCode(S, cred) || E.code(cred);
      if (!code.ok) {
        set({ why: code.why });
        return Promise.resolve(S);
      }
      /* only the host's LOCAL book is a PIN box before the server speaks; the server's box takes either, so no shape is refused for its kind */
      if (S.local && !code.isPin) {
        set({ why: E.pinShape('', W.pinName).why });
        return Promise.resolve(S);
      }
      /* ⭐ the host judges its own credential (the engine's pinAfter, in the host's book) — no network, whatever the line is doing */
      if (S.local && list) {
        set({ busy: true, why: '' });
        S.verifies++;
        return Promise.resolve()
          .then(function () {
            return list.check(S.local, code.value);
          })
          .then(
            function (reply) {
              reply = reply || {};
              if (!reply.ok) {
                /* locked: back to the box — the line is the only way on from here */
                if (reply.locked) return set({ busy: false, at: 'out', local: null, need: '', resolved: '', why: reply.why || '' });
                return set({ busy: false, local: reply.entry || S.local, why: reply.why || '' });
              }
              return signedIn(localSession(reply.person), null);
            },
            function (x) {
              return set({ busy: false, why: hostFailed(x, 'The PIN could not be checked.') });
            }
          );
      }
      return sendVerify(S.resolved, code);
    }
    /** post the typed id + the secret. A 409 CHOOSE_IDENTITY here follows a CORRECT secret: the list is shown now, never before. */
    function sendVerify(id, code) {
      var body = { id: id };
      body[code.isPin ? 'pin' : 'otp'] = code.value;
      set({ busy: true, why: '' });
      S.verifies++;
      return post('/api/signin/verify', body).then(function (reply) {
        var answer = reply.body || {};
        if (reply.status === 409 && answer.code === 'CHOOSE_IDENTITY' && Array.isArray(answer.choices) && answer.choices.length) {
          held = code;
          return set({ busy: false, at: 'choose', choices: answer.choices, said: '' });
        }
        held = null;
        if (verifyRefused(reply, answer, c)) return set({ busy: false, why: isCustomerOnApps(answer, c) ? W.customerOnly : refusalWords(W, reply) });
        var s = sessionOf(answer);
        S.sent = null; /* ⚠️ the code is spent: nothing here asks for it again */
        S.answer = answer; /* the verify body as it came — handed to onIn beside the session */
        if (S.connect && answer.requires_pin_setup === true) providerDoors.spendTicket(s); /* the proof is done: the ticket is spent now, not after the PIN */
        if (answer.requires_pin_setup === true) return set({ busy: false, at: 'setpin', localPin: false, token: answer.token, session: s, said: W.setWhy });
        return signedIn(s, answer);
      });
    }
    function setPin(a, b) {
      var p = E.pinPair(a, b, S.localPin ? W.localPin : W.pinName);
      if (!p.ok) {
        set({ why: p.why });
        return Promise.resolve(S);
      }
      set({ busy: true, why: '' });
      /* ⭐ the LOCAL book (offerPin): the host keeps it — a salt and a hash under the shop, never the PIN. Already signed in; no onIn again. */
      if (S.localPin && list && typeof list.save === 'function') {
        return Promise.resolve()
          .then(function () {
            return list.save(S.session, p.value);
          })
          .then(
            function (reply) {
              if (!reply || !reply.ok) return set({ busy: false, why: (reply && reply.why) || 'The PIN could not be kept.' });
              return set({ busy: false, at: 'in', localPin: false, said: W.signedIn(S.session.name || S.session.person.id || '') });
            },
            function (x) {
              return set({ busy: false, why: hostFailed(x, 'The PIN could not be kept.') });
            }
          );
      }
      return post('/api/signin/pin', { pin: p.value, confirm_pin: p.value }, S.token).then(function (reply) {
        var said = reply.body && reply.body.code;
        if (said === 'PIN_ALREADY_SET' || said === 'SESSION_EXPIRED') return set({ busy: false, at: 'credential', token: null, session: null, why: refusalWords(W, reply) }); /* the set-PIN step is over: back to the box, in words */
        if (reply.status < 200 || reply.status >= 300) return set({ busy: false, why: refusalWords(W, reply) });
        return signedIn(S.session, S.answer || null);
      });
    }
    function signedIn(session, answer) {
      keep(c, session, io.store);
      set({ busy: false, at: 'in', session: session, token: session.token, local: null, viaLine: false, said: W.signedIn(session.name || session.person.id || '') });
      /* P1b: the ticket is spent BEFORE the host moves on; a refusal is said on this screen first (the host leaves after a moment) */
      if (S.connect) providerDoors.spendTicket(session, function () { handOn(c, session, answer); });
      else handOn(c, session, answer);
      return S;
    }
    /** the host asks for a LOCAL PIN to be chosen (the till, after an online sign-in, when the person has none here) — once in, only */
    function offerPin(given) {
      /* `given` (optional): a person the host already holds as signed in — the till after a reload, whose token went on the key */
      if (given && S.at !== 'in')
        set({ at: 'in', session: given, token: given.token || null, said: W.signedIn(given.name || (given.person && given.person.id) || '') });
      if (S.at !== 'in' || !S.session || !list || typeof list.save !== 'function') return Promise.resolve(S);
      var has = false;
      try {
        has = typeof list.has === 'function' ? !!list.has(S.session.person) : false;
      } catch (_) {
        has = false;
      }
      if (has) return Promise.resolve(S);
      return Promise.resolve(set({ at: 'setpin', localPin: true, why: '', said: W.localWhy }));
    }
    /** "Not now" — only the LOCAL offer may be skipped; the server's requires_pin_setup is not a choice */
    function later() {
      if (S.at === 'setpin' && S.localPin) set({ at: 'in', localPin: false, why: '' });
      return Promise.resolve(S);
    }
    /** "Use a code instead" — the same person, through the line (e.g. a forgotten counter PIN, reset by a real sign-in) */
    function line() {
      if (!S.local || !onLine()) return Promise.resolve(S);
      var id = S.resolved;
      set({ local: null, viaLine: true, need: '', why: '' });
      return askFor(id);
    }
    /** a sentence the host wants on the box (e.g. the picker: "no counter PIN for X yet") — words only, no state change */
    function refuse(why) {
      return set({ why: String(why || '') });
    }
    /** "Send a new code" — the ONE way a second code is asked for, and only while a code box is open */
    function again() {
      if (S.at !== 'credential' || S.local || !S.resolved) return Promise.resolve(S);
      return askFor(S.resolved, true);
    }
    /** back to the box. `sent` is KEPT: the code already on its way is remembered, so Continue with the same id does not ask twice */
    /* ⚠️ W1 (2026-10-12): `local` is dropped too — "Not you? Start again" from somebody's counter-PIN box used to carry THEIR entry
     into the next person's sign-in, so the next person's six-digit code was checked as the first person's PIN. */
    function back() {
      held = null;
      return set({ at: 'out', typed: '', kind: '', need: '', resolved: '', choices: [], why: '', said: '', token: null, local: null });
    }
    var providerDoors = connect.steps({ S: S, set: set, post: post, c: c, W: W, signedIn: signedIn, ask: function (id) { return askFor(id); }, sessionOf: sessionOf, verifyRefused: verifyRefused });
    return {
      state: function () {
        return S;
      },
      onChange: function (fn) {
        subs.push(fn);
        return function () {
          subs = subs.filter(function (x) {
            return x !== fn;
          });
        };
      },
      typed: function (v) {
        S.typed = String(v == null ? '' : v);
        return S;
      },
      go: go,
      choose: choose,
      close: () => (held = null), // the window is torn down: the held secret goes with it
      verify: verify,
      setPin: setPin,
      again: again,
      back: back,
      offerPin: offerPin,
      later: later,
      line: line,
      refuse: refuse,
      setLive: providerDoors.setLive,
      providerHandoff: providerDoors.providerHandoff,
      registerWithTicket: providerDoors.registerWithTicket,
      online: onLine,
      methods: function () {
        return methodsOn(c);
      },
      words: W
    };
  }

  /* ── the paint ──────────────────────────────────────────────────────────────────────────────────────────────────── */
  var CSS =
    '.cbsi{max-width:420px;margin:0 auto;font:inherit;color:var(--ink,#1D1B16);background:var(--card,#fff);border:1px solid var(--line,#DDD6C6);border-radius:15px;padding:18px 19px;box-sizing:border-box}' +
    '.cbsi form{display:flex;flex-direction:column;gap:10px}' +
    '.cbsi h2{font-size:19px;font-weight:800;margin:0 0 2px;letter-spacing:-.01em}' +
    /* TOUR-FIX1: on a page without the list names (settings) a chosen theme left the label grey and the links Cream blue on a dark card (~2:1, ~1.8:1) — the
     theme library's own --grey / --blue-d come next, then the Cream values */
    '.cbsi label{display:flex;flex-direction:column;gap:5px;font-size:13.5px;font-weight:600;color:var(--muted,var(--grey,#5E594D))}' +
    '.cbsi input{height:46px;padding:0 13px;border:1px solid var(--line,#DDD6C6);border-radius:10px;background:var(--card,#fff);color:var(--ink,#1D1B16);font:inherit;font-size:16px;width:100%;box-sizing:border-box}' +
    '.cbsi input:focus{outline:2px solid var(--green,#16693F);outline-offset:1px}' +
    '.cbsi .cbsi-go,.cbsi .cbsi-m{height:46px;padding:0 16px;border-radius:10px;border:1px solid var(--green,#16693F);background:var(--green,#16693F);color:var(--on-green,var(--card,#fff));font:inherit;font-size:15px;font-weight:700;cursor:pointer;width:100%}' +
    '.cbsi .cbsi-go[disabled]{opacity:.6;cursor:default}' +
    '.cbsi .cbsi-m{background:var(--card,#fff);color:var(--ink,#1D1B16);border-color:var(--line,#DDD6C6)}' +
    '.cbsi .cbsi-m[disabled]{opacity:.55;cursor:not-allowed}.cbsi-soonrow{display:flex;flex-direction:column;gap:6px;margin-top:10px}.cbsi-soonrow .cbsi-m{height:46px;padding:0 16px;border-radius:10px;border:1px solid var(--line,#DDD6C6);background:var(--card,#fff);color:var(--ink,#1D1B16);font:inherit;font-size:15px;font-weight:600}.cbsi-soonrow .cbsi-said{margin:0 0 4px}.cbsi-more>summary{cursor:pointer;min-height:44px;display:flex;align-items:center;font-size:13.5px;color:var(--muted,var(--grey,#5E594D));text-decoration:underline;text-underline-offset:3px}.cbsi-more[open]>summary{margin-bottom:6px}.cbsi-more .cbsi-m{width:100%;margin-bottom:4px}' +
    '.cbsi .cbsi-ln{display:inline-block;background:none;border:0;padding:6px 0;color:var(--blue-i,var(--blue-d,#174A87));text-decoration:underline;text-underline-offset:3px;font:inherit;font-size:13.5px;cursor:pointer;text-align:start;min-height:40px}' +
    '.cbsi .cbsi-why{margin:0;padding:10px 13px;border-radius:10px;background:var(--red-t,#FBEAE3);border:1px solid var(--red-b,#E7B9A8);color:var(--red-i,#8E3517);font-size:13.5px}' +
    '.cbsi .cbsi-said{margin:0;font-size:13.5px;color:var(--muted,var(--grey,#5E594D))}' +
    '.cbsi .cbsi-in{margin:0;padding:12px 14px;border-radius:10px;background:var(--green-t,#E8F4ED);border:1px solid var(--green-b,#A9D3BC);color:var(--green-d,#0D4A2B);font-weight:600}' +
    '.cbsi .cbsi-ch{display:flex;align-items:center;gap:10px;min-height:52px;padding:8px 13px;border:1px solid var(--line,#DDD6C6);border-radius:10px;background:var(--card,#fff);color:inherit;font:inherit;cursor:pointer;text-align:start;width:100%}' +
    '.cbsi .cbsi-ch b{font-weight:700}.cbsi .cbsi-ch span{color:var(--muted,var(--grey,#5E594D));font-size:13px}' +
    '.cbsi-or{display:flex;align-items:center;gap:10px;margin:6px 0;font-size:13px;color:var(--muted,var(--grey,#5E594D))}.cbsi-or:before,.cbsi-or:after{content:"";flex:1;border-top:1px solid var(--line,#DDD6C6)}' +
    '.cbsi-soonrow .cbsi-pv{background:var(--card,#fff);color:var(--ink,#1D1B16);border-color:var(--line,#DDD6C6)}' +
    '.cbsi .cbsi-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:space-between}';
  var cssDone = false;
  function addCss() {
    if (cssDone || !doc) return;
    cssDone = true;
    var node = doc.createElement('style');
    node.setAttribute('data-cbsi', '1');
    node.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(node);
  }

  /** the sign-in method buttons, and under them the "More ways to sign in" row (not on the till or a shop's own window) */
  function methodSlotsHtml(machine, context, state) {
    var slots = machine
      .methods()
      .map(function (item) {
        return (
          '<button data-cbsid="SCR054-B01" type="button" class="cbsi-m" data-cbsi="method" data-method="' +
          item +
          '" data-testid="signin-' +
          item +
          '">' +
          esc(METHODS[item].label) +
          '</button>'
        );
      })
      .join('');
    /* the "More ways to sign in" row is drawn ONCE, by paint() through signinDoor (10 Dec: it was drawn here too, twice on the card) */
    return slots;
  }
  /** a click on a provider door: the browser goes to the provider's own sign-in address (nothing is sent from here) */
  function openProvider(context, node) {
    var address = providerStart(context, node.getAttribute('data-provider'));
    if (address && root.location) root.location.assign(address);
  }
  /** the accounts a correct secret (or a provider ticket) opens, one button each, and the way back */
  function chooseHtml(state, words, refusal) {
    var btn = function (item, index) {
      return '<button data-cbsid="SCR054-B03" type="button" class="cbsi-ch" data-cbsi="choose" data-i="' + index + '" data-testid="signin-choice"><b>' + esc(item.name || item.id) + '</b><span>' + esc((words.kinds[item.kind] || item.kind || '') + (item.shop ? ' ' + words.at + ' ' + item.shop : '')) + '</span></button>';
    };
    return '<h2>' + esc(words.which) + '</h2>' + refusal + state.choices.map(btn).join('') + '<button data-cbsid="SCR054-B04" type="button" class="cbsi-ln" data-cbsi="back" data-testid="signin-back">' + esc(words.back) + '</button>';
  }
  /** the provider door of the sign-in window: { top: live provider buttons then "or", more: the greyed doors } — none where the host says providers: false (leaving the page would lose what it holds), for the till, a shop's customer, or a person who already holds a provider ticket */
  function signinDoor(m, c, state) {
    var plain = c.providers === false || state.connect || c.need === 'customer' || c.surface === 'till' || c.surface === 'shop';
    return plain ? { top: '', more: '' } : soonParts('signin', m.methods(), state.live);
  }
  function paint(host, m, c) {
    var S = m.state(),
      W = m.words,
      h = '';
    var why = S.why ? '<p class="cbsi-why" role="alert" data-testid="signin-why">' + esc(S.why) + '</p>' : '';
    var busy = S.busy ? ' disabled' : '';
    if (S.at === 'out') {
      var slots = methodSlotsHtml(m, c, S);
      var door = signinDoor(m, c, S);
      h =
        '<h2>' +
        esc(W.title) +
        '</h2>' +
        why +
        connect.banner(m, S) +
        door.top +
        '<label>' +
        esc(W.id) +
        '<input data-cbsid="SCR054-I01" name="id" data-testid="signin-id" type="text" inputmode="email" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" value="' +
        esc(S.typed) +
        '"></label>' +
        '<button data-cbsid="SCR054-B02" type="submit" class="cbsi-go" data-testid="signin-go"' +
        busy +
        '>' +
        esc(S.busy ? W.working : W.go) +
        '</button>' +
        slots +
        door.more +
        connect.registerLink(c, W, S);
    } else if (S.at === 'choose') {
      h = chooseHtml(S, W, why);
    } else if (S.at === 'credential') {
      var local = !!S.local,
        pin = local;
      /* a LOCAL credential is named for what it is (the counter PIN); its one other way on is the line, offered only when there is one */
      h =
        '<h2>' +
        esc(W.title) +
        '</h2>' +
        (S.said ? '<p class="cbsi-said" data-testid="signin-said">' + esc(S.said) + '</p>' : '') +
        connect.banner(m, S) +
        why +
        '<label>' +
        esc(local ? W.localPin : W.secret) +
        /* UI element SGN-secret · path CBSignin.mount@<host page>›sign-in window›credential: the ONE masked box (testid kept: signin-code) */
        '<input data-cbsid="SCR054-I02" name="cred" data-el="CBSignin.secret@signin-ui.js›credential" data-testid="' +
        (pin ? 'signin-pin' : 'signin-code') +
        '" type="password" inputmode="numeric"' +
        (pin ? ' pattern="[0-9]*" maxlength="4"' : ' maxlength="64"') +
        ' autocomplete="one-time-code" enterkeyhint="go"></label>' +
        '<button data-cbsid="SCR054-B05" type="submit" class="cbsi-go" data-testid="signin-verify"' +
        busy +
        '>' +
        esc(S.busy ? W.working : W.verify) +
        '</button>' +
        '<div class="cbsi-row">' +
        (local ? '' : '<button data-cbsid="SCR054-B06" type="button" class="cbsi-ln" data-cbsi="again" data-testid="signin-again">' + esc(W.again) + '</button>') +
        (local && m.online() ? '<button data-cbsid="SCR054-B07" type="button" class="cbsi-ln" data-cbsi="line" data-testid="signin-line">' + esc(W.line) + '</button>' : '') +
        '<button data-cbsid="SCR054-B08" type="button" class="cbsi-ln" data-cbsi="back" data-testid="signin-back">' +
        esc(W.back) +
        '</button></div>' +
        (S.connect ? connect.registerButton(W) : '');
    } else if (S.at === 'setpin') {
      var lp = !!S.localPin;
      h =
        '<h2>' +
        esc(lp ? W.localPin : W.setTitle) +
        '</h2><p class="cbsi-said">' +
        esc(lp ? W.localWhy : W.setWhy) +
        '</p>' +
        why +
        '<label>' +
        esc(W.pin1) +
        '<input data-cbsid="SCR054-I03" name="pin1" data-testid="signin-pin1" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="new-password"></label>' +
        '<label>' +
        esc(W.pin2) +
        '<input data-cbsid="SCR054-I04" name="pin2" data-testid="signin-pin2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="new-password" enterkeyhint="done"></label>' +
        '<button data-cbsid="SCR054-B09" type="submit" class="cbsi-go" data-testid="signin-pinsave"' +
        busy +
        '>' +
        esc(S.busy ? W.working : W.save) +
        '</button>' +
        (lp ? '<button data-cbsid="SCR054-B10" type="button" class="cbsi-ln" data-cbsi="later" data-testid="signin-later">' + esc(W.later) + '</button>' : '');
    } else if (S.at === 'in') {
      h = why + '<p class="cbsi-in" data-testid="signin-in">' + esc(S.said) + '</p>'; /* why: a refused connect (the shop does not accept that provider) says so here, through the same element */
    }
    var nestedKeep = null;
    try {
      var ae = doc.activeElement;
      if (ae && host.contains(ae) && ae.name) nestedKeep = { name: ae.name, v: ae.value };
    } catch (_) { /* best effort: failing here changes nothing the user sees */ }
    host.innerHTML = '<div class="cbsi" data-testid="signin-window" data-at="' + esc(S.at) + '"><form novalidate autocomplete="on">' + h + '</form></div>';
    var first = host.querySelector('input');
    if (nestedKeep) {
      var same = host.querySelector('input[name="' + nestedKeep.name + '"]');
      if (same) {
        same.value = nestedKeep.v;
        try {
          same.focus({ preventScroll: true });
        } catch (_) { /* cosmetic (focus/scroll): nothing to recover */ }
      }
    } else if (first && S.at !== 'out') {
      try {
        first.focus({ preventScroll: true });
      } catch (_) { /* cosmetic (focus/scroll): nothing to recover */ }
    }
  }

  /* R45 (WALK-REG 2026-10-16): a register door on THIS page (settings.html#/new from settings.html) only moved the hash — the page had
   already chosen sign-in, so the form never came until a reload. Same page, other hash → load it afresh; another page → the plain link. */
  function goRegister(e, link) {
    try {
      var to = new URL(link.href, root.location.href),
        here = root.location;
      if (to.origin !== here.origin || to.pathname !== here.pathname) return;
      e.preventDefault();
      here.href = to.href;
      here.reload();
    } catch (err) {
      if (root.cbQuiet) root.cbQuiet('signin:register', err);
    }
  }
  /**
   * mount(host, contract) — the window, painted into `host`; the machine behind it is CBSignin.machine(contract).
   */
  function mount(host, c) {
    if (!host || !doc) return null;
    c = c || {};
    addCss();
    var m = machine(c, c.io);
    var off = m.onChange(function () {
      paint(host, m, c);
    });
    function onSubmit(e) {
      if (!host.contains(e.target)) return;
      e.preventDefault();
      var S = m.state(),
        f = e.target;
      if (S.busy) return;
      if (S.at === 'out') {
        m.typed(f.id ? f.id.value : '');
        m.go();
      } else if (S.at === 'credential') m.verify(f.cred ? f.cred.value : '');
      else if (S.at === 'setpin') m.setPin(f.pin1 ? f.pin1.value : '', f.pin2 ? f.pin2.value : '');
    }
    function onClick(e) {
      var node = e.target && e.target.closest ? e.target.closest('[data-cbsi]') : null;
      if (!node || !host.contains(node)) return;
      var k = node.getAttribute('data-cbsi');
      if (k === 'choose') m.choose(Number(node.getAttribute('data-i')));
      else if (k === 'again') m.again();
      else if (k === 'back') m.back();
      else if (k === 'line') m.line();
      else if (k === 'later') m.later();
      else if (k === 'method' && typeof c.onMethod === 'function') c.onMethod(node.getAttribute('data-method'));
      else if (k === 'provider') openProvider(c, node);
      else if (k === 'register') goRegister(e, node);
      else if (k === 'register-provider') connect.goRegister(m, c);
    }
    function onInput(e) {
      if (host.contains(e.target) && e.target.name === 'id') m.typed(e.target.value);
    }
    doc.addEventListener('submit', onSubmit);
    doc.addEventListener('click', onClick);
    doc.addEventListener('input', onInput);
    paint(host, m, c);
    providerApi.ask(m, c, unwrap);
    providerApi.arrive(m, c);
    return {
      destroy: function () {
        m.close();
        off();
        doc.removeEventListener('submit', onSubmit);
        doc.removeEventListener('click', onClick);
        doc.removeEventListener('input', onInput);
        host.innerHTML = '';
      },
      state: function () {
        return m.state();
      },
      machine: m
    };
  }

  /* ⭐ ONE GLOBAL — the engine's, widened: mount and what mount is made of (for tests and the lab), never a second CBSignin */
  E.mount = mount;
  E.machine = machine;
  E.sessionOf = sessionOf;
  /* STD2: the ONE writer of the apps' session (cb_sess, with `duty`) — settings.html's New shop keeps it here too.
   ⚠️ NOT E.keep: E is the ENGINE (engine/signin.js), whose keep(surface, answer) the counter calls; assigning over it broke every till
   sign-in (14 Oct, till-pin and 10 more walks). [[feedback-namespace-after-assignment]] */
  E.keepSession = keep;
  E.takeLanded = providerApi.take;
  E.jwtClaims = jwtClaims;
  E.transport = httpPost; /* the default transport, for a host that wraps it (the till: "offline" said in words first) */
  E.METHODS = METHODS;
  E.soonRow = soonRow;
  E.soonParts = soonParts;
  E.providerStart = providerStart;
  E.WORDS = WORDS;
  if (typeof module !== 'undefined' && module.exports) module.exports = E;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
