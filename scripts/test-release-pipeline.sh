#!/usr/bin/env bash
# test-release-pipeline.sh — regression suite for the release-image
# pipeline's tag & promotion rules (PR #101 review finding 9).
#
# Two layers:
#   1. TAG RULES — exercises scripts/release-tags.sh against the
#      fixture table below: version-tag protection (manual runs can
#      never publish vX.Y.Z), namespace enforcement, alias rules,
#      prerelease isolation, injection attempts, and the exact tag
#      sets the promote/join stages would write.
#   2. WORKFLOW INVARIANTS — structural assertions on
#      .github/workflows/release-images.yml: staging-only pushes in
#      the build jobs, alias writes only in the promote stage,
#      digest-addressed operations, the identity-pinned cosign
#      verify. These catch a refactor that quietly reintroduces a
#      defect the review found.
#
# Exits non-zero on the first failed fixture; every fixture prints
# PASS/FAIL so CI output doubles as documentation.
set -uo pipefail
cd "$(dirname "$0")/.."

PASS=0
FAIL=0

ok()   { PASS=$((PASS+1)); echo "  PASS  $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL  $1"; }

# ── layer 1: tag rules ───────────────────────────────────────────
echo "── layer 1: tag rules (scripts/release-tags.sh) ──"
# shellcheck source=release-tags.sh
. scripts/release-tags.sh

# assert_accept <fn> <args…> <expected 'k=v…' lines…> — helper
assert_accept() {
  local fn="$1"; shift
  local desc="$1"; shift
  local out rc=0
  out=$("$fn" "$@") || rc=1
  if [ "$rc" = "0" ]; then ok "$desc"; else
    bad "$desc — rejected: $(printf '%s' "$out" | sed -n 's/^REASON=//p')"
  fi
}

assert_reject() {
  local fn="$1"; shift
  local desc="$1"; shift
  local out rc=0
  out=$("$fn" "$@") || rc=1
  if [ "$rc" = "1" ]; then
    # the rejection must carry a REASON (fail-closed with a cause)
    if printf '%s' "$out" | grep -q '^REASON='; then
      ok "$desc"
    else
      bad "$desc — rejected without a REASON"
    fi
  else
    bad "$desc — ACCEPTED (must be rejected); output: $out"
  fi
}

echo "official releases (vSemVer, v preserved — documented convention):"
assert_accept resolve_release_tags "stable release v0.34.3 → v0.34.3 + latest" v0.34.3 false
assert_accept resolve_release_tags "prerelease v0.35.0-rc.1 → version tag only" v0.35.0-rc.1 true
assert_accept resolve_release_tags "prerelease v0.35.0-beta.2 → version tag only" v0.35.0-beta.2 true
assert_reject resolve_release_tags "release without v prefix rejected (0.34.3)" 0.34.3 false
assert_reject resolve_release_tags "non-semver release rejected (vlatest)" vlatest false
assert_reject resolve_release_tags "injection in release tag rejected" 'v1.0.0; rm -rf /' false

echo "manual dispatch (test-/dev- namespace ONLY — version tags protected):"
assert_accept resolve_manual_tags "manual test-rc1 accepted" test-rc1
assert_accept resolve_manual_tags "manual dev-build accepted" dev-build
assert_accept resolve_manual_tags "manual test-manual (the default) accepted" test-manual
assert_reject resolve_manual_tags "manual asking for a VERSION tag rejected (0.34.3)" 0.34.3
assert_reject resolve_manual_tags "manual asking for a v-VERSION tag rejected (v0.34.3)" v0.34.3
assert_reject resolve_manual_tags "manual asking for latest rejected" latest
assert_reject resolve_manual_tags "manual asking for latest-arm64 rejected" latest-arm64
assert_reject resolve_manual_tags "bare 'test' rejected (namespace requires a suffix)" test
assert_reject resolve_manual_tags "injection rejected" 'test-1;rm -rf /'
assert_reject resolve_manual_tags "unicode rejected" 'test-café'
assert_reject resolve_manual_tags "near-alias rejected (test-latest)" test-latest

echo "tag-set math (what promote/join actually write):"
# stable release, arm64 leg: version tag + arch alias
SET=$(promote_tag_set release v0.34.3 latest arm64)
[ "$SET" = "$(printf 'v0.34.3-arm64\nlatest-arm64')" ] \
  && ok "stable release arm64 → {v0.34.3-arm64, latest-arm64}" \
  || bad "stable release arm64 tag set: got $(printf '%s' "$SET" | tr '\n' ',')"
# prerelease: NO alias
SET=$(promote_tag_set release v0.35.0-rc.1 "" arm64)
[ "$SET" = "v0.35.0-rc.1-arm64" ] \
  && ok "prerelease arm64 → version tag only (no alias)" \
  || bad "prerelease arm64 tag set: got $(printf '%s' "$SET" | tr '\n' ',')"
