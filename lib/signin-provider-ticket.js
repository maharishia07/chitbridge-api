// OWNER     cb-security
// RISK      security
// OWNS      the ticket of SEC-112 P1b: what a provider-proven person who is NOT (yet) one linked account holds for 15 minutes: open(held) → ticket · read it back · the user-id suggestions · the choice among several links
// FLOW      handoff (lib/signin-provider-door answered a step) ──▶ open(held, step) ──▶ ops.signin_pending 'ticket' ──▶ POST /provider/choose (take) or POST /provider/connect (take, with the session the person just proved)
// CALLED BY routes/signin-provider-handoff.js · routes/signin-provider-ticket.js · routes/signin-provider-connect.js
// CARD      18-identity-sign-in-and-access/sign-in
'use strict';
/**
 * lib/signin-provider-ticket.js — SEC-112 P1b (REQUIREMENT §5.6, P0-DESIGN routes 4-7). A ticket proves ONE thing: this browser (its device id) holds a provider identity whose token the api checked. It proves no account.
 * ⭐ NOTHING IS MATCHED ON THE PROVIDER'S WORD. A ticket opens no session and links nothing on its own: an account is proved by the ordinary code or PIN sign-in (which has its own locks, caps and blind answers), and only the session that
 *    proof opens may spend the ticket (routes/signin-provider-connect confirmTicket), on the same device, within minutes. The e-mail in the ticket is a HINT for the screen, never a key.
 * ⭐ SINGLE USE: take() deletes. A ticket is spent by the first choose or connect that reads it, whatever follows.
 * ⚠️ The ticket holds the checked claims only (no token, no secret); the reference is stored hashed (lib/signin-pending).
 */
const pending = require('./signin-pending');
const provider = require('./signin-provider');
const identityAuth = require('./identity-auth');
const signinLookup = require('./signin-lookup');
const mintuserid = require('./mintuserid');
const log = require('./logger');
const { query } = require('../db');

/** the claims a ticket keeps (the same fields the handoff row keeps) */
const claimsOf = (claims) => ({ issuer: claims.issuer, tenant: claims.tenant, subject: claims.subject, subject_alt: claims.subject_alt, email: claims.email, email_verified: claims.email_verified, org: claims.org, name: claims.name });

/** open(held, step) → the ticket reference; the row keeps the provider, device, the page to return to, the claims and (choose) the links */
async function open(held, step) {
  const ticket = provider.randomRef();
  await pending.put('ticket', ticket, { step, provider: held.provider, device_id: held.device_id, next: held.next, claims: claimsOf(held.claims || {}), links: step === 'choose' ? held.links : [] });
  return ticket;
}

/** take(ticket, device) → the ticket's payload, spent, when it is this device's; else null (a made-up, spent, expired or another device's ticket answer alike) */
async function take(ticket, device) {
  const held = await pending.take('ticket', String(ticket || ''));
  return held && device && held.device_id === device ? held : null;
}

/** up to three free user ids from the provider's e-mail (a SUGGESTION: nothing is written until the person confirms at registration; the same availability check the registration door uses) */
async function suggestions(claims) {
  if (!claims || !claims.email) return [];
  const isFree = async (candidate) => !(await signinLookup.candidates(query, 'handle', candidate)).length;
  try {
    return await mintuserid.suggestFromEmail(claims.email, '', isFree);
  } catch (failure) {
    log.warn('signin_provider', { why: 'user id suggestions not made: ' + String((failure && failure.code) || 'ERR') }); /* the screen still works: the person types one */
    return [];
  }
}

/** the body the page paints the one connect-or-register screen from: the person's OWN provider claims as a hint (never a key) and the suggested user ids */
async function connectBody(ticket, held) {
  const claims = held.claims || {};
  const row = provider.rowOf(held.provider) || {};
  return {
    step: 'connect',
    ticket,
    provider: held.provider,
    label: row.label || held.provider,
    hint: { email: claims.email || '', name: claims.name || '', verified: claims.email_verified === true },
    suggestions: await suggestions(claims)
  };
}

/** the accounts a several-links ticket may open, as the chooser words them → [{ id, kind, name, shop }] (only accounts this provider identity is already linked to) */
async function choicesOfLinks(links) {
  const rows = (await identityAuth.rowsOfCandidates(query, links.map((link) => link.identity_id))).filter(identityAuth.isAccount);
  return identityAuth.choicesOf(query, rows);
}

/** the link of the ticket whose chooser id is `id`, or null (an id that is not one of its own links is no choice) */
async function linkChosen(links, id) {
  for (const link of links) {
    const [row] = (await identityAuth.rowsOfCandidates(query, [link.identity_id])).filter(identityAuth.isAccount);
    const [choice] = row ? await identityAuth.choicesOf(query, [row]) : [];
    if (choice && String(choice.id) === String(id)) return link;
  }
  return null;
}

module.exports = { open, take, connectBody, choicesOfLinks, linkChosen, suggestions };
