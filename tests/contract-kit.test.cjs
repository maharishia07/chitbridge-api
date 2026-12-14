// @guard
'use strict';
/**
 * tests/contract-kit.test.cjs — lib/contract-kit.js contractOf(spec) and the shorthands beside it: a table of routes becomes OpenAPI operations.
 *
 * OWNS      hand-counted cases for contractOf, from the file header (API-STANDARD S9): every refusal a Problem response; the statuses a row declares are sign-in (401),
 *           a fault of ours (500), each named gate's refusal (spec.gateStatus), a missing id (404, when the path has :id), the schema's 422 for a route that takes input
 *           (a write, a path argument or a query name; `invalid` / `schemaStatus` swap the 422 for the old status), and what the handler writes itself (row.inline).
 *           A row that is `public` or `open` asks for no credentials and answers no 401. The full key of a row is METHOD + mount + path, a router root '/' being the mount itself.
 * CALLED BY .github/workflows/ci.yml (the offline @guard set, scripts/guards-discover.cjs)
 * FLOW      a spec with a small route table ──▶ contractOf ──▶ OPERATIONS / pathsOf / allowedStatuses / operationFor ──▶ compared with the table worked by hand HERE. No database.
 * CARD      28-platform-and-operations/api-standard
 *
 * THE HAND COUNT (mount '/api/kit', gateStatus { g: 403 }, shared refusals [429 X] listed when a row names gate g):
 *   GET /            public, no input                  -> statuses 500
 *   GET /list        query q, limit                    -> 401 422 500
 *   GET /:id         path argument                     -> 401 404 422 500
 *   POST /           gates g + a gate with no status, inline 409, ok 201 -> 401 403 409 422 500 (the unmapped gate adds nothing); the success is 201
 *   PUT /:id         schemaStatus 400, keyed           -> 400 401 404 500 (400 stands in for 422)
 *   DELETE /:id      open                              -> 404 422 500 (no 401)
 *   a statusesOf row with gate g (403) + gate zz + inline [409, 404], GET /x -> 401 403 404 409 500, sorted, 404 once
 * Each case below names the one-line change to lib/contract-kit.js that turns it red.
 */
const assert = require('assert');
const Kit = require('../lib/contract-kit');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };

const SHARED_OUT = { type: 'object', required: [], properties: { a: {} } };
const spec = {
  mount: '/api/kit',
  gateStatus: { g: 403 },
  refusals: [{ status: 429, code: 'X' }],
  refusalsWhen: 'g',
  extension: 'x-kit',
  routes: {
    'GET /': { summary: 'root', public: true, out: SHARED_OUT, example: { a: 1 } },
    'GET /list': { summary: 'list', query: ['q', 'limit'], queryBounds: { limit: { type: 'integer', maximum: 200 } } },
    'GET /:id': { summary: 'one', params: { id: { type: 'string', format: 'uuid' } } },
    'POST /': { summary: 'make', gates: ['g', 'unmapped'], inline: [409], body: ['x'], required: ['x'], ok: 201, seats: { owner: 1 } },
    'PUT /:id': { summary: 'swap', schemaStatus: 400, keyed: true, bodySchema: { type: 'object', title: 'own' } },
    'DELETE /:id': { summary: 'drop', open: true },
    'DELETE /:id/v': { summary: 'drop with a version', body: ['v'] },
    'GET /file': { summary: 'file', media: 'text/csv', noKeys: true },
    'POST /pub': { summary: 'published', published: { body: { type: 'object' }, bodyRequired: true, responses: { 202: { description: 'queued' } } } }
  }
};
const contract = Kit.contractOf(spec);
const ops = contract.OPERATIONS;
const statusesOfOp = (key) => Object.keys(ops[key].responses).map(Number);

