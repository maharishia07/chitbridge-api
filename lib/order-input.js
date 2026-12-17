// OWNS      what a catalogue receives, declared as a JSON Schema fragment: presets, resolve / forItem, bounds, validate, validateDocuments and mergePatch
// CALLED BY lib/form-handshake.js, routes/catalogue.js, routes/catalogue-face.js, routes/products.js, routes/relationships.js
// FLOW      item or catalogue declaration ──▶ resolve / forItem (preset or schema) ──▶ withBounds ──▶ validate(input) before a chit or enquiry is made
// CARD      06-catalogue-pim/catalogue-face
'use strict';
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
/**
 * order-input.js — WHAT A CATALOGUE RECEIVES, declared as a schema (SPEC-negotiation-position, revised).
 *
 * The business decides ONCE, at catalogue level, what data it accepts from the other side. That declaration is a
 * JSON Schema fragment — not an enum of widgets — so a new kind of input is a DATA change, not a release:
 *
 *     cart      { quantity }                          price comes from the catalogue
 *     qty       { quantity }                          price hidden; the shop quotes later
 *     range     { quantity, price: min..max }         the seller's band bounds the buyer
 *     choice    { quantity, price: enum[...] }        "range, but only these options" — no new code
 *     qtyprice  { quantity, price }                   unbounded; name your price
 *     enquiry   { message }                           no commerce at all
 *     form      { ...declared fields }                the catalogue IS a set of forms
 *
 * The preset is only a friendly LABEL over the schema, kept so the wizard reads in plain language.
 *
 * THE PIPELINE IS THE REAL SPLIT. The declaration decides which path a submission takes:
 *   commerce — resolve item → reprice against the catalogue → total → order chit   (cart/qty/range/choice/qtyprice)
 *   payload  — validate against the declared schema → carry the answers → chit     (enquiry/form)
 * A form has no price and no quantity, so on the commerce path it would (correctly) be rejected as unpriced. Same
 * rail, same chit, same governance and per-copy isolation — only the middle step differs.
 *
 * CATALOGUE decides the CONTRACT (what kind of data). Each ITEM carries its own VALUES inside it (its band, its
 * fields). An item may override the contract via RFC 7386 merge-patch — the same mechanism the catalogue already uses
 * for golden records — but that is opt-in: absent an item declaration, the catalogue's contract governs.
 *
 * ⚠️ VALIDATION SCOPE: `validate()` implements a deliberately small subset of JSON Schema 2020-12 (type · minimum ·
 * maximum · exclusiveMinimum · enum · maxLength · required · properties, additionalProperties closed). It is NOT a
 * conformant validator and must not be sold as one. The moment a declaration needs more than this subset, ADOPT ajv
 * rather than growing this file — that is a dependency decision for Athi, not a silent expansion here.
 
 * CALLED BY routes/catalogue-face.js, routes/catalogue.js, routes/products.js, scripts/powerplay-itr2.js, scripts/prototype-form16-to-itr2.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 */

const QUANTITY_SCHEMA = { type: 'number', exclusiveMinimum: 0, maximum: 100000 };

// Platform ceilings for carried documents. A catalogue may declare something SMALLER, never larger.
const DOC_MAX_COUNT = 5;
const DOC_MAX_BYTES = 6 * 1024 * 1024; // per file — same limit the existing attachments route enforces
const DOC_MAX_BYTES_SUBMISSION = 12 * 1024 * 1024; // per submission
const DOC_MIME_ALLOW = ['application/pdf', 'image/jpeg', 'image/png'];

// Reading a document into form fields. The VALUE patterns live here, keyed by a small vocabulary, so a declaration
// only ever names a label and a type — never a regex.
const SRC_MAX = 3; // sources per item
const SRC_FIELD_MAX = 40; // fields per source
const SRC_TYPES = ['number', 'string', 'code', 'year'];

