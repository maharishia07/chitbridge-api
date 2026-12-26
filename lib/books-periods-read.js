'use strict';
// CALLED BY routes/books.js (GET /periods) · lib/books-period-end-route.js
// @stage-note [BOOKS · PERIOD] the months of the books and what each may do, read once for both pages that list them
// CARD  14-accounting/README
/**
 * lib/books-periods-read.js - the months of the books with their lock advice. Moved out of GET /periods so the Period end read asks the same readers in the same way.
 * OWNS      read (month rows · counts per month · tax periods of every year · lock trail) · advise (the server's one lock rule over them)
 * FLOW      books on ──▶ read ──▶ advise ──▶ lib/books-month-advice.periodAdvice (the rule) ──▶ GET /periods · GET /period-end
 * OWNER     cb-accounting
 * RISK      money (a read)
 */
const Store = require('./books-store');

/** the reads, on the caller's handle: → { rows, figures, setting, taxStates, trail } */
async function read(handle, entity, yearAsked) {
  const rows = await Store.periods(handle, entity, null),
    setting = await require('./books').settingOf(handle, entity);
  const figures = await Store.periodFigures(handle, entity, null); /* every year: the books start and the lock line are read across years, whatever year the page asks */
  const taxStates = await require('./books-period').returnStatesFor(handle, entity, setting, rows);
  return { rows, figures, setting, taxStates, trail: await Store.lockTrail(handle, entity, yearAsked) };
}

/** what each month may do, pure: `seat` = { owner, why } → { dated, taxPeriods, shopDay, lockLine, beginDay, advised } */
function advise(parts, seat) {
  const { rows, figures, setting, taxStates, trail } = parts,
    engines = require('./books-engines'),
    advice = require('./books-month-advice'),
    start = require('./books-start');
  /* the dates as dates ('YYYY-MM-DD'), never a Date through JSON — that is the day before, east of UTC */
  const dated = rows.map((item) => Object.assign({}, item, { start_date: engines.ymd(item.start_date), end_date: engines.ymd(item.end_date) }));
  /* ACC-204: the tax periods of every year the rows hold, each with its form, so a month's lock advice names the period it ends in */
  const taxPeriods = [].concat(...Array.from(taxStates.values()).map((state) => state.periods.map((item) => Object.assign({ form: state.form }, item))));
  /* M157: entries + sales per month, and what each month may do (the server's one rule — periodAdvice) */
  const shopDay = require('./books-hooks').dayOf(require('./shop-clock').now(), setting),
    lockLine = advice.booksLockLine(dated, figures),
    beginDay = start.floorOf(start.startDay(setting, lockLine.books_start), setting); /* MOVEIN-PAST-YEAR-1: the live floor; PATTERN-A: the ONE books' start (lib/books-start) marks the months before it */
  const advised = advice.seatAnswer(advice.periodAdvice(dated, figures, shopDay, taxPeriods, trail, beginDay), seat); /* GREY-AU: Lock / Open again are the owner's: any other seat is told so, in its words */
  return { dated, taxPeriods, shopDay, lockLine, beginDay, advised };
}

module.exports = { read, advise };
