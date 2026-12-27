'use strict';
// OWNS      ADOPTERS: the one declaration of who may mark what (MARK-AND-QUERY section 3): per adopter its subject, vocabulary, who sets / reads / replies, and its change detector · checkAdopters(registry, schema) the CI check · adopterOf(key)
// CALLED BY lib/review-mark.js · lib/mark-policies.js · routes/marks.js · routes/books.js (marksFor on the day book and the ledger) · tests/mark-offline.test.cjs (checks 1 and 7)
// FLOW      declaration (here) → adopterOf(key) → the core reads it; the CI check refuses an entry that cannot work (no detector, a word mapped to no class, an empty `set`, a table or column the schema does not know)
// CARD      capability/MARK-AND-QUERY-CAPABILITY
/**
 * ⚠️ A REVIEWED FILE, not data: the policies are access control (SEC-117). Adding an adopter is one entry here and its labels in the locale files; the core (lib/review-mark.js, migration b868, web cap-mark.js) never changes.
 *
 * subject     { table, id, id_type?, label[], date? }     the record being marked: its table, its id column, the columns that name it for a person, and (for the period count) the date column
 * vocabulary  { <kind>: { class, label, note } }  the adopter's words, each mapped to ONE neutral class (clear | open | hold | reject | removed); note: none | optional | required
 * set / read / reply   policy forms (lib/mark-policies.js): who may add a mark, who may read it, who may answer in the thread
 * change      { how: seal | version | successor, ... }  EXACTLY ONE detector; "none" is not a form
 *               successor: { column, who, at, label } the insert-only subject is reversed by a later row whose `column` names it; who/when = that row's `who` and `at`
 *               version:   { columns[] }              a version or revision column (or a list)
 *               seal:      { fields[] }               canon.seal over the listed fields
 * setKind    { <kind>: { forms[], needs?: { latest: <class>, from: 'other_business' }, words } }  OPTIONAL per-word policy: a word listed here is written under ITS forms INSTEAD of `set` (so `set` stays for the other words), only while the subject's latest mark has class `needs.latest` and was made by a different business than the writer (`from`); `words` is the refusal sentence. The core reads only these generic keys (FIN-126 b+c).
 * vocabulary words may carry `counts_as_checked: false`: a clear word that does NOT count in the "checked n of m" figure (the core's coverage reads only this flag).
 * words      { set, reply, closed, notFound }   the sentences a refusal says in this adopter's own words (the core holds none of them)
 * visible_to_readers 'at_once'   a value, so a hidden-until-released adopter is config, not code
 * allow_removed, bulk  booleans
 */
const CLASSES = ['clear', 'open', 'hold', 'reject', 'removed'];
const NOTES = ['none', 'optional', 'required'];
const HOWS = ['seal', 'version', 'successor'];
const IDENT = /^[a-z_][a-z0-9_]*$/;

/**
 * SUBJECTS: the ONE list of what can be marked or flagged (private bookmarks and notes, critic 9a26ad3c #7). An adopter's `subject` points at one entry here; lib/private-flag.js takes its subjects (posting, client, account) from here.
 * An account line (code@period end) is flagged for the P&L's Explain. Slice B adds period, chit and bank line once each has a stored key. The client subject is a business seen by its firm: its own row in identities.
 */
const SUBJECTS = {
  posting: { table: 'journal_entry', id: 'entry_id', id_type: 'uuid', label: ['entry_no', 'posting_date'], date: 'posting_date' },
  client: { table: 'identities', id: 'identity_id', id_type: 'uuid', label: ['display_name'] },
  /* an account line of a client's profit and loss, explained for ONE period: the id is '<account code>@<period end day>' (Explain on a flagged change, ASA 520); no new table, no migration (private_flag.subject_kind has no enumerated CHECK) */
  account: { table: 'ledger_account', id: 'code', id_type: 'text', label: ['name'] }
};
/** the subject kinds a private flag may name (v1): the keys of SUBJECTS */
const subjectKinds = () => Object.keys(SUBJECTS);