// The presets. `pipeline` is the load-bearing field; `schema` is what the submission is checked against.
const PRESETS = {
  cart: { pipeline: 'commerce', showsPrice: true, negotiable: false, schema: { type: 'object', properties: { quantity: QUANTITY_SCHEMA }, required: ['quantity'] } },
  qty: { pipeline: 'commerce', showsPrice: false, negotiable: false, schema: { type: 'object', properties: { quantity: QUANTITY_SCHEMA }, required: ['quantity'] } },
  range: {
    pipeline: 'commerce',
    showsPrice: true,
    negotiable: true,
    schema: { type: 'object', properties: { quantity: QUANTITY_SCHEMA, price: { type: 'number', exclusiveMinimum: 0 } }, required: ['quantity', 'price'] }
  },
  choice: {
    pipeline: 'commerce',
    showsPrice: true,
    negotiable: true,
    schema: { type: 'object', properties: { quantity: QUANTITY_SCHEMA, price: { type: 'number', enum: [] } }, required: ['quantity', 'price'] }
  },
  qtyprice: {
    pipeline: 'commerce',
    showsPrice: false,
    negotiable: true,
    schema: { type: 'object', properties: { quantity: QUANTITY_SCHEMA, price: { type: 'number', exclusiveMinimum: 0 } }, required: ['quantity', 'price'] }
  },
  enquiry: {
    pipeline: 'payload',
    showsPrice: false,
    negotiable: false,
    schema: { type: 'object', properties: { message: { type: 'string', maxLength: 4000 } }, required: ['message'] }
  },
  form: { pipeline: 'payload', showsPrice: false, negotiable: false, schema: { type: 'object', properties: {} } }
};
// 'text' was the old name for an information-only catalogue; keep it working.
const ALIASES = { text: 'enquiry', information: 'enquiry' };

// T1.9 · resolve() used to hand out PRESETS[name].schema BY REFERENCE — the same object for every tenant in the
// process. Nothing mutated it, so it was latent rather than live, but one stray `oi.schema.properties.x = …` would
// have poisoned every tenant for the process lifetime. Freeze the source of truth AND return clones.
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.values(o).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
};
deepFreeze(PRESETS);

// ── RFC 7386 JSON Merge Patch — same semantics as the web catalogue-model.js mergePatch() ──
function mergePatch(target, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = target && typeof target === 'object' && !Array.isArray(target) ? { ...target } : {};
  for (const k of Object.keys(patch)) {
    if (patch[k] === null) delete out[k];
    else out[k] = mergePatch(out[k], patch[k]);
  }
  return out;
}

// ── T1.1 · KEYWORD WHITELIST — the declaration must not LIE about what it enforces ────────────────────────────────
// Review finding, and the worst of the batch: `resolve()` merge-patched a declared schema verbatim, so a catalogue
// owner writing {"type":"string","pattern":"^[0-9]{15}$"} for a GSTIN got a rule that LOOKED enforced and was not.
// That is worse than having no validator, because the owner stops checking. Only keywords `validate()` actually
// implements are allowed; anything else is REJECTED at declare time rather than silently ignored at run time.
const FIELD_KEYWORDS = ['type', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'enum', 'maxLength', 'description'];
const FIELD_TYPES = ['string', 'number', 'integer', 'boolean'];
const SCHEMA_KEYWORDS = ['type', 'properties', 'required'];

/**
 * Reject a declaration that uses anything we do not enforce. Returns [] when clean, else a list of reasons.
 * This is the honest alternative to growing the validator: when a real declaration needs `pattern` or `format` or
 * nested objects, ADOPT ajv — do not quietly widen this list.
 */
function declarationErrors(schema) {
  const errs = [];
  if (schema == null) return errs;
  if (typeof schema !== 'object' || Array.isArray(schema)) return ['schema must be an object'];
  for (const k of Object.keys(schema)) {
    if (!SCHEMA_KEYWORDS.includes(k)) errs.push(`schema keyword "${k}" is not supported (supported: ${SCHEMA_KEYWORDS.join(', ')})`);
  }
  if (schema.required != null && !Array.isArray(schema.required)) errs.push('"required" must be an array');
  const props = schema.properties;
  if (props != null) {
    if (typeof props !== 'object' || Array.isArray(props)) return errs.concat('"properties" must be an object');
    for (const [name, p] of Object.entries(props)) {
      if (p === null) continue; // a merge-patch tombstone is legitimate
      if (typeof p !== 'object' || Array.isArray(p)) {
        errs.push(`field "${name}" must be an object`);
        continue;
      }
      for (const k of Object.keys(p)) {
        if (!FIELD_KEYWORDS.includes(k))
          errs.push(`field "${name}": keyword "${k}" is declared but NOT enforced — remove it or use one of: ${FIELD_KEYWORDS.join(', ')}`);
      }
      if (p.type != null && !FIELD_TYPES.includes(p.type))
        errs.push(`field "${name}": type "${p.type}" is not supported (supported: ${FIELD_TYPES.join(', ')})`);
      if (p.type == null) errs.push(`field "${name}": a "type" is required — an untyped field cannot be validated`);
      if (p.enum != null && (!Array.isArray(p.enum) || p.enum.length === 0)) errs.push(`field "${name}": "enum" must be a non-empty array`);
    }
  }
  for (const r of Array.isArray(schema.required) ? schema.required : []) {
    if (!props || !Object.prototype.hasOwnProperty.call(props, r)) errs.push(`"${r}" is required but not declared in properties`);
  }
  return errs;
}

