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

# ── round-2 guards: empty fallback, reserved suffixes, immutability,
# monotonicity ────────────────────────────────────────────────────
echo "round-2 guards (fallback, reserved suffixes, immutability, monotonicity):"

# empty/whitespace manual input falls back to the namespace-legal default
FALLBACK=$(resolve_manual_tags "" | sed -n 's/^version=//p')
[ "$FALLBACK" = "test-manual" ] \
  && ok "empty manual input falls back to test-manual (namespace-legal)" \
  || bad "empty manual fallback is '$FALLBACK', expected test-manual"
FALLBACK=$(resolve_manual_tags "   " | sed -n 's/^version=//p')
[ "$FALLBACK" = "test-manual" ] \
  && ok "whitespace-only manual input falls back to test-manual" \
  || bad "whitespace fallback is '$FALLBACK', expected test-manual"

# reserved suffixes: a release slug ending in amd64/arm64/staging
# would collide with another version's arch/staging tags
assert_reject resolve_release_tags "prerelease slug ending in -amd64 rejected" v0.35.0-rc.1-amd64 true
assert_reject resolve_release_tags "prerelease slug ending in -arm64 rejected" v0.35.0-rc.2-arm64 true
assert_reject resolve_release_tags "prerelease slug ending in -staging rejected" v0.35.0-staging true
assert_reject resolve_release_tags "stable-looking slug ending in -amd64 rejected" v0.35.0-amd64 false
assert_accept resolve_release_tags "prerelease with embedded (not final) arch word accepted" v0.35.0-amd64-fix true
assert_accept resolve_release_tags "plain prerelease still accepted" v0.35.0-rc.1 true
assert_reject resolve_manual_tags "manual tag colliding with staging-unified rejected" test-foo-staging-unified
assert_reject resolve_manual_tags "manual tag ending in -staging rejected" dev-probe-staging
assert_accept resolve_manual_tags "manual tag with non-final arch word accepted" test-arm64-check

# official-tag immutability: assert_tags_absent fails on any existing tag
assert_accept assert_tags_absent "no existing tags → guard passes" ""
out=$(assert_tags_absent "v0.34.3" "v0.34.3-amd64") && rc=0 || rc=1
[ "$rc" = "1" ] && printf '%s' "$out" | grep -q "v0.34.3'" \
  && ok "existing official tag → guard refuses with the tag name" \
  || bad "assert_tags_absent did not refuse v0.34.3 (rc=$rc out=$out)"

# official_tags_for: the exact set the immutability guard protects
SET=$(official_tags_for release v0.34.3 latest)
[ "$SET" = "v0.34.3 v0.34.3-amd64 v0.34.3-arm64 latest latest-amd64 latest-arm64" ] \
  && ok "official_tags_for stable release: version+arch+aliases" \
  || bad "official_tags_for stable: got '$SET'"
SET=$(official_tags_for release v0.35.0-rc.1 "")
[ "$SET" = "v0.35.0-rc.1 v0.35.0-rc.1-amd64 v0.35.0-rc.1-arm64" ] \
  && ok "official_tags_for prerelease: version+arch only (no aliases)" \
  || bad "official_tags_for prerelease: got '$SET'"

# latest-alias monotonicity: version_ge refuses to go backwards
assert_accept version_ge "newer patch moves latest forward" v0.34.4 v0.34.3
assert_accept version_ge "same version re-release allowed (idempotent)" v0.34.3 v0.34.3
assert_accept version_ge "major bump allowed" v1.0.0 v0.34.3
assert_reject version_ge "older patch refused" v0.34.2 v0.34.3
assert_reject version_ge "older minor refused" v0.33.9 v0.34.3
assert_reject version_ge "older major refused" v0.9.9 v1.0.0

# ── layer 1b: the duplicate-platform manifest assertion, driven the
# same way the workflow drives it (python over inspect JSON) ──────
echo "manifest assertion fixtures (duplicate platforms rejected):"
run_manifest_check() {
  # $1 = JSON entries, $2/$3 = expected platform digests — the SAME
  # script the workflow's promote step runs, so the fixture tests
  # the production assertion, not a copy of it
  printf '%s' "$1" | AMD64_DIGEST="$2" ARM64_DIGEST="$3" python3 scripts/verify-unified-manifest.py
}
GOOD='[{"digest":"sha256:aaa","platform":{"os":"linux","architecture":"amd64"}},{"digest":"sha256:bbb","platform":{"os":"linux","architecture":"arm64"}},{"digest":"sha256:att1","annotations":{"vnd.docker.reference.type":"attestation-manifest","vnd.docker.reference.digest":"sha256:aaa"}},{"digest":"sha256:att2","annotations":{"vnd.docker.reference.type":"attestation-manifest","vnd.docker.reference.digest":"sha256:bbb"}}]'
run_manifest_check "$GOOD" sha256:aaa sha256:bbb >/dev/null 2>&1 \
  && ok "well-formed 2-platform index with attestations passes" \
  || bad "well-formed index failed the structured check"
DUP='[{"digest":"sha256:aaa","platform":{"os":"linux","architecture":"amd64"}},{"digest":"sha256:ccc","platform":{"os":"linux","architecture":"amd64"}},{"digest":"sha256:bbb","platform":{"os":"linux","architecture":"arm64"}},{"digest":"sha256:att1","annotations":{"vnd.docker.reference.type":"attestation-manifest","vnd.docker.reference.digest":"sha256:aaa"}},{"digest":"sha256:att2","annotations":{"vnd.docker.reference.type":"attestation-manifest","vnd.docker.reference.digest":"sha256:bbb"}}]'
run_manifest_check "$DUP" sha256:aaa sha256:bbb >/dev/null 2>&1 \
  && bad "duplicate linux/amd64 entry was NOT rejected" \
  || ok "duplicate platform entry rejected by the structured check"
