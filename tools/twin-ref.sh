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
exists() { [ -n "$1" ] && git ls-remote --exit-code --heads "$url" "$1" >/dev/null 2>&1; }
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
if exists "$twin" && open_pr "$twin"; then ref="$twin"; kind=twin
elif exists "$base"; then ref="$base"; kind=base
elif exists develop; then ref=develop; kind=develop   # a PR stacked on a non-develop base (area/bank-api-1201): the develop line, never frozen main (2 Dec: engines-only develop code was missing, 7 guards red)
else ref=main; kind=main; fi
echo "twin-ref: $repo -> $ref ($kind; head=$head base=$base)" >&2
out="${GITHUB_OUTPUT:-/dev/stdout}"
{ echo "ref=$ref"; echo "kind=$kind"; } >> "$out"
