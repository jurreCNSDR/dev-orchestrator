# Dependency Advisory Validation

_Status: v0.0.1 release-validation procedure (issue #15)_

Closes the SEC-06 evidence gap in `docs/SECURITY-PERFORMANCE-REVIEW.md`:
`pnpm audit --prod` previously failed at the network layer, so no advisory
conclusion could be drawn. This document defines the repeatable check and
records its results.

## Procedure (network-enabled, clean machine)

Prerequisites: Node.js 20+, the repository-pinned pnpm 10.15.1, network
access to the npm registry and advisory databases, and Docker (for the
pinned OSV-Scanner image) or an OSV-Scanner v2 binary. On macOS,
`shasum -a 256` replaces `sha256sum` below.

The candidate SHA and expected lockfile hash come from the release record
(or PR description) for the candidate under validation. Verify the lockfile
hash against the candidate commit itself:

```bash
git show <candidate-SHA>:pnpm-lock.yaml | sha256sum
```

1. Check out the exact candidate and snapshot pre-scan integrity:
   ```bash
   git clone https://github.com/jurreCNSDR/dev-orchestrator.git
   cd dev-orchestrator
   git fetch origin <candidate-SHA>
   git checkout --detach <candidate-SHA>
   test "$(git rev-parse HEAD)" = "<candidate-SHA>"
   git status --short
   sha256sum pnpm-lock.yaml
   ```
   The tracked working tree must be clean (`git status --short` empty)
   before proceeding; if it is not, stop. Record HEAD SHA, status output,
   and lockfile hash as the pre-scan snapshot.
2. Install exactly the locked tree:
   ```bash
   corepack enable
   pnpm install --frozen-lockfile
   ```
3. Run the production advisory scan (lockfile-aware). Capture the exit
   status immediately — do not pipe scanner output through `head`/`tee`
   when capturing it. Keep scanner outputs outside the checkout:
   ```bash
   pnpm audit --prod > /tmp/pnpm-audit-prod.txt 2>&1; prod_status=$?
   echo "pnpm audit --prod exit: $prod_status"
   cat /tmp/pnpm-audit-prod.txt
   ```
4. Run the independent lockfile-aware scan (OSV database, different
   source from the npm registry audit) using the approved immutable
   image, with the checkout mounted read-only and repository-local
   scanner configuration neutralized. OSV-Scanner consumes
   `osv-scanner.toml` files from the scanned tree (`IgnoredVulns`,
   `PackageOverrides`), which could otherwise suppress findings without
   owner acceptance — so the scan must use an explicit trusted config
   stored outside the checkout. Upstream semantics: `--config` applies
   that file to all parsed inputs and ignores `osv-scanner.toml` in all
   directories. The config path is container-local, hence the second
   mount:
   ```bash
   printf '' > /tmp/osv-scanner-release.toml
   sha256sum /tmp/osv-scanner-release.toml
   docker run --rm -v "$PWD":/src:ro -v /tmp/osv-scanner-release.toml:/cfg/osv-scanner-release.toml:ro ghcr.io/google/osv-scanner@sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa scan source -r /src --config /cfg/osv-scanner-release.toml --format json > /tmp/osv-scan.json 2>/tmp/osv-scan.stderr; osv_status=$?
   echo "osv-scanner exit: $osv_status"
   cat /tmp/osv-scan.stderr
   ```
   The trusted config is an empty file (no suppressions, no overrides);
   record its hash. Never point `--config` at a file inside the
   checkout: the candidate under validation must not control scanner
   policy.
   Record the actual image identity (not just `--version` output):
   ```bash
   docker image inspect ghcr.io/google/osv-scanner@sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa --format '{{.Id}} {{index .RepoDigests 0}}'
   docker run --rm ghcr.io/google/osv-scanner@sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa --version
   ```
   If the recorded digest cannot be retrieved or reports an unexpected
   scanner version, stop and investigate. Do not substitute a
   "closest" image: selecting a replacement requires verifying a
   specific immutable image, documenting the scanner change, and
   collecting new evidence. Never rewrite a historical record to match
   a new scanner.
5. Inventory scanner-suppression configuration in the candidate:
   ```bash
   git ls-files '*osv-scanner.toml'
   find . -maxdepth 2 -name 'osv-scanner.toml' -not -path './node_modules/*'
   ```
   The `--config` override above makes any such file inert for the
   scan, but unexpected presence is itself a finding: record every
   match and its contents in the evidence. Each effective suppression
   (`IgnoredVulns`, `PackageOverrides`) must match a recorded owner
   acceptance; an unaccepted suppression blocks release validation the
   same way an unaccepted finding does.
6. Review supply-chain inputs:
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
7. Re-verify integrity across the full sequence and compare against the
   pre-scan snapshot:
   ```bash
   git rev-parse HEAD
   git status --short
   sha256sum pnpm-lock.yaml
   ```
   HEAD, working-tree status, and lockfile hash must match the pre-scan
   snapshot. Any drift invalidates the record.
8. Record: tool names/versions, UTC date, candidate SHA, lockfile hash,
   pre/post integrity snapshots, exact commands, trusted scanner-config
   identity, suppression inventory, advisory reachability,
   each scanner's exit status, completion markers (see below), and
   per-finding package/version/advisory-ID/severity. Summarize results;
   do not paste secrets or raw environment into tracked files.

## Exit-code semantics and execution failures

Advisory scanners can return nonzero when they successfully discover
vulnerabilities, so a nonzero status alone is neither a pass nor a
failure. Verified for the pinned tools in this repository:

- pnpm 10.15.1 `audit`: exit 1 was observed when advisories were
  present; exit 0 with "No known vulnerabilities found" means a clean
  result.
- OSV-Scanner 2.6.0: exit 1 was observed when vulnerabilities were
  present. Treat exit 0 as clean only together with the completion
  marker below.

Apply the severity gate only after confirming complete successful
analysis from each scanner: pnpm audit ran to completion and printed its
result summary; OSV-Scanner printed its `Scanned <lockfile> file and
found N packages` completion line. Network errors, partial scans,
parsing failures, and other execution failures remain **unverified** —
never a pass — regardless of whether partial findings were also
returned. A failed or unreachable scan is **unverified**, never a pass.

## Release gate

- Any unresolved **critical/high** finding from either required scanner
  — production or development dependencies — blocks release validation
  unless the owner explicitly accepts that specific finding with a
  recorded rationale. Development dependencies execute during
  repository validation, so they are inside the gate, not outside it.
- Exposure arguments (dev-only, unreachable server) are grounds for an
  acceptance rationale, not an automatic pass.
- The general gate threshold is critical/high. The known moderate Vitest
  finding below additionally requires documented owner disposition
  before v0.0.1 sign-off (see Disposition); this does not make every
  moderate finding severity-blocking.
- Record all unresolved findings and the owner disposition. Dependency
  upgrades are out of scope for the validation itself; file follow-up
  work instead of upgrading silently.

## Evidence — 2026-09-25 (original run)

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
- Exit statuses from this run were **not retained** (output was piped
  when captured, so no per-scanner status can be honestly attributed
  here). See the new record below for statuses.

### Results (original run)

- `pnpm audit --prod`: **clean** — "No known vulnerabilities found".
- `pnpm audit` (full tree, context only): 2 moderate findings, both the
  same advisory — GHSA-82fw-gwwq-j7x9 (CVE-2026-84373),
  `vitest@3.2.7` and `@vitest/mocker@3.2.7`.
- OSV-Scanner `scan source -r /src` (mutable `:latest`, read-write
  mount — superseded by the hardened procedure above): 242 packages,
  same single advisory — GHSA-82fw-gwwq-j7x9, severity MODERATE
  (CVSS 3.1 5.9, CWE-22): path-traversal / arbitrary file read via
  `@vitest/mocker` redirect mock. Affected range includes 2.1.0–4.1.x;
  fixed in 4.1.11 / 5.0.0. No critical/high findings in either scanner.

## Evidence — 2026-09-25 (validation record, hardened procedure —
procedural deviation: non-clean start)

