#!/usr/bin/env python3
"""verify-unified-manifest.py — the structured assertion the release
workflow's promote stage runs against the unified multi-arch index
(PR #101 review finding 6 + round-2 duplicate-platform rejection).

Reads the imagetools inspect JSON (the .Manifest.Manifests array)
from stdin; AMD64_DIGEST / ARM64_DIGEST must carry the exact
smoke-tested platform digests. Exits non-zero with ::error::
annotations on any violation:

  - a duplicate (os, architecture) image entry — exactly one image
    manifest per platform is required
  - linux/amd64 or linux/arm64 not mapping to the verified digest
  - any platform other than the expected two
  - a missing SBOM/provenance attestation manifest for either arch

The release suite (scripts/test-release-pipeline.sh) drives this
same script with fixture JSON, so the tested assertion IS the
production assertion — no drift.
"""
import json
import os
import sys
from collections import defaultdict

entries = json.loads(sys.stdin.read().strip())
amd64 = os.environ.get('AMD64_DIGEST', '')
arm64 = os.environ.get('ARM64_DIGEST', '')

images: dict = defaultdict(list)
attestations = set()
for m in entries:
    ann = m.get('annotations') or {}
    if ann.get('vnd.docker.reference.type') == 'attestation-manifest':
        attestations.add(ann.get('vnd.docker.reference.digest'))
        continue
    p = m.get('platform') or {}
    images[(p.get('os'), p.get('architecture'))].append(m['digest'])

problems = []
for platform, digests in sorted(images.items()):
    if len(digests) > 1:
        problems.append(
            f"duplicate platform entry {platform}: {digests} — exactly one image manifest per platform is required"
        )
if images.get(('linux', 'amd64'), [None])[0] != amd64:
    problems.append(f"linux/amd64 → {images.get(('linux', 'amd64'))}, expected {amd64}")
if images.get(('linux', 'arm64'), [None])[0] != arm64:
    problems.append(f"linux/arm64 → {images.get(('linux', 'arm64'))}, expected {arm64}")
if len(images) != 2:
    problems.append(f"expected exactly 2 image platforms, found {sorted(map(str, images))}")
for d in (amd64, arm64):
    if d not in attestations:
        problems.append(f"no attestation manifest references {d}")

if problems:
    for p in problems:
        print(f"::error::{p}")
    sys.exit(1)

print(f"verified: linux/amd64 → {amd64}")
print(f"verified: linux/arm64 → {arm64}")
print("verified: no duplicate platform entries")
print("verified: SBOM/provenance attestations present for both architectures")
