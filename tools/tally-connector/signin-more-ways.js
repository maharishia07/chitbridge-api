/* signin-more-ways.js — OTHER WAYS TO SIGN IN: the provider doors (Google, Microsoft) of the one sign-in window.
 * OWNS      the connect-or-register step (P1b: connect = { said, steps, banner, registerButton, registerLink, goRegister } — the provider-ticket steps of the machine and the buttons of that screen) ·
 *           the words a provider sign-in or connect says (words.sso · words.connect), what the provider's redirect left in the address (take), the "More ways to sign in" row
 *           (soonRow), the address that sends the browser to the provider (start) and the api's list of ready providers (ask); arrive() hands a landed code or refusal to the window's machine
 * CALLED BY app/signin-ui.js (reads CBSignin.provider once, at load; absent → console.warn SIGNIN_PROVIDER_MODULE_MISSING and no provider door is drawn) · settings.html reads take() through CBSignin.takeLanded
 * FLOW      load (this file, AFTER /engine/signin.js and BEFORE /app/signin-ui.js) ──▶ CBSignin.provider = { connect, words, take, soonRow, soonParts, liveKeys, isKey, start, ask, arrive }
 * CARD      18-identity-sign-in-and-access/sign-in
 * ID        CMP071
 * OWNER     cb-security
 * RISK      security
 * Twin: a byte copy lives in the api kit (tools/tally-connector/signin-more-ways.js, scripts/vendor-till.cjs); the web file is the master.
 */