- Procedural deviation: the pre-scan `git status --short` was not empty
  (pre-existing unrelated `M docs/BACKLOG.md`), violating step 1's
  clean-start requirement. This record supports advisory observations
  for the recorded dependency inputs but does not demonstrate
  end-to-end execution of the prescribed procedure; see the clean
  detached-checkout record below for that.
- Date (UTC): 2026-09-25T20:28:02Z–20:28:45Z
- Candidate SHA: `bcfb94f8d1bd0da069514110bf65dc5235c74aba`
  (dependency inputs identical to `a6cd642`; only documentation changed)
- Pre-scan snapshot: HEAD `bcfb94f8d1bd0da069514110bf65dc5235c74aba`,
  `git status --short` showed only the pre-existing unrelated
  `M docs/BACKLOG.md`, lockfile sha256
  `3667f7ff0241ff909284482e54f76afd9cad170718f1a22c0ff0a1c8ab5e7286`.
  `package.json` and `pnpm-lock.yaml` matched HEAD (`git diff
  --name-only -- package.json pnpm-lock.yaml` empty).
- Tools: pnpm 10.15.1, node v25.3.0, OSV-Scanner 2.6.0 via immutable
  `ghcr.io/google/osv-scanner@sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa`
  (verified retrievable, `--version` reports 2.6.0 / osv-scalibr 0.5.2;
  `docker image inspect` confirms image ID
  `sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa`),
  checkout mounted `:ro`, scanner outputs written to `/tmp` outside the
  checkout.
