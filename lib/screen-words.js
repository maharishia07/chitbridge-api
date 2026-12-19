/**
 * lib/screen-words.js — THE ONE DOOR A PACK'S WORDS PASS ON THEIR WAY TO A SCREEN (W-50, walk 5 Dec 2026: the NZ Rates line read "…found by search, NOT opened").
 * OWNER     cb-accounting
 * RISK      plain
 * OWNS      screenWord(text) · fxRuleOf(fx) · RESEARCH_MARKS
 * CALLED BY routes/books.js GET /fx-rates (the rule line above the rates) · tests/screen-words-w50.test.cjs (every pack's fx rule)
 * CARD      14-accounting/README
 * FLOW      a pack field → screenWord → the field, or null when it is a researcher's note about the source rather than a name for the owner
 * ⚠️ INTERIM. A research note belongs in its own pack field that no screen reads (official_name null + research_note): that is a pack rule change and waits for the owner's yes (PM/area-queue/books-tax.md).
 *   Until then a pack text that says what the researcher did or did not open never reaches a screen; the test runs every pack, so a new note of that kind fails CI.
 */
'use strict';
/** the phrases a research note carries and an owner-facing name never does */
const RESEARCH_MARKS = /\b(not opened|found by search|not read|unread|unverified|not yet read)\b/i;
/** the text for a screen, or null (the screen then says nothing) when it is a research note */
const screenWord = (text) => (text && !RESEARCH_MARKS.test(String(text)) ? String(text) : null);
/** the country pack's FX rule as the screen reads it: the standard, the tax-rate rule and the official source's name (null where the pack names none or only a research note) */
const fxRuleOf = (fx) => ({ standard: screenWord(fx.standard), tax_rate_rule: screenWord(fx.tax_rate_rule), official_name: screenWord(fx.official_name) });
module.exports = { screenWord, fxRuleOf, RESEARCH_MARKS };