WRONG='[{"digest":"sha256:xxx","platform":{"os":"linux","architecture":"amd64"}},{"digest":"sha256:bbb","platform":{"os":"linux","architecture":"arm64"}},{"digest":"sha256:att1","annotations":{"vnd.docker.reference.type":"attestation-manifest","vnd.docker.reference.digest":"sha256:xxx"}},{"digest":"sha256:att2","annotations":{"vnd.docker.reference.type":"attestation-manifest","vnd.docker.reference.digest":"sha256:bbb"}}]'
run_manifest_check "$WRONG" sha256:aaa sha256:bbb >/dev/null 2>&1 \
  && bad "wrong amd64 digest mapping was NOT rejected" \
  || ok "wrong platform→digest mapping rejected"
NOATT='[{"digest":"sha256:aaa","platform":{"os":"linux","architecture":"amd64"}},{"digest":"sha256:bbb","platform":{"os":"linux","architecture":"arm64"}}]'
run_manifest_check "$NOATT" sha256:aaa sha256:bbb >/dev/null 2>&1 \
  && bad "missing attestations were NOT rejected" \
  || ok "missing attestation manifests rejected"

# ── layer 2: workflow structural invariants ──────────────────────
echo "── layer 2: workflow invariants (.github/workflows/release-images.yml) ──"
WF=.github/workflows/release-images.yml

# MID-PROMOTE FAILURE SAFETY (review round 2): if signing, manifest
# verification or the install test fails, the stable aliases must be
# untouched. That is guaranteed structurally: the ONLY step that may
# write official tags / aliases is the publish step, and it runs
# strictly after the three verification steps. Assert the ordering
# plus that each verification step precedes publish.
publish_line=$(grep -n "name: Publish official tags & stable aliases" "$WF" | cut -d: -f1)
sign_line=$(grep -n "name: Sign & verify the candidate artifacts" "$WF" | cut -d: -f1)
verify_line=$(grep -n "name: Verify the candidate manifest (structured)" "$WF" | cut -d: -f1)
install_line=$(grep -n "Anonymous pull & prebuilt-compose install-path verification (candidate)" "$WF" | cut -d: -f1)
guard_line=$(grep -n "name: Check tag availability & latest-alias monotonicity" "$WF" | cut -d: -f1)
candidate_line=$(grep -n "name: Join the unified candidate under a staging tag" "$WF" | cut -d: -f1)
if [ -n "$publish_line" ] && [ -n "$sign_line" ] && [ "$sign_line" -lt "$publish_line" ]; then
  ok "signing runs before any official tag is written (sign@$sign_line < publish@$publish_line)"
else
  bad "signing must precede the publish step (sign@$sign_line publish@$publish_line)"
fi
if [ -n "$publish_line" ] && [ -n "$verify_line" ] && [ "$verify_line" -lt "$publish_line" ]; then
  ok "manifest verification runs before any official tag is written"
else
  bad "manifest verification must precede the publish step"
fi
if [ -n "$publish_line" ] && [ -n "$install_line" ] && [ "$install_line" -lt "$publish_line" ]; then
  ok "prebuilt install test runs before any official tag is written"
else
  bad "install-path verification must precede the publish step"
fi
if [ -n "$publish_line" ] && [ -n "$guard_line" ] && [ "$guard_line" -lt "$publish_line" ]; then
  ok "immutability & monotonicity guards run before any official tag is written"
else
  bad "guards must precede the publish step"
fi
if [ -n "$candidate_line" ] && [ -n "$publish_line" ] && [ "$candidate_line" -lt "$publish_line" ]; then
  ok "the unified index is joined under a STAGING tag first"
else
  bad "the candidate join must precede the publish step"
fi

# the publish step is the ONLY writer of official tags: every other
# imagetools create in the workflow must target staging tags only
# (comments excluded — only executable command lines count)
# the --tag argument may sit on a continuation line, so examine
# each create's two following lines for the staging-unified marker
non_staging_creates=""
while IFS=: read -r ln rest; do
  [ "$ln" -ge "$publish_line" ] && continue
  printf '%s' "$rest" | grep -q "staging-unified" && continue
  ctx=$(sed -n "$((ln+1)),$((ln+3))p" "$WF")
  printf '%s' "$ctx" | grep -q "staging-unified" && continue
  non_staging_creates="$non_staging_creates $ln:$rest"
done < <(grep -n "imagetools create" "$WF" | grep -vE '^[0-9]+:\s*#' || true)
if [ -z "$non_staging_creates" ]; then
  ok "no imagetools create before publish targets a non-staging tag"
else
  bad "official tag written before the publish step: $non_staging_creates"
fi

# the guards themselves must exist and refuse (not warn)
grep -q "assert_tags_absent" "$WF" \
  && ok "immutability guard wired (assert_tags_absent in the workflow)" \
  || bad "immutability guard missing from the workflow"
grep -q "version_ge" "$WF" \
  && ok "monotonicity guard wired (version_ge in the workflow)" \
  || bad "monotonicity guard missing from the workflow"

# the published unified tag must be asserted byte-identical to the
# signed candidate — the signature covers exactly the published bytes
grep -q 'PUBLISHED=.*imagetools inspect' "$WF" && grep -q '"\$PUBLISHED" = "\$CANDIDATE"' "$WF" \
  && ok "publish asserts byte-identity with the signed candidate" \
  || bad "publish no longer asserts candidate byte-identity"

# the structured verification must run the shared script (no drift
# between the production assertion and the tested one)
grep -q "python3 scripts/verify-unified-manifest.py" "$WF" \
  && ok "structured verification uses the shared assertion script" \
  || bad "workflow no longer uses scripts/verify-unified-manifest.py"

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
