'use strict';
/**
 * lib/leave.js — leave in whole minutes: the ONE balance, a request judged, who may decide (people; PAY-SUITE S13a). Pure: no database, no clock.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      DEFAULTS and typesOf(rows) the shop's leave types · balanceOf(entries, requests, asOf) THE ONE balance · accruedOf(rows) the accrued part of it · requestOf(body) · adjustmentOf(body) · isTypeKey(key) · typeChangeOf(body) → { value } or { refuse } · clashOf · shortOf · stateOn · mayDecideLeave(req) · isSelf · WORDS
 * CALLED BY lib/leave-store.js · routes/people-leave.js · tests/leave-balance.test.cjs
 * FLOW      body ──▶ requestOf ──▶ clashOf against the person's live requests ──▶ store ──▶ the owner decides ──▶ one leave_entry row ──▶ balanceOf (every screen, the payslip and the pay run read this one)
 * CARD      17-people-employees-hr-and-payroll/leave
 * ⭐ NO LAW HERE: no entitlement, no accrual fraction, no day length. Minutes are typed; the types are neutral names the shop may change. Country rows arrive with their pack.
 * ⭐ THE BALANCE IS A SUM OF ROWS, never stored. Approval writes the taken row effective on the APPROVAL day, so leave next month lowers the balance at once; the leave days themselves are on the request.
 */
const owner = require('./owner');
const { isDay } = require('./pay-details');
const { minutesTotal } = require('./attendance');

const DEFAULTS = [
  { type_key: 'annual', label: 'Annual leave', enabled: true, tracks_balance: true },
  { type_key: 'personal', label: 'Sick and carer leave', enabled: true, tracks_balance: true },
  { type_key: 'unpaid', label: 'Unpaid leave', enabled: true, tracks_balance: false }
];
const TYPE_KEY = /^[a-z][a-z0-9_]{1,30}$/;
const LABEL = /^[\p{L}\p{N} .,'&()/-]{1,60}$/u;
const CLIENT_REF = /^[A-Za-z0-9_-]{8,64}$/;
const MINUTES_A_DAY = 1440;
const MAX_DAYS = 366;
const MAX_ADJUST = 1000000; /* minutes: about eight years of full-time work, a typing slip above it */
const MAX_NOTE = 200;
const LIVE = ['pending', 'approved'];

const WORDS = {
  PAYROLL_SUITE_OFF: 'Payroll and leave are switched off for this shop.',
  LEAVE_UNAVAILABLE: 'Leave cannot be used yet. It will be available shortly.',
  LEAVE_SEAT: 'Only the owner can do that.',
  LEAVE_NOT_YOURS: 'You can see and ask for your own leave only.',
  LEAVE_SELF_APPROVE: 'You cannot decide or change your own leave.',
  LEAVE_TYPE_UNKNOWN: 'That leave type is not used in this shop.',
  LEAVE_OVERLAP: 'There is already leave asked for or approved on those days.',
  LEAVE_ALREADY_DECIDED: 'That request has already been dealt with. Open it again to see how.',
  LEAVE_STILL_WAITING: 'That request is still waiting. Approve it or decline it instead.',
  LEAVE_BALANCE_SHORT: 'There is not enough leave left. Approve it anyway only if you accept a balance below zero.',
  LEAVE_ADJUST_REPEAT: 'That change was already saved.',
  LEAVE_REF_USED: 'That reference was used for another change. Nothing was saved.'
};
const refuse = (detail) => ({ refuse: { status: 400, code: 'LEAVE_INPUT_INVALID', detail } });
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const strange = (body, allowed) => Object.keys(body).some((key) => !allowed.includes(key));
const isNote = (text) => typeof text === 'string' && text.trim().length > 0 && text.trim().length <= MAX_NOTE && !text.includes('\0'); /* the database cannot keep a NUL */
/** the days a request covers, both ends counted */
const daysIn = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000) + 1;

/** the shop's leave types: every default with the shop's own change laid over it, then the types the shop added */
function typesOf(rows) {
  const own = new Map((rows || []).map((row) => [row.type_key, { type_key: row.type_key, label: row.label, enabled: row.enabled, tracks_balance: row.tracks_balance }]));
  const added = [...own.values()].filter((row) => !DEFAULTS.some((base) => base.type_key === row.type_key));
  return DEFAULTS.map((base) => own.get(base.type_key) || { ...base }).concat(added);
}

/** can this be a leave type's key? small letters, digits and _ */
const isTypeKey = (key) => typeof key === 'string' && TYPE_KEY.test(key);

