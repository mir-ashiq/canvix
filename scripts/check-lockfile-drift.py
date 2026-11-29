#!/usr/bin/env python3
"""check-lockfile-drift.py — fail if bun.lock and package-lock.json
disagree with package.json or with each other.

The repo ships TWO lockfiles on purpose: package-lock.json (npm —
GitHub Actions, Docker, Vercel) and bun.lock (Bun — Cloudflare
Workers builds). Cloudflare installs with `bun install
--frozen-lockfile`, which compares package.json's `overrides` (and
dependencies) against the snapshot bun.lock saved at generation
time. A bun.lock regenerated with an older package.json — or never
regenerated after an override landed — passes every npm-based check
and then breaks the Cloudflare deployment with:

    error: lockfile had changes, but lockfile is frozen
    note: overrides in package.json changed since bun.lock was saved

That exact failure shipped once (PR #101's CI round: bun.lock
recorded 1 of 5 override entries, and resolved effect@3.21 /
glob→minimatch@10.2 while npm's overrides resolved 3.22.5 / 11.0.8).
This script catches all three drift classes BEFORE push, with no
install and no network:

  1. OVERRIDES SNAPSHOT — the `overrides` object saved in bun.lock
     must be semantically equal to package.json's `overrides`
     (bun.lock is JSONC; parsed with a comment/trailing-comma
     stripping pass).
  2. OVERRIDE RESOLUTIONS — each override spec must actually
     resolve: the overridden package's version in bun.lock must
     satisfy the override's semver range (e.g. the
     minimatch@^10.2.2 → ^11.0.8 override must leave no
     minimatch@10.x anywhere in bun.lock).
  3. CROSS-LOCKFILE PINS — every direct dependency and devDependency
     of package.json must resolve to the SAME version in
     package-lock.json and in bun.lock, so the npm-built artifacts
     and the Bun-built Cloudflare worker run the same code.

Usage: python3 scripts/check-lockfile-drift.py  (exit 1 on drift)
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PKG = json.loads((ROOT / "package.json").read_text())


def load_jsonc(path: Path):
    """bun.lock is JSONC: // comments and trailing commas are legal."""
    text = path.read_text()
    # strip // comments (bun.lock contains none today, but be safe)
    text = re.sub(r"^\s*//.*$", "", text, flags=re.M)
    # strip trailing commas before } or ]
    text = re.sub(r",(\s*[}\]])", r"\1", text)
    return json.loads(text)


def flatten_overrides(spec, prefix=""):
    """npm/bun override trees nest per-dependent; flatten to
    {dependent_path: {dep: spec}} with "" as the root."""
    flat = {}
    for key, value in spec.items():
        if isinstance(value, dict):
            flat.update(flatten_overrides(value, f"{prefix}{key}" if key != "." else prefix))
        else:
            flat.setdefault(prefix, {})[key] = value
    return flat


def semver_satisfies(version: str, spec: str) -> bool:
    """Minimal semver-range check for the shapes this repo uses:
    exact X.Y.Z, ^ ranges, and ~ ranges (no || or complex logic)."""
    spec = spec.strip()
    if spec in ("*", "latest"):
        return True
    m = re.fullmatch(r"[\^~]?\s*(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?", spec)
    if not m:
        return False  # complex spec — don't claim satisfaction
    want = tuple(int(m.group(i)) for i in (1, 2, 3))
    have_m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?", version)
    if not have_m:
        return False
    have = tuple(int(have_m.group(i)) for i in (1, 2, 3))
    if spec.startswith("^"):
        if have[0] != want[0]:
            return have > want
        return have >= want
    if spec.startswith("~"):
        return have[:2] == want[:2] and have >= want
    return have == want