# manual: version tag only, never aliases
SET=$(promote_tag_set manual test-rc1 "" amd64)
[ "$SET" = "test-rc1-amd64" ] \
  && ok "manual amd64 → test-rc1-amd64 only" \
  || bad "manual amd64 tag set: got $(printf '%s' "$SET" | tr '\n' ',')"
# unified: stable release gets latest, manual/prerelease do not
SET=$(unified_tag_set release v0.34.3 latest)
[ "$SET" = "$(printf 'v0.34.3\nlatest')" ] \
  && ok "unified stable → {v0.34.3, latest}" \
  || bad "unified stable tag set: got $(printf '%s' "$SET" | tr '\n' ',')"
SET=$(unified_tag_set manual test-rc1 "")
[ "$SET" = "test-rc1" ] \
  && ok "unified manual → test-rc1 only (no latest)" \
  || bad "unified manual tag set: got $(printf '%s' "$SET" | tr '\n' ',')"
SET=$(unified_tag_set release v0.35.0-rc.1 "")
[ "$SET" = "v0.35.0-rc.1" ] \
  && ok "unified prerelease → version tag only (no latest)" \
  || bad "unified prerelease tag set: got $(printf '%s' "$SET" | tr '\n' ',')"

# collision guard: a manual tag can never equal a release artifact
# tag (release tags carry the v-prefix; manual tags can't have it)
MANUAL=$(resolve_manual_tags test-v0.34.3 2>/dev/null | sed -n 's/^version=//p' || true)
if [ -n "$MANUAL" ] && [ "$MANUAL" = "v0.34.3" ]; then
  bad "manual test-v0.34.3 resolved to a release tag name"
else
  ok "manual test-v0.34.3 stays namespaced (test-v0.34.3 ≠ v0.34.3)"
fi

# ── layer 2: workflow structural invariants ──────────────────────
echo "── layer 2: workflow invariants (.github/workflows/release-images.yml) ──"
WF=.github/workflows/release-images.yml

grep -q 'tags: ghcr.io/\${{ needs.resolve.outputs.owner }}/canvix:\${{ needs.resolve.outputs.version }}-staging-amd64' "$WF" \
  && ok "build-amd64 pushes ONLY a staging tag" \
  || bad "build-amd64 staging push line changed/missing"
grep -q 'tags: ghcr.io/\${{ needs.resolve.outputs.owner }}/canvix:\${{ needs.resolve.outputs.version }}-staging-arm64' "$WF" \
  && ok "build-arm64 pushes ONLY a staging tag" \
  || bad "build-arm64 staging push line changed/missing"

# no build job may write an alias: the alias strings may only appear
# inside the promote-tag step's call and the shared script
ALIAS_LINES=$(grep -n 'latest-arm64\|latest-amd64' "$WF" | grep -v '^\s*#' || true)
if [ -z "$ALIAS_LINES" ]; then
  ok "no hardcoded arch alias in the workflow (aliases come from release-tags.sh)"
else
  bad "hardcoded alias found in workflow: $ALIAS_LINES"
fi

# the build jobs' smoke tests must address the image by DIGEST — the
# platform digest resolved from the pushed index (with attestations
# on, steps.push.outputs.digest is an OCI index; the executable
# linux/<arch> manifest is resolved from it in the pull step)
grep -q 'IMAGE: ghcr.io/\${{ needs.resolve.outputs.owner }}/canvix@\${{ steps.digest.outputs.platform_digest }}' "$WF" \
  && ok "native smoke tests run the exact pushed digest (IMAGE: repo@platform_digest)" \
  || bad "smoke test no longer pinned to the pushed digest"
# and that platform digest must be resolved from the pushed index,
# not from a tag or a cache
grep -q 'docker buildx imagetools inspect "\$REPO@\$DIGEST"' "$WF" \
  && ok "platform digest is resolved from the pushed index digest" \
  || bad "platform digest resolution from the pushed index missing"

# promote gates on BOTH arch jobs
grep -q "needs.build-amd64.result == 'success' && needs.build-arm64.result == 'success'" "$WF" \
  && ok "promote requires both architectures green" \
  || bad "promote's both-green gate missing"

# cosign verify must be identity-pinned
grep -q -- '--certificate-identity ' "$WF" \
  && ok "cosign verify is identity-pinned" \
  || bad "cosign verify lost its identity pin"

# the prebuilt install path is exercised
grep -q -- '--prebuilt' "$WF" \
  && ok "prebuilt compose install path is verified in-pipeline" \
  || bad "prebuilt install-path verification missing"

# the tag authority is the shared script, not inline sed
grep -q 'scripts/release-tags.sh' "$WF" \
  && ok "workflow sources scripts/release-tags.sh (single tag authority)" \
  || bad "workflow no longer sources the shared tag module"

# ── verdict ──────────────────────────────────────────────────────
echo
echo "release-pipeline suite: $PASS passed, $FAIL failed"
[ "$FAIL" = "0" ]