ok('the key of a row is METHOD + mount + path, and a router root is the mount itself (RED if: fullKey appends "/" for the root)', () => {
  assert.deepStrictEqual(Object.keys(ops), ['GET /api/kit', 'GET /api/kit/list', 'GET /api/kit/:id', 'POST /api/kit', 'PUT /api/kit/:id', 'DELETE /api/kit/:id', 'DELETE /api/kit/:id/v', 'GET /api/kit/file', 'POST /api/kit/pub']);
  assert.strictEqual(contract.operationFor('GET /'), ops['GET /api/kit']);
  assert.strictEqual(contract.operationFor('PUT /:id'), ops['PUT /api/kit/:id']);
});
ok('a public row with no input declares only the fault of ours: 200 and 500 (RED if: 401 is added whatever `public` says)', () => {
  assert.deepStrictEqual(statusesOfOp('GET /api/kit'), [200, 500]);
  assert.deepStrictEqual(ops['GET /api/kit'].security, []);
});
ok('a query name or a path argument makes the route "take input": 422 is declared, and 404 only for a path argument (RED if: takesInput forgets the query names)', () => {
  assert.deepStrictEqual(statusesOfOp('GET /api/kit/list'), [200, 401, 422, 500]);
  assert.deepStrictEqual(statusesOfOp('GET /api/kit/:id'), [200, 401, 404, 422, 500]);
});
ok('gates add their mapped status (g 403), an unmapped gate adds nothing, inline adds its own (409), a write takes 422, ok:201 is the success (RED if: filter(Boolean) is removed, which would add undefined)', () => {
  assert.deepStrictEqual(statusesOfOp('POST /api/kit'), [201, 401, 403, 409, 422, 500]);
});
ok('schemaStatus 400 stands in for 422, and keyed adds the api key beside the bearer (RED if: `row.invalid || row.schemaStatus ||` is dropped)', () => {
  assert.deepStrictEqual(statusesOfOp('PUT /api/kit/:id'), [200, 400, 401, 404, 500]);
  assert.deepStrictEqual(ops['PUT /api/kit/:id'].security, [{ bearer: [] }, { apiKey: [] }]);
});
ok('an open row answers no 401 and has no security, but still 404 and 422 for its path argument (RED if: `row.open` is not read beside `row.public`)', () => {
  assert.deepStrictEqual(statusesOfOp('DELETE /api/kit/:id'), [200, 404, 422, 500]);
  assert.deepStrictEqual(ops['DELETE /api/kit/:id'].security, []);
});
ok('statusesOf is sorted, each status once: gate g 403 + unmapped zz + inline [409, 404] on GET /x -> 401 403 404 409 500 (RED if: the sort is dropped, or the Set is an array)', () => {
  assert.deepStrictEqual(Kit.statusesOf({ mount: '/m', gateStatus: { g: 403 } }, { gates: ['g', 'zz'], inline: [409, 404] }, 'GET', '/x'), [401, 403, 404, 409, 500]);
  assert.deepStrictEqual(Kit.statusesOf({ mount: '/m' }, { public: true, query: ['q'] }, 'GET', '/x/:id'), [404, 422, 500]);
});
ok('a request body for POST / PUT / PATCH only; a DELETE has one only when its row names a body; bodySchema replaces the derived one (RED if: DELETE always gets a body)', () => {
  assert.deepStrictEqual(ops['POST /api/kit'].requestBody.content['application/json'].schema, { type: 'object', required: ['x'], properties: { x: {} } });
  assert.deepStrictEqual(ops['PUT /api/kit/:id'].requestBody.content['application/json'].schema, { type: 'object', title: 'own' });
  assert.strictEqual(ops['DELETE /api/kit/:id'].requestBody, undefined);
  assert.ok(ops['DELETE /api/kit/:id/v'].requestBody);
  assert.strictEqual(ops['GET /api/kit'].requestBody, undefined);
});
ok('parameters: a path argument is required text (or the row\'s own schema), a query name is optional text unless queryBounds gives it a bound (RED if: required is true for a query name)', () => {
  assert.deepStrictEqual(ops['GET /api/kit/:id'].parameters, [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }]);
  assert.deepStrictEqual(ops['GET /api/kit/list'].parameters, [
    { name: 'q', in: 'query', required: false, schema: { type: 'string' } },
    { name: 'limit', in: 'query', required: false, schema: { type: 'integer', maximum: 200 } }
  ]);
  assert.strictEqual(ops['GET /api/kit'].parameters, undefined);
});
ok('the shared refusals (429) are listed only on a row that names the gate g, and allowedStatuses adds them to the declared 4xx / 5xx (RED if: refusalsOf ignores refusalsWhen)', () => {
  assert.deepStrictEqual(ops['POST /api/kit']['x-kit'], [{ status: 429, code: 'X' }]);
  assert.strictEqual(ops['GET /api/kit/list']['x-kit'], undefined);
  assert.deepStrictEqual(contract.allowedStatuses()('POST /api/kit'), [401, 403, 409, 422, 500, 429]);
  assert.deepStrictEqual(contract.allowedStatuses()('GET /api/kit'), [500]);
  assert.deepStrictEqual(contract.allowedStatuses()('GET /api/kit/not-a-row'), []);
});
ok('a download names its media type and "x-no-keys-to-leak" when the row says noKeys (RED if: the media branch still answers json)', () => {
  assert.deepStrictEqual(ops['GET /api/kit/file'].responses[200].content, { 'text/csv': { schema: { type: 'string', contentMediaType: 'text/csv' } } });
  assert.strictEqual(ops['GET /api/kit/file']['x-no-keys-to-leak'], true);
});
ok('x-seats is copied from the row, and an example is laid on a COPY of the answer schema: the shared constant is never touched (RED if: documentExamples writes onto media.schema in place)', () => {
  assert.deepStrictEqual(ops['POST /api/kit']['x-seats'], { owner: 1 });
  assert.deepStrictEqual(ops['GET /api/kit'].responses[200].content['application/json'].schema.examples, [{ a: 1 }]);
  assert.strictEqual(SHARED_OUT.examples, undefined);
});
ok('pathsOf: an express :id becomes {id}, methods are lower case, and the tag is the last word of the mount (RED if: the template regex is removed)', () => {
  const paths = contract.pathsOf();
  assert.deepStrictEqual(Object.keys(paths), ['/api/kit', '/api/kit/list', '/api/kit/{id}', '/api/kit/{id}/v', '/api/kit/file', '/api/kit/pub']);
  assert.deepStrictEqual(Object.keys(paths['/api/kit/{id}']), ['get', 'put', 'delete']);
  assert.deepStrictEqual(ops['GET /api/kit'].tags, ['kit']);
});
ok('published: the paths fragment adds a documented body and extra responses on a COPY and lists their statuses; the enforced operation keeps its own body (RED if: publishedOf mutates the operation)', () => {
  const published = contract.pathsOf()['/api/kit/pub'].post;
  assert.deepStrictEqual(published.requestBody, { required: true, content: { 'application/json': { schema: { type: 'object' } } } });
  assert.deepStrictEqual(published.responses[202], { description: 'queued' });
  assert.deepStrictEqual(published['x-documented-statuses'], [202]);
  assert.strictEqual(ops['POST /api/kit/pub'].responses[202], undefined);
  assert.deepStrictEqual(ops['POST /api/kit/pub'].requestBody.content['application/json'].schema, { type: 'object', properties: {} });
});
ok('declaresStatuses refuses NOTHING (it calls next) and names the statuses it adds (RED if: the middleware ends the response)', () => {
  const gate = Kit.declaresStatuses([503]);
  let passed = 0;
  gate({}, {}, () => { passed++; });
  assert.deepStrictEqual([passed, gate.addsStatuses], [1, [503]]);
});
ok('the shorthands: object(required, properties) is open unless closed, array() holds any item, scalar is never a list or an object (RED if: closed is read as always true)', () => {
  assert.deepStrictEqual(Kit.object(['a'], { a: Kit.text }), { type: 'object', required: ['a'], properties: { a: { type: 'string' } } });
  assert.deepStrictEqual(Kit.object(null, null, true), { type: 'object', required: [], properties: {}, additionalProperties: false });
  assert.deepStrictEqual(Kit.array(), { type: 'array', items: {} });
  assert.deepStrictEqual(Kit.array(Kit.text), { type: 'array', items: { type: 'string' } });
  assert.deepStrictEqual(Kit.scalar.type, ['null', 'string', 'number', 'boolean']);
});

console.log(n + ' checks');
