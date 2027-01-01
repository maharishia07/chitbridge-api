#!/usr/bin/env bash
# tools/twin-ref.sh — which branch of a sibling repo (web / engines / api) does this CI run check out?  ONE chooser, every twin step calls it.
# Order: 1) the same-named branch (twin PRs check each other)  2) the PR's BASE branch (github.base_ref; a push run uses its own branch if
# that is main/develop, else develop)  3) develop (a stacked PR whose base has no twin branch), 4) main only when the repo has no develop.  A develop PR with no twin is therefore guarded against develop, never frozen main.
# usage: bash tools/twin-ref.sh <repo-name> [<from-prefix> <to-prefix>]   e.g.  chitbridge-web batch/api- batch/web-
# env:   HEAD_REF (github.head_ref || github.ref_name) · BASE_REF (github.base_ref, empty on push) · TWIN_TOKEN (private repo) · TWIN_URL_BASE (tests)
# out:   ref=<branch> and kind=twin|base|main to $GITHUB_OUTPUT (stdout when unset), plus one log line naming the ref.
set -u
repo="$1"; from="${2:-}"; to="${3:-}"
head="${HEAD_REF:-}"; base="${BASE_REF:-}"
urlbase="${TWIN_URL_BASE:-https://github.com/maharishia07}"
url="$urlbase/$repo"
[ -n "${TWIN_TOKEN:-}" ] && url="${url/https:\/\//https://x-access-token:${TWIN_TOKEN}@}"
# Run inside a checkout, git sends the sign-in actions/checkout stored there (this repo only) instead of the token in the address: a private twin then reads as "no such branch"
# and the run silently took its main (1 Jan: two bank files ran against engines of 28 Nov). The empty header drops that stored sign-in for these reads.
NOHEAD="http.https://github.com/.extraheader="
exists() { [ -n "$1" ] && git -c "$NOHEAD" ls-remote --exit-code --heads "$url" "$1" >/dev/null 2>&1; }
twin="$head"
if [ -n "$from" ]; then case "$head" in "$from"*) twin="$to${head#"$from"}";; esac; fi
if [ -z "$base" ]; then case "$head" in main|develop) base="$head";; *) base="develop";; esac; fi
# A twin branch left behind by a MERGED PR is stale: use it only while its PR is OPEN (GitHub API via gh; no gh / no answer = keep the old rule, a branch that exists).
# TWIN_OPEN_LIST (space-separated branch names) stands in for the API in the fixture test.
open_pr() {
  if [ "${TWIN_OPEN_LIST+set}" = set ]; then case " $TWIN_OPEN_LIST " in *" $1 "*) return 0;; *) return 1;; esac; fi
  command -v gh >/dev/null 2>&1 || return 0
  local n; n=$(GH_TOKEN="${TWIN_TOKEN:-${GH_TOKEN:-}}" gh pr list --repo "${TWIN_OWNER:-maharishia07}/$repo" --head "$1" --state open --json number --jq length 2>/dev/null) || return 0
  [ -z "$n" ] && return 0
  [ "$n" -gt 0 ]
}
# A twin branch that does not contain the twin repo's develop is STALE: it would pair an old side with a new one and the pin/vendor guards go red
# though both develops agree (4 Dec: web #1050 read api fix/list-controls-1204; api #1699/#1705/#1711 read stale web twins). Use it only if develop is an ancestor of it.
# No develop, or the fetch fails = keep the old rule (the branch). TWIN_FRESH_CHECK=0 turns this off.
contains_develop() {
  [ "${TWIN_FRESH_CHECK:-1}" = 0 ] && return 0
  [ "$1" = develop ] && return 0
  local d; d=$(mktemp -d 2>/dev/null) || return 0
  git init -q --bare "$d" >/dev/null 2>&1 || { rm -rf "$d"; return 0; }
  if ! git -C "$d" fetch -q --no-tags --filter=blob:none "$url" "+refs/heads/develop:refs/remotes/o/develop" "+refs/heads/$1:refs/remotes/o/twin" >/dev/null 2>&1; then rm -rf "$d"; return 0; fi
  git -C "$d" rev-parse -q --verify refs/remotes/o/develop >/dev/null 2>&1 || { rm -rf "$d"; return 0; }
  git -C "$d" merge-base --is-ancestor refs/remotes/o/develop refs/remotes/o/twin; local rc=$?
  rm -rf "$d"; return $rc
}
why=""
if exists "$twin" && open_pr "$twin"; then
  if contains_develop "$twin"; then ref="$twin"; kind=twin
  else why=" (twin branch $twin does not contain $repo develop: stale, not used)"; ref=""; fi
else ref=""; fi
if [ -n "$ref" ]; then :
elif exists "$base"; then ref="$base"; kind=base
elif exists develop; then ref=develop; kind=develop   # a PR stacked on a non-develop base (area/bank-api-1201): the develop line, never frozen main (2 Dec: engines-only develop code was missing, 7 guards red)
else ref=main; kind=main; fi
echo "twin-ref: $repo -> $ref ($kind; head=$head base=$base)$why" >&2
out="${GITHUB_OUTPUT:-/dev/stdout}"
{ echo "ref=$ref"; echo "kind=$kind"; } >> "$out"