/**
 * Resolve a face's stored declaration into {preset, pipeline, schema, showsPrice, negotiable, documents, errors}.
 * Unknown preset → cart. A declaration whose schema uses unsupported keywords is REPORTED in `errors` and the
 * preset's own schema governs — fail CLOSED to something known rather than honour a rule we cannot keep.
 */
function resolve(stored) {
  const rawDeclaration = stored && typeof stored === 'object' ? stored : {};
  const name = ALIASES[rawDeclaration.preset] || rawDeclaration.preset;
  const base = PRESETS[name] || PRESETS.cart;
  const preset = PRESETS[name] ? name : 'cart';
  // A declared schema OVERRIDES the preset's (merge-patch), so a form catalogue names its own fields while still
  // reading as a friendly preset in the UI.
  const errors = declarationErrors(rawDeclaration.schema);
  let schema = rawDeclaration.schema && errors.length === 0 ? mergePatch(base.schema, rawDeclaration.schema) : clone(base.schema);
  // Deleting a property with a merge-patch tombstone must also drop it from `required` — otherwise the merged schema
  // demands a field it no longer declares, which is exactly what declarationErrors() rejects. Found by the T3.1 test.
  if (schema && Array.isArray(schema.required)) {
    const props = schema.properties || {};
    const kept = schema.required.filter((item) => Object.prototype.hasOwnProperty.call(props, item));
    if (kept.length !== schema.required.length) schema = { ...schema, required: kept };
  }
  // DOCUMENTS the catalogue accepts alongside the answers (SPEC-document-carrying). Absent → none accepted, so no
  // existing storefront changes behaviour. Caps are clamped here: a declaration can only ever be MORE restrictive
  // than the platform ceiling, never less.
  const documents = rawDeclaration.documents
    ? {
        max: Math.max(1, Math.min(DOC_MAX_COUNT, Number(rawDeclaration.documents.max) || 1)),
        accept:
          Array.isArray(rawDeclaration.documents.accept) && rawDeclaration.documents.accept.length
            ? rawDeclaration.documents.accept.filter((item) => DOC_MIME_ALLOW.includes(item))
            : DOC_MIME_ALLOW.slice(),
        required: !!rawDeclaration.documents.required,
        label: rawDeclaration.documents.label ? String(rawDeclaration.documents.label).slice(0, 120) : 'Supporting document'
      }
    : null;
  // SOURCES a document can be READ from (the handshake, wired to the storefront). Deliberately LABEL-ANCHORED, not
  // regex: a catalogue owner declares the text that precedes a value and its TYPE, and the reader builds the pattern
  // from an escaped literal. Accepting raw regex from a declaration would let a shop ship catastrophic backtracking
  // to its own customers' browsers, and would be impossible to review. Bounded in count and length for the same reason.
  const sources = Array.isArray(rawDeclaration.sources)
    ? rawDeclaration.sources
        .slice(0, SRC_MAX)
        .map((item) => ({
          key: String((item && item.key) || 'source').slice(0, 40),
          label: String((item && item.label) || 'Document').slice(0, 120),
          accept: (Array.isArray(item && item.accept) ? item.accept : ['application/pdf']).filter((entry) => DOC_MIME_ALLOW.includes(entry)),
          fields: (Array.isArray(item && item.fields) ? item.fields.slice(0, SRC_FIELD_MAX) : [])
            .map((entry) => ({
              field: String((entry && entry.field) || '').slice(0, 60),
              after: String((entry && entry.after) || '').slice(0, 120), // the literal label that precedes the value
              type: SRC_TYPES.includes(entry && entry.type) ? entry.type : 'string',
              to: String((entry && entry.to) || (entry && entry.field) || '').slice(0, 60) // which FORM field it lands on
            }))
            .filter((entry) => entry.field && entry.after && entry.to)
        }))
        .filter((item) => item.fields.length)
    : null;
  return {
    preset,
    pipeline: rawDeclaration.pipeline === 'payload' || rawDeclaration.pipeline === 'commerce' ? rawDeclaration.pipeline : base.pipeline,
    showsPrice: base.showsPrice,
    negotiable: base.negotiable,
    schema,
    documents,
    sources,
    errors,
    _raw: { preset: rawDeclaration.preset, pipeline: rawDeclaration.pipeline, schema: rawDeclaration.schema, documents: rawDeclaration.documents }
  };
}