/** a type change → { value } or { refuse }: a label, in use or not, keeps a balance or not */
function typeChangeOf(body) {
  if (!isObject(body) || !Object.keys(body).length || strange(body, ['label', 'enabled', 'tracks_balance'])) return refuse('Change the name, whether it is in use, or whether it keeps a balance. Nothing else can be changed on a leave type.');
  if (body.label !== undefined && !(typeof body.label === 'string' && LABEL.test(body.label.trim()))) return refuse('The name is 1 to 60 letters, digits or common marks.');
  if ([body.enabled, body.tracks_balance].some((flag) => flag !== undefined && typeof flag !== 'boolean')) return refuse('In use, and keeps a balance, are each yes or no.');
  return { value: { ...body, ...(body.label === undefined ? {} : { label: body.label.trim() }) } };
}

/** a request body → { value: { person_id?, type_key, from_day, to_day, minutes } } or { refuse } */
function requestOf(body) {
  if (!isObject(body) || strange(body, ['person_id', 'type_key', 'from_day', 'to_day', 'minutes'])) return refuse('Send the leave type, the first and last day, and the minutes.');
  if (typeof body.type_key !== 'string') return refuse('Say which leave it is.');
  if (!isDay(body.from_day) || !isDay(body.to_day)) return refuse('Say the first and the last day, written like 2026-03-15.');
  const days = daysIn(body.from_day, body.to_day);
  if (days < 1) return refuse('The last day is on or after the first day.');
  if (days > MAX_DAYS) return refuse('Ask for at most a year at a time.');
  if (!Number.isSafeInteger(body.minutes) || body.minutes < 1 || body.minutes > days * MINUTES_A_DAY) return refuse('Leave is whole minutes, more than nothing and no longer than the days asked for.');
  return { value: { person_id: body.person_id, type_key: body.type_key, from_day: body.from_day, to_day: body.to_day, minutes: body.minutes } };
}

/** an adjustment body (an opening balance or a correction) → { value } or { refuse } */
function adjustmentOf(body) {
  if (!isObject(body) || strange(body, ['person_id', 'type_key', 'minutes', 'effective_on', 'note', 'client_ref'])) return refuse('Send the person, the leave type, the minutes, the day, a note and a reference.');
  if (typeof body.person_id !== 'string' || typeof body.type_key !== 'string') return refuse('Say whose leave and which type.');
  if (!Number.isSafeInteger(body.minutes) || body.minutes === 0 || Math.abs(body.minutes) > MAX_ADJUST) return refuse('The change is whole minutes, more or less than nothing.');
  if (!isDay(body.effective_on)) return refuse('Say the day it counts from, written like 2026-03-15.');
  if (!isNote(body.note)) return refuse('Say why, in a few words.');
  if (typeof body.client_ref !== 'string' || !CLIENT_REF.test(body.client_ref)) return refuse('Send a reference of 8 to 64 letters and digits, so the same change is never saved twice.');
  return { value: { person_id: body.person_id, type_key: body.type_key, minutes: body.minutes, effective_on: body.effective_on, note: body.note.trim(), client_ref: body.client_ref } };
}

/** the accrued minutes of one person and type: the accrual rows added. ⭐ The accrual slice changes ONLY this (rows with a basis are rounded once over the year, a reversed run left out); nothing else may add accrual rows. */
const accruedOf = (rows) => minutesTotal(rows.map((row) => row.minutes));

/** THE ONE BALANCE of one person and type on a day → { minutes, pending_minutes, after_pending }: the rows effective by then, and what is still waiting for a yes */
function balanceOf(entries, requests, asOf) {
  const counted = entries.filter((row) => row.effective_on <= asOf);
  const minutes = accruedOf(counted.filter((row) => row.kind === 'accrual')) + minutesTotal(counted.filter((row) => row.kind !== 'accrual').map((row) => row.minutes));
  const pending = minutesTotal(requests.filter((item) => item.state === 'pending').map((item) => item.minutes));
  return { minutes, pending_minutes: pending, after_pending: minutes - pending };
}

/** would approving this request take a type that keeps a balance below zero? */
const shortOf = (type, balance, request) => type.tracks_balance && balance.minutes - request.minutes < 0;
/** does it touch a day of the person's leave that is waiting or approved? */
const clashOf = (requests, asked) => requests.some((item) => LIVE.includes(item.state) && item.from_day <= asked.to_day && asked.from_day <= item.to_day);
/** the state a screen shows: approved leave whose last day has passed is taken (worked out, never written) */
const stateOn = (request, today) => (request.state === 'approved' && request.to_day < today ? 'taken' : request.state);

/** ⭐ the ONE gate of every decision, adjustment and type change: the owner. Not payDetailsGate: that admits every manager who can edit, and an approver is named, never a side effect of a seat. */
const mayDecideLeave = (req) => owner.isOwner(req);
/** is this person the one signed in? Asked of the person whose leave it is, never of who typed the request */
const isSelf = (personId, signedInId) => String(personId).toLowerCase() === String(signedInId).toLowerCase();

module.exports = { DEFAULTS, WORDS, refuse, typesOf, isTypeKey, typeChangeOf, requestOf, adjustmentOf, accruedOf, balanceOf, shortOf, clashOf, stateOn, mayDecideLeave, isSelf, isNote };
