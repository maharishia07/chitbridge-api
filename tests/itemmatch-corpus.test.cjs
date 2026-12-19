#!/usr/bin/env node
// @type: unit
/**
 * tests/itemmatch-corpus.test.cjs — CAT-75: the itemmatch tolerance, tested per product family on a CORPUS.
 *
 * DECIDED 2026-11-06 (the owner's rule): keep the per-word tolerance as a shipped rule and test it on a corpus per family.
 * Each family has a small catalogue, pairs that MUST resolve to a named item (spelling, plural, spacing, synonym) and
 * pairs that must NOT resolve (a different product that looks alike). The expectations were written by hand from the
 * rule (lib/itemmatch.js stage 4: tolerance per WORD, a swapped word is never a typo), then compared with the function.
 *
 * `ask` pairs (CAT-261, decided by the owner): a number, strength, unit, size or grade code must match EXACTLY, typo
 * tolerance is for words only. A near-miss on such a token is never picked: the matcher answers ambiguous with the
 * candidate list for the person to choose.
 *
 * RUN       node tests/itemmatch-corpus.test.cjs
 * MUTATION  ITEMMATCH_MODULE=<path> points the test at another copy (tests/itemmatch-corpus-mutation.test.cjs)
 */
'use strict';
const path = require('path');
const im = require(process.env.ITEMMATCH_MODULE || path.join(__dirname, '..', 'lib', 'itemmatch.js'));

const mk = (name, syn = [], variant = null) => ({ name, variant, synonyms: syn.map(im.norm) });
const cat = (items) => {
  const variantsOf = {};
  for (const it of items) if (it.variant) (variantsOf[im.norm(it.name)] = variantsOf[im.norm(it.name)] || new Set()).add(it.variant);
  return { items, variantsOf };
};

/** outcome(r) — what the shop is told: a clean item, a flagged variant, a picker, or nothing. */
function outcome(r) {
  if (r.item && !r.variant_unspecified) return 'item:' + r.item.name + (r.item.variant ? ' ' + r.item.variant : '');
  if (r.variant_unspecified) return 'flagged';
  return r.ambiguous ? 'ambiguous' : 'unmatched';
}