const ADOPTERS = {
  'acc.audit': {
    subject: SUBJECTS.posting,
    vocabulary: {
      checked: { class: 'clear', label: 'Checked', note: 'none' },
      query: { class: 'open', label: 'Query', note: 'required' },
      on_hold: { class: 'hold', label: 'On hold', note: 'optional' },
      removed: { class: 'removed', label: 'Mark removed', note: 'optional' },
      /* FIN-126 (DECISIONS 2026-11-16): the owner's override of a hold the auditor raised: ends the hold (class clear) with a required reason, never counts as Checked, and waits for the auditor (accept = Checked, raise again = On hold or Query) */
      overridden: { class: 'clear', label: 'Overridden', note: 'required', counts_as_checked: false }
    },
    set: ['grant:auditor'],
    /* A HOLD IS ADVISORY (no route blocks a posting on class hold): the override changes the flag and the record, never money. Owner only, on the self door; only a hold raised by ANOTHER business (the raiser releases his own). */
    setKind: {
      overridden: { forms: ['level:owner'], needs: { latest: 'hold', from: 'other_business' }, words: 'You can override a hold the auditor put on this entry, and only while it is on hold. Say why.' }
    },
    read: ['subject'],
    reply: ['level:owner', 'grant:adviser', 'grant:auditor'],
    change: { how: 'successor', column: 'reverses_entry_id', who: 'created_by', at: 'created_at', label: 'entry_no' },
    words: {
      set: 'Only the auditor can mark an entry. You can read the marks and answer a query.',
      reply: 'Only the owner, the adviser and the auditor take part in a query.',
      closed: 'This query is closed. The auditor can open it again by marking the entry.',
      notFound: 'We could not find that entry in these books.'
    },
    visible_to_readers: 'at_once',
    allow_removed: true,
    bulk: false
  },
  /* W-42 (2 Dec 2026): the OWNER's word "I hold the supplier's tax invoice" on a claimed purchase, kept as who + when (review_mark: by_name, at). Read person-free by books-evidence (the BAS banner, the Day book chip, the To do share ONE flag);
     the owner on the self door; the owner's own in-house accountant (FW4-01) and, since 27 Dec (Athi: "outside accountant can confirm it, with their name"), a firm's person who posts in these books, both only through the answer door: never an auditor, a proposing seat or a key. cb-security reviewed (SEC-117). The mark exempts nothing but the "no tax invoice" flag; it is the owner's word, nothing proves the paper. */
  'acc.tax_invoice': {
    subject: SUBJECTS.posting,
    vocabulary: {
      held: { class: 'clear', label: 'Tax invoice held', note: 'none' },
      removed: { class: 'removed', label: 'Word taken back', note: 'optional' }
    },
    set: ['level:owner', 'answer:accountant', 'answer:adviser'],
    read: ['subject'],
    reply: ['level:owner'],
    change: { how: 'successor', column: 'reverses_entry_id', who: 'created_by', at: 'created_at', label: 'entry_no' },
    words: {
      set: 'Only the owner can mark this entry. The shop\'s own accountant, or the outside accountant who posts in these books, says it when answering a bank line or confirming a purchase.',
      reply: 'There is nothing to answer here.',
      closed: 'This is closed.',
      notFound: 'We could not find that entry in these books.'
    },
    visible_to_readers: 'at_once',
    allow_removed: true,
    bulk: false
  }
};

const adopterOf = (key) => (Object.prototype.hasOwnProperty.call(ADOPTERS, key) ? ADOPTERS[key] : null);
const keys = () => Object.keys(ADOPTERS);

/** the vocabulary as the web reads it: [{ kind, label, class, note }] */
const vocabularyOf = (adopter) => Object.entries(adopter.vocabulary).filter(([kind, word]) => (word.class !== 'removed' || adopter.allow_removed) && !(adopter.setKind || {})[kind]).map(([kind, word]) => ({ kind, label: word.label, class: word.class, note: word.note }));

/** the columns the detector reads on the subject table (checked to exist) */
function detectorColumns(change) {
  if (change.how === 'successor') return [change.column, change.who, change.at, change.label].filter(Boolean);
  if (change.how === 'version') return change.columns || [];
  if (change.how === 'seal') return change.fields || [];
  return [];
}

/** the forms lib/mark-policies.js can answer today: an adopter naming any other fails the check rather than failing open */
const KNOWN_FORM = /^(subject|level:(owner|editor)|answer:(accountant|adviser)|grant:(auditor|adviser))$/;