def main() -> int:
    problems = []

    # ── 1. overrides snapshot ────────────────────────────────────
    bun = load_jsonc(ROOT / "bun.lock")
    pkg_overrides = PKG.get("overrides", {})
    bun_overrides = bun.get("overrides", {})
    # bun may key a whole-name override as {".": spec}; normalize
    norm_bun = {}
    for key, value in bun_overrides.items():
        if isinstance(value, dict):
            norm_bun[key] = {k: v for k, v in value.items() if k != "."} or value.get(".")
        else:
            norm_bun[key] = value
    norm_pkg = dict(pkg_overrides)

    if norm_bun != norm_pkg:
        for key in sorted(set(norm_pkg) | set(norm_bun)):
            if norm_pkg.get(key) != norm_bun.get(key):
                problems.append(
                    f"overrides drift: package.json has {key}={norm_pkg.get(key)!r} "
                    f"but bun.lock saved {norm_bun.get(key)!r} — regenerate bun.lock "
                    f"(bun install) after changing overrides"
                )

    # ── 2. override resolutions in bun.lock ──────────────────────
    # A selector like "minimatch@^10.2.2": "^11.0.8" only rewrites
    # edges whose DECLARED spec matches ^10.2.2; edges asking for a
    # different range (eslint's minimatch@^3.x) are untouched — that
    # is npm override semantics, not drift. So: find each dependent's
    # declared range in bun.lock and only check edges it covers.
    flat = flatten_overrides(pkg_overrides)
    # whole-name overrides stored by bun as {".": spec} carry their
    # own edge selector
    for dep, sel_spec, target in _name_selectors(bun_overrides):
        for (pkg_path, v) in _all_bun_versions(bun, dep):
            declared = _declared_spec(bun, pkg_path, dep)
            if declared is not None and semver_satisfies(declared, sel_spec):
                if not semver_satisfies(v, target):
                    problems.append(
                        f"override not applied: {pkg_path}@{v} (declared {declared}) "
                        f"is still in bun.lock but the override forces {target}"
                    )
    for dependent, deps in flat.items():
        for dep, spec in deps.items():
            for (pkg_path, v) in _all_bun_versions(bun, dep):
                # per-dependent override: only that dependent's edge is rewritten
                owner = pkg_path.rsplit("/", 1)[0] if "/" in pkg_path else ""
                if dependent and owner != dependent:
                    continue
                if not semver_satisfies(v, spec):
                    problems.append(
                        f"override not applied: {pkg_path}@{v} does not satisfy the "
                        f"override {spec} (from {dependent or 'root'}/{dep})"
                    )

    # ── 3. cross-lockfile pins ───────────────────────────────────
    npm_lock = json.loads((ROOT / "package-lock.json").read_text())
    for section in ("dependencies", "devDependencies"):
        for name, spec in PKG.get(section, {}).items():
            npm_v = (
                npm_lock.get("packages", {})
                .get(f"node_modules/{name}", {})
                .get("version")
            )
            m = re.search(
                rf'^\s*"{re.escape(name)}": \["{re.escape(name)}@([^"]+)"',
                (ROOT / "bun.lock").read_text(),
                flags=re.M,
            )
            bun_v = m.group(1) if m else None
            if npm_v is None or bun_v is None:
                problems.append(
                    f"{name}: not found in {'package-lock.json' if npm_v is None else 'bun.lock'}"
                )
            elif npm_v != bun_v:
                problems.append(
                    f"{name}: version drift — npm {npm_v} vs bun {bun_v}; "
                    f"align by regenerating bun.lock after `npm install` "
                    f"(bun imports npm's resolutions when bun.lock is deleted)"
                )

    if problems:
        for p in problems:
            print(f"::error file=bun.lock::{p}" if "bun" in p else f"::error::{p}")
        print(f"\nlockfile drift: {len(problems)} problem(s) — fix before pushing", file=sys.stderr)
        return 1
    print("lockfiles consistent: overrides snapshot, override resolutions, and cross-lockfile pins all match")
    return 0


def _all_bun_versions(bun, dep):
    """Yield (path, version) for every occurrence of dep in bun.lock's
    package table (top-level and nested like "glob/minimatch")."""
    for key, entry in bun.get("packages", {}).items():
        if key == dep or key.endswith(f"/{dep}"):
            if isinstance(entry, list) and entry:
                m = re.match(rf"{re.escape(dep)}@([\d.]+)", str(entry[0]))
                if m:
                    yield key, m.group(1)


def _name_selectors(bun_overrides):
    """Yield (dep, selector_spec, target) for whole-name override keys
    like "minimatch@^10.2.2": "^11.0.8" (bun stores the target under
    a "." key inside a dict)."""
    for key, value in bun_overrides.items():
        if isinstance(value, dict):
            target = value.get(".")
            if target and "@" in key:
                dep, sel = key.rsplit("@", 1)
                yield dep, sel, target


def _declared_spec(bun, pkg_path, dep):
    """The spec the OWNER of pkg_path declared for dep, from the
    owner's dependency entry in bun.lock's package table. Nested
    paths look like "glob/minimatch" (owner "glob"); top-level
    means the root package.json. Returns None when unknown."""
    owner = pkg_path.rsplit("/", 1)[0] if "/" in pkg_path else None
    table = bun.get("packages", {})
    if owner is None:
        for section in ("dependencies", "devDependencies", "optionalDependencies"):
            spec = PKG.get(section, {}).get(dep)
            if spec:
                return spec
        return None
    owner_entry = table.get(owner)
    if isinstance(owner_entry, list) and len(owner_entry) > 2 and isinstance(owner_entry[2], dict):
        deps = owner_entry[2]
        for section in ("dependencies", "optionalDependencies", "peerDependencies"):
            spec = deps.get(section, {}).get(dep)
            if spec:
                return spec
    return None


if __name__ == "__main__":
    sys.exit(main())
