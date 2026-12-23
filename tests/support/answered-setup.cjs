'use strict';
/**
 * tests/support/answered-setup.cjs — W-28: a stand-in shop has ANSWERED its country setup the way its pack asks it, so the books can switch on.
 * One place for every in-memory stand-in that switches a shop on (the contract run's AU and AE shops, the manual rig's shop; and since India's pack 1.1.4 asks the filing period, the default India stand-in of tests/support/books-memory.cjs too).
 * Tax is registered; each required ask takes the pack's first takeable option. `fakeDb.govRow = null` afterwards puts the held-answer reads back to "none held".
 */
module.exports = function answerSetup(fakeDb, country) {
  const pack = require('../../lib/regulation').packFor(country);
  const asked = {};
  for (const ask of require('../../lib/country-asks').asksOf(pack)) if (ask.required) asked[ask.key] = ask.key === 'basis' && ask.options[0].value === 'accrual' ? 'accrual' : (ask.options.find((option) => !option.coming) || ask.options[0]).value; /* the tax basis is ACCRUAL (a pack that offers its own words, NZ invoice, answers its first takeable option, NZ-BASIS-ASK) (what these tests were written on); cash is chosen explicitly */
  fakeDb.govRow = { fy_start_month: country === 'AU' ? 7 : country === 'IN' ? null : 1, /* India: the pack's own April start stands */ tax_registration: { registered: true, asked }, setup_source: {}, country_setup_at: new Date() };
  const schema = require('../../lib/schema');
  if (!schema.hasColumn.answered) { /* the stand-in has no information_schema: while a setup is answered the governance columns exist (the profile reads them only then) */
    const real = schema.hasColumn;
    schema.hasColumn = Object.assign(async (table, column) => (fakeDb.govRow && table === 'entity_governance' ? true : real(table, column)), { answered: true });
  }
  require('../../lib/country-setup')._reset();
};
