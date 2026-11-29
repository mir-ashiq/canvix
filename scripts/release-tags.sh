#!/usr/bin/env bash
# release-tags.sh — the single tag-resolution authority for the
# release pipeline. Sourced by .github/workflows/release-images.yml
# and by the regression suites (scripts/test-release-pipeline.sh,
# src/lib/release-pipeline.test.ts), so the rules live in exactly one
# place and cannot drift between CI and the workflow.
#
# The release-safety contract this module enforces (born from the
# PR #101 review — every rule below closes a defect found there):
#
#   A. ARTIFACT IDENTITY — tags are never enough; the pipeline pushes
#      to staging tags, records the pushed DIGEST, and every later
#      step (smoke test, promotion, manifest join, signing) operates
#      on that digest. release_images() therefore returns digests,
#      not tags.
#   B. MANUAL NAMESPACE — a workflow_dispatch run may ONLY publish
#      tags in the test/dev namespace (test-*, dev-*). It can never
#      touch a version tag or any stable alias, even by asking for
#      one — ask-for-'0.34.3' is rejected, not honored.
#   C. ALIAS PROMOTION — stable aliases (latest, latest-amd64,
#      latest-arm64) exist ONLY in the promote stage, computed only
#      for a successful non-prerelease release, applied only after
#      both architectures passed their native smoke tests. No
#      per-arch job ever publishes an alias on its own.
#   D. VERSION TAGS — official releases keep their leading `v`
#      (v0.34.3, v0.34.3-arm64: the documented convention in
#      docs/DOCKER.md and the tag table in the README).
#   E. TAG OVERWRITE PROTECTION — an official version tag, once
#      published, is immutable. release_tags_exist()/assert_tags_absent
#      refuse to re-publish any existing official tag (unified or
#      per-arch) before the promote stage writes anything.
#   F. ALIAS MONOTONICITY — the latest* aliases only ever move
#      FORWARD. version_ge refuses to repoint them at an older
#      release than the one they currently serve.
#   G. NAMESPACE COLLISIONS — release tag names are constructed so a
#      prerelease can never collide with (or mask) an arch-specific
#      tag or a staging tag: the arch/staging suffixes are reserved
#      against prerelease slugs (assert_release_slug_safe).
#
# Public API (all functions print one KEY=VALUE per line for
# GITHUB_OUTPUT / test assertions):
#   resolve_release_tags <raw_tag> <is_prerelease>
#       → mode=release version=vX.Y.Z aliases=latest|'' … or exits 1
#   resolve_manual_tags <raw_tag>
#       → mode=manual version=test-<slug> aliases='' … or exits 1
# The exit path prints REASON=… so callers (and tests) can assert
# the exact rejection cause.

# The stable aliases the pipeline owns. Anything else asking to be
# published under these names is rejected.
RELEASE_STABLE_ALIASES="latest latest-amd64 latest-arm64"

# Manual builds land in this namespace: the sanitized tag must match
# ^(test|dev)- … so 'test', 'test-rc1', 'dev-build' are valid and
# '0.34.3', 'latest', 'v0.34.3' are not.
RELEASE_MANUAL_NAMESPACE_RE='^(test|dev)-'

_fail() {
  # print the machine-readable reason and fail the caller
  echo "REASON=$1"
  return 1
}

# strip whitespace, lowercase, collapse to the registry tag charset
_sanitize() {
  printf '%s' "$1" \
    | sed -E 's/^[[:space:]]+|[[:space:]]+$//g' \
    | tr '[:upper:]' '[:lower:]'
}