/**
 * An ITEM may override the catalogue's contract. Opt-in: no item declaration → the catalogue governs.
 *
 * T1.2 · carries `documents` through. It used to rebuild only {preset, pipeline, schema}, so ANY item declaration —
 *        even one naming only fields — nulled the catalogue's document rule, turning a REQUIRED proof into an optional
 *        one while the client still rendered a mandatory upload the server then refused.
 * T3.1 · merges over the RAW declaration, not the already-merged result. Merge-patch is not idempotent over a merged
 *        document: re-merging resurrected fields the catalogue had deleted with a `null` tombstone, along with their
 *        `required` entries.
 */
function forItem(catalogueInput, itemDecl) {
  if (!itemDecl || typeof itemDecl !== 'object') return catalogueInput;
  const rawBase = (catalogueInput && catalogueInput._raw) || {};
  // T3.2 · an item may NOT change the pipeline. The route branches on the SHOP's pipeline before it ever looks at an
  // item, so an item declaring a commerce preset on a payload catalogue did not switch paths — it merely re-imported
  // `quantity` and `price` into a form, letting a customer-supplied payload.price sit beside price:0/total:0 on the
  // chit. Self-contradictory, and exactly the sort of thing a sealed record must not contain.
  const merged = mergePatch({ preset: rawBase.preset, pipeline: rawBase.pipeline, schema: rawBase.schema, documents: rawBase.documents }, itemDecl);
  const out = resolve(merged);
  if (out.pipeline !== catalogueInput.pipeline) {
    return {
      ...catalogueInput,
      errors: (catalogueInput.errors || []).concat(
        `item declaration would change the pipeline from "${catalogueInput.pipeline}" to "${out.pipeline}" — an item cannot do that; the catalogue decides`
      )
    };
  }
  return out;
}

/** Bound a numeric property by the seller's declared values (a band, or an allowed set). Returns a NEW schema. */
function withBounds(schema, key, bounds) {
  if (!bounds || !schema || !schema.properties || !schema.properties[key]) return schema;
  const p = { ...schema.properties[key] };
  if (Array.isArray(bounds.options) && bounds.options.length) p.enum = bounds.options.map(Number).filter(Number.isFinite);
  if (bounds.min != null && Number.isFinite(Number(bounds.min))) p.minimum = Number(bounds.min);
  if (bounds.max != null && Number.isFinite(Number(bounds.max))) p.maximum = Number(bounds.max);
  return { ...schema, properties: { ...schema.properties, [key]: p } };
}

/**
 * Validate a submission against the declared schema. Returns { ok, value, errors[] }.
 * Closed by default: a property not declared is REJECTED, never silently carried.
 */
