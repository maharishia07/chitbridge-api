'use strict';
/**
 * lib/home-facts-todo.js — HOME'S ACCOUNTS CARD READS THE TO DO'S OWN ROWS (FW-06, walk 18 Dec 2026): Home can never say "nothing" while the To do lists a row.
 * OWNER     cb-reports
 * RISK      low (a state and a count; no money)
 * OWNS      cardWithTodo(ctx, settings, cheap) · todoLine(card, todoRows, lines, plural)
 * CALLED BY lib/home-facts.js accounts (the Accounts card of GET /api/facts/accounts) · tests/fw06-home-todo-rows.test.cjs
 * FLOW      the card's cheap state (books-needs cardState) + the To do's row list (books-todo rowsFor, ONE read) → books-needs withTodoRows → the state, the count (figures.todo_rows) and, when only To do rows ask, one line
 * CARD      28-platform-and-operations/home-facts
 * ⭐ One list, one answer: the digit on Home's Do first (todo_rows), the card's state and the To do page are the same rows; a counter still trading today (cash_bills_waiting) is no ask (books-needs nothingWaiting).
 */
/** the card's cheap state joined with the To do's own row list (ONE read) → { card, todoRows (null when not read) } */
async function cardWithTodo(ctx, settings, cheap) {
  const todoRows = cheap.nothing_waiting === null ? null : await require('./books-todo').rowsFor(ctx.entity, settings, require('./shop-clock').today(settings), ctx.req);
  return { card: require('./books-needs').withTodoRows(cheap, todoRows), todoRows };
}
/** the card's line when ONLY To do rows ask (no other line is red): their count; else nothing */
function todoLine(card, todoRows, lines, plural) {
  if (!todoRows || card.state !== 'needs_you' || lines.some((line) => line.tone === 'dn')) return [];
  return [{ text: plural(todoRows.length, 'thing') + ' on your To do', value: todoRows.length, tone: 'dn' }];
}
module.exports = { cardWithTodo, todoLine };