resolve_release_tags() {
  # $1 = the release's tag_name (e.g. v0.34.3), $2 = prerelease flag
  # ("true"/"false"). Official releases must be vX.Y.Z semver — the
  # documented tag convention; a release published under anything
  # else is a packaging error, not something to silently rename.
  local raw="$1" prerelease="${2:-false}"
  local clean
  clean=$(_sanitize "$raw")

  case "$clean" in
    v[0-9]*.[0-9]*.[0-9]*) ;; # v-prefixed semver-shaped — good
    *) _fail "release tag '$raw' is not vSemVer (expected vX.Y.Z, e.g. v0.34.3)"; return 1 ;;
  esac
  if ! printf '%s' "$clean" | grep -EqE '^v[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9]+([.-][a-z0-9]+)*)?$'; then
    _fail "release tag '$raw' is not vSemVer (expected vX.Y.Z[-prerelease], e.g. v0.34.3 or v0.35.0-rc.1)"
    return 1
  fi
  if [ ${#clean} -gt 64 ]; then
    _fail "tag too long (${#clean} > 64 chars)"; return 1
  fi
  # G. a prerelease slug must not collide with (or mask) an
  # arch-specific or staging tag: v0.35.0-rc.1-amd64 looks exactly
  # like a hypothetical release v0.35.0-rc.1's arch tag. The slug
  # after the semver core may not end in an arch or staging suffix.
  if ! assert_release_slug_safe "$clean"; then
    return 1
  fi

  # version tags keep the `v` (defect D: docs advertise v0.34.3-arm64)
  echo "mode=release"
  echo "version=$clean"
  if [ "$prerelease" = "true" ]; then
    # prereleases publish ONLY their immutable version tags — the
    # stable aliases stay on the last stable release
    echo "aliases="
  else
    echo "aliases=latest"
  fi
  return 0
}

resolve_manual_tags() {
  # $1 = the workflow_dispatch input. Manual builds are test/dev
  # builds: they publish ONLY into the test/dev namespace and NEVER
  # carry stable aliases (defects B and C).
  local raw="$1"
  local clean
  clean=$(_sanitize "$raw")

  if [ -z "$clean" ]; then
    # empty input (or whitespace) → the documented default manual tag.
    # NOTE: this is 'test-manual', NOT bare 'test' — the namespace
    # grammar requires a suffix after test-/dev-, and the old 'test'
    # fallback violated the module's own rule.
    clean="test-manual"
  fi

  if [ ${#clean} -gt 64 ]; then
    _fail "tag too long (${#clean} > 64 chars)"; return 1
  fi

  # namespace prefix present?
  if ! printf '%s' "$clean" | grep -EqE "$RELEASE_MANUAL_NAMESPACE_RE"; then
    _fail "manual tag '$raw' must start with test- or dev- (e.g. test-rc1) — manual runs cannot publish version tags or stable aliases"
    return 1
  fi
  # full grammar: namespace + [a-z0-9] groups joined by . _ -
  if ! printf '%s' "$clean" | grep -EqE "$RELEASE_MANUAL_NAMESPACE_RE"'[a-z0-9]+([._-][a-z0-9]+)*$'; then
    _fail "manual tag '$raw' contains characters outside [a-z0-9._-]"
    return 1
  fi
  # alias squatting inside the namespace is still rejected —
  # 'test-latest' would render as a confusing near-alias
  case "$clean" in
    test-latest|dev-latest|test-latest-*|dev-latest-*)
      _fail "manual tag '$clean' too close to the stable alias name"; return 1 ;;
  esac
  # ...and so is colliding with the pipeline's own internal tag
  # suffixes: a manual 'test-foo-staging-unified' would overwrite the
  # staging-unified candidate of manual version 'test-foo' (guard G)
  if ! assert_release_slug_safe "$clean"; then
    return 1
  fi

  echo "mode=manual"
  echo "version=$clean"
  echo "aliases="
  return 0
}

# ── G. prerelease/arch/staging collision guard ───────────────────
# The suffixes the pipeline itself appends to version tags. A
# release (or manual) tag whose slug ends in one of these would
# produce arch/staging tags indistinguishable from another
# version's, so such slugs are rejected at resolve time.
RELEASE_RESERVED_SUFFIXES="amd64 arm64 staging"

assert_release_slug_safe() {
  # $1 = the full version tag (release vSemVer or manual test-/dev-
  # name). Strips the vX.Y.Z core if present; whatever remains (the
  # slug, including the whole name for manual tags) may not END in a
  # reserved word, and may not end in the compound 'staging-unified'
  # — those are the shapes the pipeline itself appends:
  # <version>-amd64, <version>-staging-amd64,
  # <version>-staging-unified. 'v0.35.0-rc.1-amd64' would collide
  # with release v0.35.0-rc.1's arch tag; 'test-foo-staging-unified'
  # would collide with manual version test-foo's candidate tag. A
  # reserved word in the MIDDLE (test-arm64-check, rc.1-amd64-fix)
  # collides with nothing and is allowed.
  local clean="$1"
  local slug
  slug=$(printf '%s' "$clean" | sed -E 's/^v[0-9]+\.[0-9]+\.[0-9]+//')
  [ -z "$slug" ] && return 0 # stable release — no slug, no collision
  slug=$(printf '%s' "$slug" | sed -E 's/^[-.]//')

  case "$slug" in
    *-staging-unified|*.staging-unified)
      _fail "tag '$clean' ends in the reserved compound 'staging-unified' (another version's unified candidate tag)"
      return 1 ;;
  esac
  local last
  last=$(printf '%s' "$slug" | sed -E 's/.*[.-]//')
  for reserved in $RELEASE_RESERVED_SUFFIXES; do
    if [ "$last" = "$reserved" ]; then
      _fail "tag '$clean' ends in the reserved suffix '$reserved' — its arch/staging tags would be indistinguishable from another version's (rename it, e.g. append -fix)"
      return 1
    fi
  done
  return 0
}

# ── E. tag-exists guard ──────────────────────────────────────────
# official_tags_for <mode> <version> <aliases>
#   → the complete set of OFFICIAL tags a promote would write,
#     EXCLUDING the internal staging tags (those are expected to
#     exist and be overwritten between runs).
official_tags_for() {
  local mode="$1" version="$2" aliases="$3"
  local tags=""
  tags="$version"
  tags="$tags ${version}-amd64 ${version}-arm64"
  if [ "$mode" = "release" ] && [ "$aliases" = "latest" ]; then
    tags="$tags latest latest-amd64 latest-arm64"
  fi
  printf '%s' "$tags"
}

# assert_tags_absent <tag>… — fails with REASON if ANY argument is
# non-empty; the caller (workflow) feeds it the tags that ALREADY
# EXIST in the registry, queried via `docker buildx imagetools
# inspect`. Kept as pure logic so the regression suite can drive it
# without a registry: pass the simulated existing tags as arguments.
assert_tags_absent() {
  local existing
  for existing in "$@"; do
    [ -z "$existing" ] && continue
    _fail "official tag '$existing' already exists in the registry — refusing to overwrite it (official version tags are immutable; bump the version or delete the tag manually if it is truly wrong)"
    return 1
  done
  return 0
}

# ── F. latest-alias monotonicity ─────────────────────────────────
# version_ge <candidate> <current> — succeeds if candidate >=
# current in vSemVer order (core only: prereleases never move the
# aliases anyway, so the comparison is stable-vs-stable). Exits 1
# with REASON when current is NEWER — the case that must be refused.
version_ge() {
  local candidate="$1" current="$2"
  local cp ap mi ca aa mj
  cp=$(printf '%s' "$candidate" | sed -E 's/^v([0-9]+)\..*/\1/')
  ap=$(printf '%s' "$candidate" | sed -E 's/^v[0-9]+\.([0-9]+)\..*/\1/')
  mi=$(printf '%s' "$candidate" | sed -E 's/^v[0-9]+\.[0-9]+\.([0-9]+).*/\1/')
  ca=$(printf '%s' "$current" | sed -E 's/^v([0-9]+)\..*/\1/')
  aa=$(printf '%s' "$current" | sed -E 's/^v[0-9]+\.([0-9]+)\..*/\1/')
  mj=$(printf '%s' "$current" | sed -E 's/^v[0-9]+\.[0-9]+\.([0-9]+).*/\1/')

  if [ "$cp" -lt "$ca" ] || { [ "$cp" -eq "$ca" ] && [ "$ap" -lt "$aa" ]; } || { [ "$cp" -eq "$ca" ] && [ "$ap" -eq "$aa" ] && [ "$mi" -lt "$mj" ]; }; then
    _fail "refusing to move the latest aliases backwards: candidate $candidate is older than the currently served $current"
    return 1
  fi
  return 0
}

# The complete set of tags a promote stage may publish for a given
# mode/version/aliases — the exhaustive list, so the regression
# suite can assert tag collisions and alias isolation exactly.
#   promote_tag_set <mode> <version> <aliases> <arch>
#     → prints one tag per line (arch-specific job context)
promote_tag_set() {
  local mode="$1" version="$2" aliases="$3" arch="$4"
  # the immutable per-arch version tag, always
  echo "${version}-${arch}"
  # arch alias (latest-arm64 / latest-amd64) only on stable releases
  if [ "$mode" = "release" ] && [ "$aliases" = "latest" ]; then
    echo "latest-${arch}"
  fi
}

# The unified manifest tags (join stage): the plain version tag, and
# `latest` only on stable releases.
unified_tag_set() {
  local mode="$1" version="$2" aliases="$3"
  echo "$version"
  if [ "$mode" = "release" ] && [ "$aliases" = "latest" ]; then
    echo "latest"
  fi
}
