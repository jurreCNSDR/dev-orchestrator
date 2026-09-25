# Dependency Advisory Validation

_Status: v0.0.1 release-validation procedure (issue #15)_

Closes the SEC-06 evidence gap in `docs/SECURITY-PERFORMANCE-REVIEW.md`:
`pnpm audit --prod` previously failed at the network layer, so no advisory
conclusion could be drawn. This document defines the repeatable check and
records its result.

## Procedure (network-enabled, clean machine)

Prerequisites: Node.js 20+, the repository-pinned pnpm 10.15.1, network
access to the npm registry and advisory databases, and Docker (for the
pinned OSV-Scanner image) or an OSV-Scanner v2 binary.

1. Clone fresh and check out the release-candidate SHA:
   ```bash
   git clone https://github.com/jurreCNSDR/dev-orchestrator.git
   cd dev-orchestrator
   git rev-parse HEAD
   sha256sum pnpm-lock.yaml
   ```
2. Install exactly the locked tree:
   ```bash
   corepack enable
   pnpm install --frozen-lockfile
   ```
3. Run the production advisory scan (lockfile-aware):
   ```bash
   pnpm audit --prod
   ```
4. Run the independent lockfile-aware scan (OSV database, different
   source from the npm registry audit):
   ```bash
   docker run --rm -v "$PWD":/src ghcr.io/google/osv-scanner:latest scan source -r /src --format json
   ```
   Record the image version/digest from:
   ```bash
   docker run --rm ghcr.io/google/osv-scanner:latest --version
   ```
5. Review supply-chain inputs:
   ```bash
   rg -n "resolution:.*(git\+|github:|tarball:http|link:|file:)" pnpm-lock.yaml
   rg -n "patchedDependencies:|overrides:|onlyBuiltDependencies:" pnpm-lock.yaml
   ls .npmrc pnpm-workspace.yaml 2>&1
   ```
   Confirm every locked `resolution:` is a registry `integrity` entry,
   and note any non-registry source, patch/override, custom registry, or
   unexpected install script before release sign-off. `prepare` /
   `prepublish` / `postpublish` in published manifests do not run on
   `pnpm install`; treat `preinstall` / `install` / `postinstall` as the
   install-time surface.
6. Record: tool names/versions, UTC date, checkout SHA, lockfile hash,
   exact commands, advisory reachability, exit status, and per-finding
   package/version/advisory-ID/severity. Summarize results; do not paste
   secrets or raw environment into tracked files.

## Release gate

- A failed or unreachable scan is **unverified**, never a pass.
- Any unresolved **critical/high** production advisory blocks release
  validation unless the owner explicitly accepts that specific finding
  with a recorded rationale.
- Record all unresolved findings and the owner disposition. Dependency
  upgrades are out of scope for the validation itself; file follow-up
  work instead of upgrading silently.

## Evidence — 2026-09-25

- Date (UTC): 2026-09-25T15:41:45Z
- Checkout SHA: `a6cd642ab01893f152cd6b1bfbdb5050a0fdc330`
- Lockfile: `pnpm-lock.yaml`, sha256
  `3667f7ff0241ff909284482e54f76afd9cad170718f1a22c0ff0a1c8ab5e7286`,
  lockfileVersion 9.0 (242 packages observed by OSV-Scanner)
- Tools: pnpm 10.15.1, node v25.3.0, OSV-Scanner 2.6.0
  (docker image `ghcr.io/google/osv-scanner:latest`,
  digest `sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa`,
  osv-scalibr 0.5.2)
- Note: the working tree contained one pre-existing unrelated
  modification (`docs/BACKLOG.md` checkbox state); `package.json` and
  `pnpm-lock.yaml` matched the recorded SHA.

### Results

- `pnpm audit --prod`: **clean** — "No known vulnerabilities found".
- `pnpm audit` (full tree, context only): 2 moderate findings, both the
  same advisory — GHSA-82fw-gwwq-j7x9 (CVE-2026-84373),
  `vitest@3.2.7` and `@vitest/mocker@3.2.7`.
- OSV-Scanner `scan source -r /src`: 242 packages, same single advisory
  — GHSA-82fw-gwwq-j7x9, severity MODERATE (CVSS 3.1 5.9, CWE-22):
  path-traversal / arbitrary file read via `@vitest/mocker` redirect
  mock. Affected range includes 2.1.0–4.1.x; fixed in 4.1.11 / 5.0.0.
  No critical/high findings in either scanner.

### Supply-chain review

- All locked `resolution:` entries are npm-registry `integrity`
  (sha512) entries; no git / GitHub / http-tarball / link / file source
  matched.
- No `.npmrc`, no `pnpm-workspace.yaml`, and no
  `patchedDependencies` / `overrides` / `onlyBuiltDependencies` in the
  lockfile.
- Direct production dependencies (4): `@octokit/rest`, `execa`,
  `yaml`, `zod`. Direct dev dependencies (8) include `vitest`.
  The repository's own `package.json` defines no lifecycle scripts.
- Transitive install-time surface: the only `postinstall` observed in
  installed manifests is `esbuild@0.28.2` (`node install.js`), pinned by
  integrity hash and installed through the same
  `pnpm install --frozen-lockfile` path CI uses. Remaining lifecycle
  keys found (`prepare`, `prepublish`, `postpublish`) do not execute on
  dependency install.

### Disposition

- Production advisory gate: **passes** (no prod findings).
- GHSA-82fw-gwwq-j7x9 is dev-only (`vitest`, not shipped), moderate
  severity, and exploitable only through a reachable dev-server socket;
  this repository runs `vitest run` one-shot with no exposed dev
  server. It does not trip the critical/high release block, but it is
  **unresolved**: no backport exists for the pinned 3.x line and the fix
  requires vitest >= 4.1.11. Upgrading is out of scope for #15.
- Required before v0.0.1 sign-off: explicit owner acceptance of this
  moderate dev-only finding in the release record (or a follow-up issue
  evaluating the vitest 4 upgrade). Re-run both scans if the release
  candidate lockfile changes.