const FAMILIES = {
  filters: {
    cat: cat([mk('Oil filter'), mk('Air filter'), mk('Fuel filter'), mk('AC filter')]),
    yes: [['oil filtr', 'Oil filter'], ['oil fillter', 'Oil filter'], ['air fliter', 'Air filter'], ['fuel filtre', 'Fuel filter'], ['oil-filter', 'Oil filter'], ['oil filters', 'Oil filter'], ['AC filtr', 'AC filter']],
    no: [['cabin filter'], ['fuel pump'], ['spark plug']],
    narrow: { cat: cat([mk('Oil filter'), mk('Air filter'), mk('Fuel filter')]), no: [['ac filter']] }
  },
  grocery: {
    cat: cat([mk('Tomato'), mk('Basmati rice'), mk('Toor dal'), mk('Urad dal'), mk('Sugar', ['cheeni']), mk('Orange', [], 'grade 1'), mk('Orange', [], 'grade 2'), mk('Milk 1l'), mk('Biscuit 10s'), mk('Rice 5kg')]),
    yes: [['tomatto', 'Tomato'], ['tomatoes', 'Tomato'], ['basmathi rice', 'Basmati rice'], ['toor daal', 'Toor dal'], ['suger', 'Sugar'], ['cheeni', 'Sugar'], ['orange grade 2', 'Orange grade 2'], ['milk 1 ltr', 'Milk 1l'], ['milk 1 litre', 'Milk 1l'], ['biscuit x10', 'Biscuit 10s'], ['biscuit 10 s', 'Biscuit 10s'], ['rice 5 kilo', 'Rice 5kg'], ['rice 5 kgs', 'Rice 5kg']],
    ask: [['milk 2 ltr', ['Milk 1l']], ['rice 50 kilo', ['Rice 5kg']]],
    no: [['moong dal'], ['salt'], ['orange'], ['orange grade 3']]
  },
  pharma: {
    cat: cat([mk('Paracetamol 500mg'), mk('Paracetamol 650mg', ['dolo 650']), mk('Amoxicillin 250mg'), mk('Cetirizine 10mg'), mk('Metformin 500mg'), mk('Vitamin C'), mk('Folic 1000')]),
    yes: [['paracetamol 500 mg', 'Paracetamol 500mg'], ['paracetmol 500mg', 'Paracetamol 500mg'], ['amoxicilin 250mg', 'Amoxicillin 250mg'], ['cetrizine 10mg', 'Cetirizine 10mg'], ['metphormin 500mg', 'Metformin 500mg'], ['dolo 650', 'Paracetamol 650mg'], ['paracetamol 500 mgs', 'Paracetamol 500mg']],
    no: [['cetirizine 5mg'], ['diclofenac 50mg'], ['paracetamol 0.5g'], ['paracetamol 5000'], ['metformin 50']],
    never: [['paracetamol 500', 'Paracetamol 650mg'], ['paracetamol 650', 'Paracetamol 500mg'], ['paracetamol 650mg', 'Paracetamol 500mg'], ['metformin 500mg', 'Paracetamol 500mg']],
    ask: [
      ['paracetamol 600mg', ['Paracetamol 500mg', 'Paracetamol 650mg']],
      ['amoxicillin 500mg', ['Amoxicillin 250mg']],
      ['vitamin cc', ['Vitamin C']],
      ['folic 10000', ['Folic 1000']]
    ]
  },
  stationery: {
    cat: cat([mk('A4 paper 75gsm'), mk('Ball pen blue'), mk('Ball pen black'), mk('Gel pen'), mk('Notebook 200 pages'), mk('Pencil HB')]),
    yes: [['bal pen blue', 'Ball pen blue'], ['ballpen blue', 'Ball pen blue'], ['gel pens', 'Gel pen'], ['gel pn', 'Gel pen'], ['penzil hb', 'Pencil HB'], ['note book 200 pages', 'Notebook 200 pages'], ['a4 papper 75gsm', 'A4 paper 75gsm']],
    no: [['ball pen red'], ['stapler']],
    ask: [
      ['pencil 2b', ['Pencil HB']],
      ['pencil hbb', ['Pencil HB']],
      ['notebook 100 pages', ['Notebook 200 pages']]
    ]
  },
  textiles: {
    cat: cat([mk('Cotton shirt M'), mk('Cotton shirt L'), mk('Silk saree'), mk('Cotton saree'), mk('Denim jeans'), mk('Bed sheet'), mk('Cotton towel'), mk("Men's shirt"), mk('Linen shirt XL')]),
    yes: [['cotton sirt m', 'Cotton shirt M'], ['silk sari', 'Silk saree'], ['denim jeens', 'Denim jeans'], ['bedsheet', 'Bed sheet'], ['bed sheets', 'Bed sheet'], ['cotton towl', 'Cotton towel'], ['mens shirt', "Men's shirt"], ['mens shrt', "Men's shirt"]],
    no: [['silk shirt'], ['wool saree'], ['cotton shirt medium']],
    ask: [
      ['cotton shirt s', ['Cotton shirt M', 'Cotton shirt L']],
      ['cotton shirt xl', ['Cotton shirt M', 'Cotton shirt L']],
      ['linen shirt xll', ['Linen shirt XL']]
    ]
  }
};

let pass = 0, fail = 0;
const check = (ok, label, got) => {
  if (ok) pass++;
  else { fail++; console.error('  FAIL ' + label + '  got ' + got); }
};

for (const [fam, f] of Object.entries(FAMILIES)) {
  for (const [phrase, want] of f.yes) {
    const got = outcome(im.match(phrase, '', f.cat));
    check(got === 'item:' + want, fam + ' MUST match: "' + phrase + '" -> ' + want, got);
  }
  for (const [phrase] of f.no) {
    const got = outcome(im.match(phrase, '', f.cat));
    check(!got.startsWith('item:'), fam + ' must NOT match: "' + phrase + '"', got);
  }
  if (f.narrow) for (const [phrase] of f.narrow.no) {
    const got = outcome(im.match(phrase, '', f.narrow.cat));
    check(!got.startsWith('item:'), fam + ' must NOT match (narrow catalogue): "' + phrase + '"', got);
  }
  for (const [phrase, wrong] of f.never || []) {
    const got = outcome(im.match(phrase, '', f.cat));
    check(got !== 'item:' + wrong, fam + ' must NEVER be ' + wrong + ': "' + phrase + '"', got);
  }
  for (const [phrase, names] of f.ask || []) {
    const r = im.match(phrase, '', f.cat);
    const got = outcome(r);
    const shown = (r.candidates || []).map((c) => c.name + (c.variant ? ' ' + c.variant : '')).sort().join('|');
    check(got === 'ambiguous' && shown === [...names].sort().join('|'), fam + ' must ASK (never pick), candidates ' + names.join(' / ') + ': "' + phrase + '"', got + ' ' + shown);
  }
}

console.log(fail ? 'FAILED' : 'ok', '- ' + (pass + fail) + ' checks, ' + pass + ' passed');
process.exitCode = fail ? 1 : 0;
