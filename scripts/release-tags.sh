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
    clean="test" # the documented default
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

  echo "mode=manual"
  echo "version=$clean"
  echo "aliases="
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