(function (root) {
  'use strict';
  var engine = root.CBSignin;
  if (!engine || typeof engine.who !== 'function') throw new Error('CBSignin provider needs /engine/signin.js loaded first');

  var WORDS = {
    /* connect (the #c= word after a signed-in person linked a provider): what Settings says */
    connect: {
      linked: 'Connected. You can now sign in with it.',
      LINK_EXISTS: 'That account is already connected here.',
      SIGNIN_PROVIDER_NOT_ACCEPTED: 'This business does not accept that way to sign in.',
      SIGNIN_REFUSED: 'That could not be connected to your account.',
      SIGNIN_UNAVAILABLE: 'Connecting could not finish. Try again in a moment.',
      LINK_CONFIRM_FAILED: 'That connection could not be confirmed. Start again from Settings.',
      SSO_HANDOFF: 'That took too long. Start again.',
      fallback: 'That did not finish. Nothing was connected.'
    },
    /* P1b: the connect-or-register screen (the SAME sentences for everyone: nothing here says whether an account holds the e-mail) */
    step: {
      connect: 'Enter your ChitBridge code or PIN to connect {label}, or register a new business.',
      noShop: 'No shop is linked to this account yet. Register your business, or ask your shop owner to add you.',
      registerNew: 'Register a new business',
      registering: 'Signing up with {label}. Choose your User ID, confirm your e-mail with the code we send, then set a PIN.',
      connected: '{label} is connected. You can sign in with it next time.',
      notConnected: 'You are signed in, but {label} could not be connected. You can add it later under Settings.',
      or: 'or',
      newHere: 'New here? Start your business'
    },
    /* SSO-1129 P1a: what a provider sign-in that did not finish says (the api's #e= codes and the hand-off's refusals); the fall-back is always the code */
    sso: {
      SSO_STATE: 'That sign-in took too long or was already used. Start again.',
      SSO_MIXUP: 'That sign-in came from a different provider than you started with. Start again.',
      SSO_TOKEN: 'The provider answer could not be trusted, so nobody was signed in. Use your code instead.',
      SSO_CANCELLED: 'You stopped the sign-in at the provider.',
      PROVIDER_OFF: 'That sign-in is not switched on here. Use your code instead.',
      NO_DEVICE: 'This browser could not be recognised. Reload the page and try again.',
      BAD_NEXT: 'That sign-in could not return to this page. Use your code instead.',
      SSO_HANDOFF: 'That sign-in already finished or took too long. Start again.',
      SSO_NOT_LINKED: 'No account here is connected to that sign-in. Sign in with your mobile number or e-mail and the code we send you, then connect it under Settings.',
      SSO_EMAIL_UNVERIFIED: 'The provider has not confirmed that e-mail address, so nobody was signed in. Use your code instead.',
      SSO_MANY: 'That sign-in is connected to more than one account. Use your mobile number or e-mail and the code we send you.',
      SIGNIN_PROVIDER_NOT_ACCEPTED: 'This business does not accept that way to sign in. Use your code instead.',
      SIGNIN_UNAVAILABLE: 'Sign-in could not finish. Start again from the sign-in page.',
      SIGNIN_REFUSED: 'Sign-in failed. Check your details or ask for a new code.',
      DEVICE_MISMATCH: 'This browser said two different things. Reload the page and try again.',
      fallback: 'That sign-in did not finish. Use your mobile number or e-mail and the code we send you.'
    }
  };

  /**
   * ⭐ P1a — WHAT THE PROVIDER'S REDIRECT LEFT IN THE ADDRESS, TAKEN OUT AT ONCE. The api sends the browser back to /app.html#h=<one-time code> (or #e=<CODE>).
   * A fragment never goes to a server, but it stays in the address bar and the history: it is read here, ONCE, at load, and the address is replaced (never a session in a
   * URL: the code is swapped for the session by a POST body, and a spent or expired code is refused). Only this page's own address is read.
   */
  var LANDED = (function () {
    try {
      var where = root.location;
      if (!where || !/(^\/$|\/app\.html$)/.test(where.pathname || '')) return null;
      var found = /^#(h|e|c|k)=([A-Za-z0-9_%.-]{1,200})$/.exec(where.hash || '');
      if (!found) return null;
      if (root.history && typeof root.history.replaceState === 'function') root.history.replaceState(null, '', where.pathname + where.search);
      return { kind: found[1], value: decodeURIComponent(found[2]) };
    } catch (failure) {
      if (typeof root.cbQuiet === 'function') root.cbQuiet('signin: the provider landing in the address could not be read, no provider result is shown', failure);
      return null;
    }
  })();

  /**
   * H1 (critic 21 Nov): the ONE consumer of what the provider's redirect left. A page that has its own sign-in screen (app.html) calls this at boot, before it picks #/login:
   * it returns { kind: 'h'|'e'|'c'|'k', value } ONCE (then null) and the address is already cleared. 'h' = a one-time code to swap (machine.providerHandoff), 'e' = a refusal word, 'c' = the result of connecting, 'k' = a one-time confirm code the signed-in session spends (POST /provider/link/finish).
   */
  function take() {
    var landed = LANDED;
    LANDED = null;
    return landed;
  }

  /**
   * ⭐ SSO-1129 — THE "BEING SWITCHED ON" ROW (Athi 21 Nov: "SSO is integrated but not visible at registration / sign-in"). The api has the provider start and
   * callback (SEC-112 P0, GET /api/signin/provider/:key/start|callback) but NOT yet the door that turns the callback's one-time code into a session
   * (P1a route 4) nor register-through-provider (P1b), so a live "Continue with Google" would have ended in a dead page. P1a now ships route 4 and the api lists a provider with live:true only when it is configured AND the door is
   * built: such a provider is a real button at SIGN-IN (ask → setLive); every other one, and every provider at registration (P1b), is
   * SHOWN, greyed, with its sentence (grey-what-is-not-ready): Google and Microsoft only — Apple, SSO and passkey are not built and stay hidden.
   * A host that switches a slot on (methods.google + onMethod) gets the real button instead; this row skips that provider. Back office and the
   * customer app stay delinked: the row is drawn for a person's sign-in or registration, never for the till or a shop's customer.
   * soonRow(intent, skip, live, addCss) → html. intent 'signin' | 'register'. One component: the registration form calls the same function.
   * P1a: a provider the api's GET /api/signin/providers lists with live:true (config present AND the hand-off door built) is a real button at sign-in; every other one stays grey.
   */
  var SOON = {
    signin: { google: ['Continue with Google', 'Google sign-in is being switched on.'], microsoft: ['Continue with Microsoft', 'Microsoft sign-in is being switched on.'] },
    register: { google: ['Sign up with Google', 'Google sign-up is being switched on.'], microsoft: ['Sign up with Microsoft', 'Microsoft sign-up is being switched on.'] }
  };
  var SOON_ID = { signin: { google: 'SCR054-B11', microsoft: 'SCR054-B12' }, register: { google: 'SCR053-B03', microsoft: 'SCR053-B04' } };
  /** the divider between the provider door(s) and the e-mail / mobile form (the leaders: the provider first, then "or") */
  function orRow(kind) {
    return '<p class="cbsi-or" role="separator" data-testid="' + kind + '-or"><span>' + WORDS.step.or + '</span></p>';
  }
  /** soonParts(intent, skip, live, addCss) → { top, more }: top = the LIVE provider buttons then the "or" divider (draw above the form); more = the greyed doors folded into one line (draw below). One component for sign-in and registration. */
  function soonParts(intent, skip, live, addCss) {
    var kind = SOON[intent] ? intent : 'signin';
    addCss(); /* the registration page draws this without ever mounting the window */
    var skipped = skip || [];
    var real = [], grey = [];
    Object.keys(SOON[kind])
      .filter(function (key) {
        return skipped.indexOf(key) < 0;
      })
      .forEach(function (key) {
        var words = SOON[kind][key];
        if ((live || []).indexOf(key) >= 0)
          real.push('<button data-cbsid="' + SOON_ID[kind][key] + '" type="button" class="cbsi-m cbsi-pv" data-cbsi="provider" data-provider="' + key + '" data-testid="' + (kind === 'register' ? 'register-' : 'signin-') + key + '">' + words[0] + '</button>');
        else
          grey.push(
            '<button data-cbsid="' + SOON_ID[kind][key] + '" type="button" class="cbsi-m cbsi-soon" disabled aria-disabled="true" data-testid="' + kind + '-' + key + '-soon" title="' + words[1] + '">' +
              words[0] + '</button><p class="cbsi-said" data-testid="' + kind + '-' + key + '-why">' + words[1] + '</p>'
          );
      });
    /* 1129 (390x844 scrolled 36 px): the greyed doors fold into ONE line, as the leaders do (More ways to sign in); a live provider stays a visible button */
    var more = grey.length ? '<details class="cbsi-more" data-testid="' + kind + '-more"><summary>More ways to ' + (kind === 'register' ? 'sign up' : 'sign in') + '</summary>' + grey.join('') + '</details>' : '';
    return {
      top: real.length ? '<div class="cbsi-soonrow" data-testid="' + kind + '-sso-live">' + real.join('') + '</div>' + orRow(kind) : '',
      more: more ? '<div class="cbsi-soonrow" data-testid="' + kind + '-sso-soon">' + more + '</div>' : ''
    };
  }
  /** the whole row in one string (a host that keeps the old single slot); the page layout uses soonParts */
  function soonRow(intent, skip, live, addCss) {
    var parts = soonParts(intent, skip, live, addCss);
    return parts.top + parts.more;
  }
  /** is this a provider the sign-in window offers (google, microsoft)? */
  function isKey(key) {
    return !!SOON.signin[key];
  }

  /** the api address that sends this browser to the provider (a top-level visit; the device id rides in the address because a visit has no header) */
  function start(context, key, dev) {
    return dev && isKey(key) ? (context.apiBase || '') + '/api/signin/provider/' + encodeURIComponent(key) + '/start?device_id=' + encodeURIComponent(dev) : '';
  }
  /** the providers the api says are ready: person windows only (never the till or a shop's customer; a host with its own transport keeps its own rules) */
  function askProviders(machine, context, unwrap) {
    if (context.need === 'customer' || context.surface === 'till' || context.surface === 'shop' || context.io || typeof root.fetch !== 'function') return;
    try {
      root
        .fetch((context.apiBase || '') + '/api/signin/providers', { cache: 'no-store' })
        .then(function (reply) { return reply.json(); })
        .then(function (j) { machine.setLive(unwrap(j).providers); })
        .catch(function (err) { if (root.cbQuiet) root.cbQuiet('signin:providers', err); });
    } catch (failure) {
      /* the list failing leaves every provider greyed, as before */
      if (typeof root.cbQuiet === 'function') root.cbQuiet('signin: the provider list could not be asked, every provider stays greyed', failure);
    }
  }
  /** mount found something the provider's redirect left: a one-time code is swapped, a refusal word is said, a connect result is kept for Settings */
  function arrive(machine, context) {
    var landed = context.need !== 'customer' && context.surface !== 'till' && context.surface !== 'shop' && !context.io ? LANDED : null;
    if (!landed) return;
    LANDED = null;
    if (landed.kind === 'h') machine.providerHandoff(landed.value);
    else if (landed.kind === 'e') machine.refuse(machine.words.sso[landed.value] || machine.words.sso.fallback);
    else LANDED = landed; /* a connect result belongs to Settings, not to a sign-in window */
  }

  /** the api's list of ready provider keys, for a page that has no sign-in window (the registration form): cb(keys) once; an answer that is not well formed is no key */
  function liveKeys(apiBase, cb) {
    if (typeof root.fetch !== 'function') return;
    root.fetch((apiBase || '') + '/api/signin/providers', { cache: 'no-store' })
      .then(function (reply) { return reply.json(); })
      .then(function (j) {
        var body = j && j.body ? j.body : j;
        cb(((body && body.providers) || []).filter(function (item) { return item && item.live === true && isKey(item.key); }).map(function (item) { return item.key; }));
      })
      .catch(function (err) { if (root.cbQuiet) root.cbQuiet('signin:providers', err); });
  }
  /* ── P1b · THE CONNECT-OR-REGISTER STEP: a person who came back from a provider and is not linked yet (moved here from signin-ui.js, which keeps the window itself) ───────────────────────── */
  /** a sentence of the connect-or-register screen with {label} filled in */
  function stepSaid(words, name, label) {
    return String((words.step && words.step[name]) || '').replace('{label}', label || 'that account');
  }
  /** the api's list of ready providers → the keys whose button is live (a list that is not well formed switches nothing on) */
  function stepLive(env, list) {
    var keys = (Array.isArray(list) ? list : [])
      .filter(function (item) { return item && item.live === true && typeof item.key === 'string' && isKey(item.key); })
      .map(function (item) { return item.key; });
    return env.set({ live: keys });
  }
  /** true when the provider's answer is "choose which of your accounts": several identities are linked to the one ticket */
  function isChoice(reply, answer) {
    return reply.status === 409 && answer.code === 'CHOOSE_IDENTITY' && !!answer.ticket && Array.isArray(answer.choices) && answer.choices.length > 0;
  }
  /** a proven answer (handoff or choose) becomes the session; a refusal is said in words; `again` (the chooser) also drops the held ticket and returns to the first step */
  function stepProved(env, reply, answer, again) {
    var words = env.W;
    if (env.verifyRefused(reply, answer, env.c)) return env.set(Object.assign({ busy: false, why: words.sso[answer.code] || answer.detail || answer.message || words.sso.fallback }, again || {}));
    var session = env.sessionOf(answer);
    env.S.answer = answer;
    if (again) env.S.provTicket = null;
    if (answer.requires_pin_setup === true && env.S.connect) stepSpend(env, session);
    if (answer.requires_pin_setup === true) return env.set({ busy: false, at: 'setpin', localPin: false, token: answer.token, session: session, said: words.setWhy });
    return env.signedIn(session, answer);
  }
  /** P1b: the person is NOT linked (or the provider did not confirm the e-mail): nothing is matched on the provider's word. The ordinary sign-in follows (a code is mailed to the hint, blind, as the box always does)
   *  and the account it proves spends the ticket (stepSpend, in signedIn). The one screen says the same words whether or not an account holds that e-mail. */
  function stepConnect(env, answer) {
    var hint = answer.hint || {};
    env.set({ busy: false, at: 'out', why: '', typed: String(hint.email || ''), connect: { ticket: String(answer.ticket), provider: String(answer.provider || ''), label: String(answer.label || answer.provider || ''), hint: hint, suggestions: answer.suggestions || [] } });
    return hint.email && env.ask ? env.ask(String(hint.email)) : env.S;
  }
  /** the page came back from the provider with a one-time code: swap it for the session (the SAME answer as a code sign-in), or say in words why not */
  function stepHandoff(env, code) {
    if (env.S.at !== 'out' || !code) return Promise.resolve(env.S);
    env.set({ busy: true, why: '' });
    return env.post('/api/signin/provider/handoff', { code: String(code) }).then(function (reply) {
      var answer = reply.body || {};
      if (reply.status === 200 && answer.step === 'connect' && answer.ticket) return stepConnect(env, answer);
      if (isChoice(reply, answer)) return env.set({ busy: false, at: 'choose', choices: answer.choices, provTicket: String(answer.ticket), said: '' });
      return stepProved(env, reply, answer, null);
    });
  }
  /** the chooser's pick when the choices came from a provider ticket: POST /provider/choose, answered as a code sign-in is */
  function stepChoose(env, id) {
    env.set({ busy: true, why: '' });
    return env.post('/api/signin/provider/choose', { ticket: env.S.provTicket, id: String(id) }).then(function (reply) {
      return stepProved(env, reply, reply.body || {}, { at: 'out', provTicket: null });
    });
  }
  /** the proof is done and the session is open: the ticket (if the person came through a provider) is spent for THIS account; the screen says what happened */
  function stepSpend(env, session, done) {
    var held = env.S.connect;
    if (!held) return Promise.resolve('');
    if (typeof done === 'function') return stepSpend(env, session).then(function (said) { if (said) env.set({ said: said }); if (env.S.why) setTimeout(done, 3500); else done(); });
    env.S.connect = null;
    var said = function (name) { return stepSaid(env.W, name, held.label); };
    return env.post('/api/signin/provider/connect', { ticket: held.ticket }, session.token).then(
      function (reply) {
        if (reply.status >= 200 && reply.status < 300) return said('connected');
        /* a named refusal (the shop does not accept this provider) is said through the ONE refusal element (signin-why), the sentence the api sent first */
        var body = reply.body || {};
        if (body.code === 'SIGNIN_PROVIDER_NOT_ACCEPTED') env.set({ why: body.detail || body.message || env.W.sso.SIGNIN_PROVIDER_NOT_ACCEPTED });
        return said('notConnected');
      },
      function () { return said('notConnected'); }
    );
  }
  /** "Register a new business": the ticket and the hint go to the registration form (this tab only), which prefills from them */
  function stepRegister(env) {
    var held = env.S.connect;
    if (!held) return false;
    try {
      root.sessionStorage.setItem('cb_sso_reg', JSON.stringify(held));
    } catch (failure) {
      if (typeof root.cbQuiet === 'function') root.cbQuiet('signin: the provider ticket could not be kept for registration', failure);
      return false;
    }
    return true;
  }
  /** the provider steps of the machine over its own state and helpers (env = { S, set, post, c, W, signedIn, ask, sessionOf, verifyRefused }) */
  function steps(env) {
    return {
      setLive: function (list) { return stepLive(env, list); },
      providerHandoff: function (code) { return stepHandoff(env, code); },
      providerChoose: function (id) { return stepChoose(env, id); },
      spendTicket: function (session, done) { return stepSpend(env, session, done); },
      registerWithTicket: function () { return stepRegister(env); }
    };
  }
  /** P1b: the one connect-or-register sentence (the same for everyone), and, once a proof failed, the sentence that says an unknown account is given no shop */
  function banner(m, S) {
    if (!S.connect) return '';
    var words = m.words;
    return '<p class="cbsi-said" data-testid="signin-connect">' + esc(stepSaid(words, 'connect', S.connect.label)) + '</p>' + (S.why ? '<p class="cbsi-said" data-testid="signin-noshop">' + esc(words.step.noShop) + '</p>' : '');
  }
  /** P1b: "Register a new business" (the ticket goes to the registration form) */
  function registerButton(words) {
    return '<button data-cbsid="SCR054-B13" type="button" class="cbsi-ln" data-cbsi="register-provider" data-testid="signin-register-provider">' + esc(words.step.registerNew) + '</button>';
  }
  /** the way to registration: "Register a new business" (carries the provider ticket) or "New here? Start your business" (a link to the registration page) */
  function registerLink(c, words, state) {
    if (state.connect) return registerButton(words);
    return c.registerHref ? '<a class="cbsi-ln" data-cbsi="register" data-testid="signin-register" href="' + esc(c.registerHref) + '">' + esc(words.step.newHere || words.register) + '</a>' : '';
  }
  /** P1b: the provider ticket goes to the registration form (this tab), then the browser follows to registration */
  function goRegister(m, c) {
    if (!m.registerWithTicket()) return;
    try {
      var to = new URL(c.registerHref || '/settings.html#/new', root.location.href);
      root.location.href = to.href;
      if (to.pathname === root.location.pathname) root.location.reload();
    } catch (err) {
      if (root.cbQuiet) root.cbQuiet('signin:register', err);
    }
  }
  var connect = { said: stepSaid, steps: steps, banner: banner, registerButton: registerButton, registerLink: registerLink, goRegister: goRegister };

  engine.provider = { connect: connect, words: WORDS, take: take, soonRow: soonRow, soonParts: soonParts, liveKeys: liveKeys, isKey: isKey, start: start, ask: askProviders, arrive: arrive };
  if (typeof module !== 'undefined' && module.exports) module.exports = engine.provider;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
