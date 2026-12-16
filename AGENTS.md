# Tool Service Repository Instructions

This repository is generated from the Erik tool-service template. Keep it a small independently deployed Node 24.15 TypeScript service. Use one task branch and worktree for each selected task, and never deploy from a shared checkout.

## Generation Boundaries

1. Replace the template identity in [`package.json`](package.json), [`src/manifest.ts`](src/manifest.ts), [`environments/`](environments/), [`deploy/pod.yaml`](deploy/pod.yaml), tests, and documentation before implementing a real capability.
2. Replace [`src/example.ts`](src/example.ts) with service-owned capability logic and update the manifest and handler map together. Do not add connector setup, provider connections, browser routes, credentials, catalogues, or MCP.
3. Keep product authorization, organization membership, scoped storage, registry storage, accepted manifest revisions, and ordinary API route behavior in erik-api. A manifest API route is only a ceiling on delegated authority.
4. Keep manifest parsing, invocation parsing, claim, registration, route-pattern matching, and result-envelope validation in the exact Git-pinned `@helloerik-ai/tool-service-runtime`. Do not copy or reinterpret that protocol.
5. Keep clean/build metadata, retained manifest generation, descriptor validation, artifacts, secret scanning, Dev deployment, and Dev rollback in the exact Git-pinned `@helloerik-ai/tool-service-deployment` CLI.
6. Pin both shared packages to reviewed full Git commits. Never use a branch, tag, workspace link, or floating range.

## Security Boundaries

1. Parse the exact invocation route, method, content type, runtime headers, bounded streamed body, and tool arguments before claim. Atomically claim before reading capability state, performing work, or calling Erik.
2. Derive actor, organization, conversation, manifest revision, deadline, and API route grants only from the claimed invocation. They are never tool arguments or trusted inbound identity headers.
3. Use `DelegatedErikApiClient` for Erik API calls. It checks the method and canonical route against both the reviewed manifest tool grants and claimed grants before network activity, sends only the invocation credential, refuses redirects, binds cancellation and deadline, and bounds the response.
4. Propagate `context.invocation.signal` to all service-owned I/O. Mutating capability code must use the invocation id as an idempotency key and durably reconcile uncertain outcomes where applicable.
5. Report `not-started` only when no effect was dispatched. After dispatch, transport failure, cancellation, timeout, or an unreadable response is `unknown`.
6. Never log the registration secret, invocation credential, authorization headers, request bodies, environment values, private API responses, or thrown error details. Return only bounded safe errors.
7. Environment descriptors and [`.env.example`](.env.example) contain setting names, never secret values. `serviceId` must match the parsed manifest. An unblocked nonlocal descriptor requires the exact operator-confirmed `expectedManifestRevision`; never guess it. Provisioning, DNS, target markers, private settings, and registry installation are live platform actions outside this repository.
8. Build provenance comes only from clean Git metadata. Production startup refuses missing, dirty, or development provenance.

## Verification

Use the HTTP contract tests as the baseline for every generated service. Add capability-specific success, refusal, cancellation, idempotency, and result-bound tests. For every access or data guard, deliberately weaken it and confirm a focused test fails, then restore it.

Before handover:

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
```

Create an artifact only from a clean task commit with `n exec 24.15.0 pnpm artifact`. Dev deployment and rollback use only `pnpm deploy:dev` and `pnpm rollback:dev`; never bypass the descriptor block, target identity, lock, digest, immutable release, public evidence, or restoration checks.

Production deployment is outside the CLI. It uses only a clean `main` equal to `origin/main` through the configured Velumi GitHub source. Never upload a local archive or deploy Production from a task branch.
