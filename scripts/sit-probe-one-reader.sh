#!/bin/sh
# scripts/sit-probe-one-reader.sh — cold walk 2026-11-29 findings 1-4 (ONE reader per question), proven on sit-au's OWN data and its DEPLOYED code.
# OWNER cb-accounting · READ ONLY: GET calls with the box's cached tokens (~/stt/tokens.json), 0 sign-ins, never takes ~/net/gate.lock.
# Run from the laptop AFTER sit-follow has levelled sit-au with the fix:   sh scripts/sit-probe-one-reader.sh
# One line per question: the sibling answers side by side, then SAME or DIFFERENT. Exit 1 when any pair differs (red), 0 when all agree (green).
# Q1 runs the Bank page's OWN month rule (bkhUnexplainedIn, fetched from the box's served /app/cap-bank-home.js) over the box's sign-offs: never a copy of it here.
set -eu
DEV=${DEV:-C:/dev}
HOST=$(node "$DEV/toolset/sit-servers.cjs" ip sit-au)
SSH=${PROBE_SSH:-"ssh -o ConnectTimeout=10 -o BatchMode=yes -i $HOME/.ssh/sit_oracle ubuntu@$HOST"}   # PROBE_SSH: test stand-in for the ssh call
BASE=https://$(echo "$HOST" | tr . -).sslip.io
if $SSH "test -d ~/net/gate.lock"; then
  # 30 Nov (platform4): name who holds it (the lock dir's holder file + the booking row), so the caller knows whom to ask
  HOLD=$($SSH "tr '\n' ' ' < ~/net/gate.lock/holder 2>/dev/null" || true); BOOK=$(grep -i "sit-au" "$DEV/PM/BOX-BOOKINGS.md" 2>/dev/null | head -2 | tr '\n' ' ' || true)
  echo "STOP: sit-au is locked by a running gate (~/net/gate.lock); holder: ${HOLD:-unknown (no holder file)}; booking row: ${BOOK:-none}; try again later"; exit 2
fi
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
$SSH "BASE=$BASE python3 -" > "$OUT/answers.json" <<'PY'
import json, os, ssl, base64, urllib.request, urllib.error
BASE = os.environ['BASE']
TOKENS = json.load(open(os.path.expanduser('~/stt/tokens.json')))
def get(path, seat='cafe'):
    token = TOKENS['sit-au|r5q9r60-%s@test.chitbridge' % seat]
    device = json.loads(base64.urlsafe_b64decode(token.split('.')[1] + '=='))['device_id']
    request = urllib.request.Request(BASE + path, headers={'Authorization': 'Bearer ' + token, 'X-Device-Id': device})
    try:
        return json.load(urllib.request.urlopen(request, context=ssl.create_default_context(), timeout=30))
    except urllib.error.HTTPError as failure:
        return {'ERR': failure.code}
paths = {'files': '/api/books/bank/statement-files', 'log': '/api/books/bank/log?account=1500&marks_limit=0', 'facts_bank': '/api/facts/bank',
         'facts_accounts': '/api/facts/accounts', 'returns': '/api/books/returns', 'todo': '/api/books/todo', 'crm': '/api/crm/parties?limit=200', 'dues': '/api/books/dues'}
out = {key: get(path) for key, path in paths.items()}
out['bank_js'] = urllib.request.urlopen(BASE + '/app/cap-bank-home.js', context=ssl.create_default_context(), timeout=30).read().decode()
print(json.dumps(out))
PY
node - "$OUT/answers.json" <<'JS'
const fs = require('fs'), vm = require('vm');
const got = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let bad = 0;
const line = (question, pairs) => {
  const same = new Set(pairs.map(([, value]) => JSON.stringify(value))).size === 1;
  if (!same) bad += 1;
  console.log(question + '  ' + pairs.map(([key, value]) => key + '=' + JSON.stringify(value)).join(' | ') + '  ' + (same ? 'SAME' : 'DIFFERENT'));
};
/* the Home Bank fact: the ONE status slice (figures.status.moved_minor, the books-moved figure) when the status speaks; the statement row difference is null by design while the one rule has lines (home-facts-bank.differenceOf) */
const factsBankMinor = (fact) => { const figures = (fact || {}).figures || {}, status = figures.status || {}; return status.moved_minor != null ? status.moved_minor : (figures.statement || {}).difference_minor; };
/* Q1: the Bank month grid's own rule, as served, over the box's sign-offs */
const box = { window: { addEventListener() {} }, document: { addEventListener() {} }, console };
vm.createContext(box);
vm.runInContext(got.bank_js, box);
const account = ((got.files && got.files.accounts) || [])[0] || {};
box.window.BKH.signed = { [account.account_id]: (got.log && got.log.statements) || [] };
const october = vm.runInContext('bkhUnexplainedIn', box)(account, '2026-10');
line('Q1 unexplained Oct', [['bank_grid', october ? october.minor : 0], ['statement_files', ((got.files || {}).unexplained || {}).unexplained_minor], ['facts_bank', factsBankMinor(got.facts_bank)]]);
/* Q2: owner Home vs the return read vs the owner's To do */
const todo = Array.isArray(got.todo) ? got.todo : [];
line('Q2 returns overdue', [['facts_accounts', ((got.facts_accounts || {}).figures || {}).returns_overdue], ['books_returns', ((got.returns || {}).periods || []).filter((p) => p.overdue).length], ['todo', todo.filter((r) => r.kind === 'return_overdue').reduce((n, r) => n + Number(r.count || 0), 0)]]);
/* Q3 + Q4: CRM parties vs Who owes whom */
const parties = (got.crm && (got.crm.parties || got.crm.rows || got.crm.items)) || [];
const party = (no) => parties.find((p) => p.party_no === no) || {};
const dueRows = (got.dues && (got.dues.rows || got.dues.parties)) || [];
const p4 = party('P-00004'), d4 = dueRows.find((r) => r.party_id === p4.party_id) || {};
line('Q3 P-00004 overdue', [['crm', !!(p4.dues || {}).overdue], ['dues_needs', Number((d4.needs || {}).overdue || 0) > 0]]);
const p2 = party('P-00002');
line('Q4 P-00002 closed by', [['crm', p2.closed_by || (p2.dues || {}).closed_by || null], ['books_journal', 'write_off']]);
process.exit(bad ? 1 : 0);
JS