function validate(input, schema) {
  const errors = [];
  const props = (schema && schema.properties) || {};
  const required = (schema && schema.required) || [];
  const inputObject = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const value = {};
  // T1.5 · read OWN properties only. Without this, a field named `constructor` (or `toString`…) was satisfied
  // WITHOUT being sent, and the function source got sealed onto the chit.
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const missing = (k) => !hasOwn(inputObject, k) || inputObject[k] === undefined || inputObject[k] === null || inputObject[k] === '';

  for (const k of Object.keys(inputObject)) {
    if (!hasOwn(props, k)) errors.push(`"${k}" is not accepted by this catalogue`);
  }
  for (const k of required) {
    if (missing(k)) errors.push(`"${k}" is required`);
  }
  for (const k of Object.keys(props)) {
    if (missing(k)) continue;
    const propSchema = props[k] || {};
    let text = inputObject[k];
    // T1.4 · a value that is not a primitive is REJECTED, never stringified. `{type:'string'}` given an object used
    // to become the literal "[object Object]" and get sealed as if it were the customer's answer.
    if (text !== null && typeof text === 'object') {
      errors.push(`"${k}" must be a single value, not a list or object`);
      continue;
    }
    if (propSchema.type === 'number' || propSchema.type === 'integer') {
      // Number('') is 0 and Number(true) is 1 — accept only genuine numeric input.
      const numeric = typeof text === 'number' ? text : typeof text === 'string' && text.trim() !== '' ? Number(text) : NaN;
      if (!Number.isFinite(numeric)) {
        errors.push(`"${k}" must be a number`);
        continue;
      }
      if (propSchema.type === 'integer' && !Number.isInteger(numeric)) {
        errors.push(`"${k}" must be a whole number`);
        continue;
      }
      if (propSchema.exclusiveMinimum != null && !(numeric > propSchema.exclusiveMinimum)) errors.push(`"${k}" must be greater than ${propSchema.exclusiveMinimum}`);
      if (propSchema.exclusiveMaximum != null && !(numeric < propSchema.exclusiveMaximum)) errors.push(`"${k}" must be less than ${propSchema.exclusiveMaximum}`);
      if (propSchema.minimum != null && numeric < propSchema.minimum) errors.push(`"${k}" is below the allowed minimum (${propSchema.minimum})`);
      if (propSchema.maximum != null && numeric > propSchema.maximum) errors.push(`"${k}" is above the allowed maximum (${propSchema.maximum})`);
      // T1.8 · an EMPTY enum is a constraint that nothing satisfies, not "no constraint". `choice` ships enum:[] and
      // used to degrade to unbounded — the opposite of fail-closed.
      if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(numeric)) {
        errors.push(
          propSchema.enum.length ? `"${k}" must be one of: ${propSchema.enum.join(', ')}` : `"${k}" has no allowed values declared — the catalogue must declare its options`
        );
      }
      text = numeric;
    } else if (propSchema.type === 'boolean') {
      // T1.7 · an unrecognised value is REJECTED. It used to fall through to false, so {agreed:'yes'} recorded a
      // consent the customer never gave.
      if (text === true || text === 'true' || text === 1 || text === '1') text = true;
      else if (text === false || text === 'false' || text === 0 || text === '0') text = false;
      else {
        errors.push(`"${k}" must be true or false`);
        continue;
      }
    } else {
      if (typeof text !== 'string' && typeof text !== 'number') {
        errors.push(`"${k}" must be text`);
        continue;
      }
      text = String(text);
      if (propSchema.maxLength != null && text.length > propSchema.maxLength) errors.push(`"${k}" is longer than ${propSchema.maxLength} characters`);
      if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(text)) {
        errors.push(
          propSchema.enum.length ? `"${k}" must be one of: ${propSchema.enum.join(', ')}` : `"${k}" has no allowed values declared — the catalogue must declare its options`
        );
      }
    }
    value[k] = text;
  }
  return { ok: errors.length === 0, value, errors };
}

/** the first bytes each accepted type must start with: %PDF, FF D8 FF, and 89 P N G CR LF 1A LF */
const MAGIC_BYTES = {
  'application/pdf': [0x25, 0x50, 0x44, 0x46],
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
};
/**
 * T3.8 · does the file actually LOOK like the type it claims? Magic bytes only — deliberately not a full sniffer.
 * A declared type that the bytes contradict makes the sealed "proof" a label rather than a fact.
 */
function magicMatches(mime, buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  const signature = Object.prototype.hasOwnProperty.call(MAGIC_BYTES, mime) ? MAGIC_BYTES[mime] : null;
  if (!signature) return false; // an unrecognised type cannot be verified, so it is not accepted
  return buf.length >= signature.length && signature.every((expected, at) => buf[at] === expected);
}

/**
 * Validate + hash the documents carried with a submission — "the filled form and its proof".
 * Returns { ok, docs:[{name, mime, size, sha256, buffer}], errors[] }. The sha256 is what gets SEALED onto the chit;
 * the buffer is stored per-copy afterwards. Rejects before any byte is written.
 */