/** the faults of an adopter's subject: a plain table and id, a label that names a column */
function subjectFaults(subject, said) {
  for (const part of ['table', 'id']) if (!IDENT.test(subject[part] || '')) said('subject.' + part + ' is missing or not a plain name');
  if (!Array.isArray(subject.label) || !subject.label.length) said('subject.label names no column');
}
/** the faults of an adopter's vocabulary: every word maps to a class, says its note, has a label; "removed" only when allowed */
function vocabularyFaults(adopter, said) {
  const vocab = adopter.vocabulary || {};
  if (!Object.keys(vocab).length) said('no vocabulary');
  for (const [kind, word] of Object.entries(vocab)) {
    if (!CLASSES.includes(word.class)) said('the word ' + kind + ' is mapped to no class');
    if (!NOTES.includes(word.note)) said('the word ' + kind + ' says nothing about its note');
    if (!word.label) said('the word ' + kind + ' has no label');
    if (word.class === 'removed' && !adopter.allow_removed) said('the word ' + kind + ' is "removed" but allow_removed is not set');
  }
}
/** the faults of the policy lanes: each names a policy form something answers */
function laneFaults(adopter, said) {
  for (const lane of ['set', 'read', 'reply']) {
    const forms = adopter[lane];
    if (!Array.isArray(forms) || !forms.length) said('`' + lane + '` names no policy');
    else forms.filter((form) => !KNOWN_FORM.test(form)).forEach((form) => said('`' + lane + '` names a policy nothing answers: ' + form));
  }
}
/** the faults of the per-word policies: a word the vocabulary knows, forms something answers, a known precondition, a refusal sentence */
function setKindFaults(adopter, said) {
  for (const [kind, rule] of Object.entries(adopter.setKind || {})) {
    if (!(adopter.vocabulary || {})[kind]) said('setKind names a word the vocabulary does not have: ' + kind);
    ruleFaults(kind, rule, said);
  }
}
/** the faults of ONE per-word rule: forms something answers, a known precondition, a refusal sentence */
function ruleFaults(kind, rule, said) {
  const forms = Array.isArray(rule.forms) ? rule.forms : [];
  if (!forms.length) said('setKind.' + kind + ' names no policy');
  forms.filter((form) => !KNOWN_FORM.test(form)).forEach((form) => said('setKind.' + kind + ' names a policy nothing answers: ' + form));
  const needs = rule.needs;
  if (needs && !(CLASSES.includes(needs.latest) && needs.from === 'other_business')) said('setKind.' + kind + '.needs is not { latest: <class>, from: other_business }');
  if (!rule.words) said('setKind.' + kind + '.words is missing');
}
/** the faults of the change detector: one known form, naming plain columns */
function changeFaults(change, said) {
  if (!HOWS.includes(change.how)) return said('no change detector (seal, version or successor; "none" is not a form)');
  const needed = detectorColumns(change);
  if (!needed.length) said('the ' + change.how + ' detector names no column');
  for (const column of needed) if (!IDENT.test(column)) said('detector column is not a plain name: ' + column);
}
/** the faults against the live schema: the subject table and every column the adopter reads must exist */
async function schemaFaults(subject, change, schema, said) {
  if (!(IDENT.test(subject.table || '') && schema)) return;
  if (!(await schema.hasTable(subject.table))) return said('subject.table ' + subject.table + ' is not a table the schema knows');
  const cols = [subject.id, ...(subject.label || []), subject.date, ...detectorColumns(change)].filter(Boolean);
  for (const column of cols) if (!(await schema.hasColumn(subject.table, column))) said('column ' + subject.table + '.' + column + ' does not exist');
}
/**
 * checkAdopters(registry, schema) → the list of faults ([] = honest). schema = { hasTable(name), hasColumn(table, column) } (lib/schema); the CI test passes a stub or the real one.
 * Faults: no detector or two · a vocabulary word mapped to no class · an empty `set` · a policy form nobody answers · a subject table or column the schema does not know · an identifier that is not plain.
 */
async function checkAdopters(registry, schema) {
  const faults = [];
  for (const [key, adopter] of Object.entries(registry)) {
    const said = (what) => faults.push(key + ': ' + what);
    if (!/^[a-z]+\.[a-z_]+$/.test(key)) said('the key is not area.name');
    const subject = adopter.subject || {};
    const change = adopter.change || {};
    subjectFaults(subject, said);
    vocabularyFaults(adopter, said);
    laneFaults(adopter, said);
    setKindFaults(adopter, said);
    changeFaults(change, said);
    for (const word of ['set', 'reply', 'closed', 'notFound']) if (!(adopter.words || {})[word]) said('words.' + word + ' is missing');
    if (adopter.visible_to_readers !== 'at_once') said('visible_to_readers has no value this build answers');
    await schemaFaults(subject, change, schema, said);
  }
  return faults;
}

module.exports = { ADOPTERS, SUBJECTS, subjectKinds, CLASSES, adopterOf, keys, vocabularyOf, detectorColumns, checkAdopters, KNOWN_FORM };
