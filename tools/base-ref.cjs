'use strict';
/**
 * tools/base-ref.cjs — the ONE default for "the branch this change is judged against" (develop since 28 Nov; main is frozen).
 *
 * OWNER     cb-maintainability
 * OWNS      defaultBase(env): origin/<the PR's base branch from GITHUB_BASE_REF, else CB_BASE_BRANCH, else develop>. Never a literal main.
 * CALLED BY tools/generated-guard.cjs · tools/touched-routes.cjs · scripts/guards-select.cjs · tests/base-ref-default.test.cjs (fails when a default goes back to main). Same text as the web tools/base-ref.cjs (the api CI has no web checkout it can rely on for a guard)
 * FLOW      env ──▶ branch name ──▶ 'origin/' + name; an explicit --base flag on any tool still wins over this default
 * CARD      qa/readability-guard
 */

const FALLBACK_BRANCH = 'develop';

/** the branch name a change is compared with: the PR's own base in CI, the lane's CB_BASE_BRANCH, else develop */
function baseBranch(env = process.env) {
  return env.GITHUB_BASE_REF || env.CB_BASE_BRANCH || FALLBACK_BRANCH;
}

/** the git ref the tools diff against when no --base is given */
function defaultBase(env = process.env) {
  return 'origin/' + baseBranch(env);
}

module.exports = { baseBranch, defaultBase, FALLBACK_BRANCH };