function validateDocuments(rawDocuments, decl, crypto, budget) {
  const errors = [];
  const list = Array.isArray(rawDocuments) ? rawDocuments : rawDocuments == null ? [] : [rawDocuments];
  if (!list.length) {
    if (decl && decl.required) errors.push(`${decl.label} is required`);
    return { ok: errors.length === 0, docs: [], errors };
  }
  if (!decl) return { ok: false, docs: [], errors: ['This catalogue does not accept documents'] };
  if (list.length > decl.max) return { ok: false, docs: [], errors: [`At most ${decl.max} document(s) may be attached`] };
  // T1.6 · the caps are PER SUBMISSION, which is what DOC_MAX_BYTES_SUBMISSION's own comment always claimed. Called once per
  // form, a bundle of 5 forms could carry 25 files / 150 MB against a stated ceiling of 5 / 12 MB. The caller passes
  // a shared `budget` so the totals accumulate across the whole submission.
  const usage = budget || { count: 0, bytes: 0 };

  const docs = [];
  let docBytes = 0;
  list.forEach((item, index) => {
    // T3.9 · sanitise the NAME at ingest. CRLF used to survive onto the chit and was only stripped at download —
    // one layer away from where it belongs. Control characters never belong in a filename we seal and echo back.
    const rawName = item && item.name ? String(item.name) : '';
    const label = rawName.replace(CONTROL_CHARS, '').trim().slice(0, 200) || `document ${index + 1}`;
    const mime = String((item && item.mime) || '')
      .toLowerCase()
      .split(';')[0]
      .trim();
    if (decl.accept.indexOf(mime) < 0) {
      errors.push(`"${label}": ${mime || 'unknown type'} is not accepted (allowed: ${decl.accept.join(', ')})`);
      return;
    }

    // T3.11 · size-check BEFORE decoding. base64 is 4 chars per 3 bytes, so the decoded length is knowable from the
    // string. Decoding first meant a 5 MB Buffer was allocated and SHA-256'd before the limit could reject it, and
    // with gzip an attacker sent ~8 KB to make us hold ~22 MB across a DB round-trip.
    const text = String((item && item.data_base64) || '').replace(/^data:[^;]+;base64,/, '');
    const approxBytes = Math.floor((text.length * 3) / 4);
    if (approxBytes > DOC_MAX_BYTES) {
      errors.push(`"${label}": larger than ${Math.round(DOC_MAX_BYTES / 1048576)} MB`);
      return;
    }
    if (usage.bytes + docBytes + approxBytes > DOC_MAX_BYTES_SUBMISSION) {
      errors.push(`Documents total more than ${Math.round(DOC_MAX_BYTES_SUBMISSION / 1048576)} MB per submission`);
      return;
    }

    let buffer;
    try {
      buffer = Buffer.from(text, 'base64');
    } catch (_) {
      errors.push(`"${label}": could not be read`);
      return;
    }
    if (!buffer.length) {
      errors.push(`"${label}": empty file`);
      return;
    }
    if (buffer.length > DOC_MAX_BYTES) {
      errors.push(`"${label}": larger than ${Math.round(DOC_MAX_BYTES / 1048576)} MB`);
      return;
    }

    // T3.8 · the declared MIME must match the BYTES. It was taken purely from the request, so an HTML file declared
    // as application/pdf was stored and sha256-sealed as a PDF — which makes "the filled form AND its proof" a label
    // rather than a fact, and hands an unverified type to any downstream/ERP consumer. Buffer.from(…,'base64') is
    // also lenient enough that "!!!!not base64%%%%" decodes to arbitrary bytes, so this catches that too.
    if (!magicMatches(mime, buffer)) {
      errors.push(`"${label}": the file does not look like ${mime} — declared type must match the actual bytes`);
      return;
    }
    docBytes += buffer.length;
    docs.push({ name: label, mime, size: buffer.length, sha256: crypto.createHash('sha256').update(buffer).digest('hex'), buffer });
  });
  usage.count += docs.length;
  usage.bytes += docBytes;
  if (usage.count > DOC_MAX_COUNT) errors.push(`At most ${DOC_MAX_COUNT} documents per submission`);
  if (usage.bytes > DOC_MAX_BYTES_SUBMISSION) errors.push(`Documents total more than ${Math.round(DOC_MAX_BYTES_SUBMISSION / 1048576)} MB per submission`);
  return { ok: errors.length === 0, docs, errors };
}

module.exports = {
  PRESETS,
  ALIASES,
  resolve,
  forItem,
  withBounds,
  validate,
  validateDocuments,
  mergePatch,
  DOC_MAX_COUNT,
  DOC_MAX_BYTES,
  DOC_MAX_TOTAL: DOC_MAX_BYTES_SUBMISSION,
  DOC_MIME_ALLOW,
  MAGIC_BYTES, /* b887: the receipt door on an entry (lib/books-evidence-attach) reads the same table */
  magicMatches
};