- Post-scan snapshot: HEAD, status, and lockfile hash all match the
  pre-scan snapshot — no drift across the sequence.

### Results (validation record)

- `pnpm audit --prod`: exit **0** — "No known vulnerabilities found".
- `pnpm audit` (full tree, context only): exit **1** — same 2 moderate
  findings, GHSA-82fw-gwwq-j7x9 (CVE-2026-84373), `vitest@3.2.7` and
  `@vitest/mocker@3.2.7`.
- OSV-Scanner (pinned digest, `:ro` mount): exit **1** — completion
  marker `Scanned /src/pnpm-lock.yaml file and found 242 packages`;
  same single advisory, GHSA-82fw-gwwq-j7x9, severity MODERATE, in
  `vitest@3.2.7` and `@vitest/mocker@3.2.7`. No critical/high findings
  in either scanner. (This run predates the `--config` override; the
  clean record below uses it.)

## Evidence — 2026-09-25 (clean detached-checkout record, full procedure)

- Date (UTC): 2026-09-25T20:35:36Z–20:35:57Z
- Method: isolated detached worktree (`git worktree add --detach
  /tmp/dev-orch-validate 407bb54`), removed after the run, leaving the
  existing working tree undisturbed.
- Candidate SHA: `407bb54be9f0332740b8c59bdee68a3a9b5d4d42`
  (dependency inputs identical to `a6cd642`; only documentation changed
  since).
- Pre-scan snapshot: HEAD `407bb54`, `git status --short` empty
  (clean start satisfied), lockfile sha256
  `3667f7ff0241ff909284482e54f76afd9cad170718f1a22c0ff0a1c8ab5e7286`.
- Install: `pnpm install --frozen-lockfile`, exit **0**.
- Tools: pnpm 10.15.1, node v25.3.0, OSV-Scanner 2.6.0 via immutable
  `ghcr.io/google/osv-scanner@sha256:afd838850ac1a0fcc15ff4a041dc9ba11123c3f0d2666217a5f0fcf9222b55fa`
  with trusted empty `--config` (sha256 of empty file,
  `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`),
  checkout mounted `:ro`, scanner outputs in `/tmp` outside the
  checkout.
- Suppression inventory: `git ls-files '*osv-scanner.toml'` and the
  filesystem check both return nothing — no repo-local suppression
  config exists, so there are no suppressed findings and no
  suppression acceptances to record.
- Override verification (synthetic, outside the checkout): a scratch
  copy of the lockfile plus a decoy `osv-scanner.toml` ignoring
  GHSA-82fw-gwwq-j7x9 scans exit **0** with no findings without
  `--config` (the bypass), and exit **1** with the advisory present
  with the trusted `--config` (the fix). Scratch data removed.
- Post-scan snapshot: HEAD, status, and lockfile hash all match the
  pre-scan snapshot — no drift across install, both scans, and review.

### Results (clean record)

- `pnpm audit --prod`: exit **0** — "No known vulnerabilities found".
- OSV-Scanner (pinned digest, `:ro` mount, trusted `--config`): exit
  **1** — completion marker `Scanned /src/pnpm-lock.yaml file and
  found 242 packages`; same single advisory, GHSA-82fw-gwwq-j7x9,
  severity MODERATE, in `vitest@3.2.7` and `@vitest/mocker@3.2.7`. No
  critical/high findings in either scanner.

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

- Production advisory gate: **passes** (no prod findings in any
  record).
- Full-lockfile gate: no critical/high in any record. No unaccepted
  suppressions: no repo-local scanner config exists in the candidate. GHSA-82fw-gwwq-j7x9
  is dev-only (`vitest`, not shipped), moderate severity, and exploitable
  only through a reachable dev-server socket; this repository runs
  `vitest run` one-shot with no exposed dev server. It is **unresolved**:
  no backport exists for the pinned 3.x line and the fix requires vitest
  >= 4.1.11. Upgrading is out of scope for #15.
- Required before v0.0.1 sign-off: explicit owner acceptance of this
  moderate dev-only finding with rationale in the release record, or
  remediation followed by fresh scans. A follow-up issue evaluating the
  vitest 4 upgrade may accompany that acceptance but does not substitute
  for it. Re-run both scans if the release candidate lockfile changes.
