# Connection Tool Service Instructions

This repository is the independently deployed Erik connection tool service. It is a small Node 24.15 TypeScript service with service id `connection-tools` and package name `@helloerik-ai/tool-service-connections`.

## Capability Boundary

1. Keep exactly the seven tools declared in [`src/manifest.ts`](src/manifest.ts): list connectors, list connections, describe a connection, create an organization connection, retry setup, disconnect, and reconnect.
2. Call Erik only through `DelegatedErikApiClient` in [`src/erik-api.ts`](src/erik-api.ts), using the exact reviewed and claimed route grants. Do not add direct database access, cookies, credentials, provider APIs, provider-specific policy, or a durable local store.
3. Derive the organization, actor, conversation, deadline, and authority only from the claimed invocation. Tool arguments must never select an organization, actor, member, or delegated administrator.
4. Connection creation always sends `scope: "org"` and uses the claimed invocation id as the API-only `requestId`. Neither scope nor request id is a model argument or result. Erik owns durable create idempotency; do not retry an uncertain create dispatch.
5. Reconnect calls Erik's reconnect route and then its setup route because a reconnected connection needs fresh credentials. Do not redispatch a mutation after 409 or an uncertain outcome. Disconnect and reconnect may use their narrowly granted safe description route once to prove the resulting lifecycle. Only lifecycle `setup` proves reconnect restored a disconnected connection that still lacks credentials; `connected` may predate the attempted mutation and must remain unknown.
6. Do not add delete or refresh tools. A change to a tool's API authority requires deliberate review and normally a new tool name.

## Data Boundary

1. Parse API responses in [`src/connections.ts`](src/connections.ts) and return only the named user-facing projections. Keep response lists, strings, nesting, objects, and provider data bounded.
2. Provider descriptions may include bounded JSON data supplied by Erik. Never return setup actions, setup fields, handoffs, tokens, credentials, authorization headers, cookies, registry data, internal versions, or other control-plane fields.
3. Create, retry, and reconnect accept only Erik's delegated safe setup response `{ connection, setupRequired: true }`. Reject any expanded response. Return the exact protocol-v1 `$erik` wrapper and `continue_connection_setup` client action declared in the output schema.
4. Erik 401, 403, and 404 refusals remain safe `not-started` errors. A mutation 409 or uncertain dispatched outcome may be reconciled by one safe description read, without redispatch. If that read cannot prove completion, the result remains `unknown`. Protocol v1 does not authorize host retries.
5. Never log invocation credentials, registration secrets, request bodies, API responses, environment values, or thrown error details.

## Shared Packages

1. Keep `@helloerik-ai/tool-service-runtime` pinned to `519efb0057bdc03b9ea5358482cf86f208c4fbbc`.
2. Keep `@helloerik-ai/tool-service-deployment` pinned to `cc59deb1fa74f4a44ce541b68f97ae3de4aee2f5`.
3. The runtime owns manifest parsing, invocation parsing and claim, delegated headers, route matching, and result-envelope validation. The deployment package owns provenance, descriptors, artifacts, secret scanning, Dev deployment, and rollback. Do not copy those mechanisms locally.

## Environments

1. Local pairs with `http://127.0.0.1:3001`. Dev is `https://connection-tools-dev.helloerik.ai` paired only with `https://api-dev.helloerik.ai`. Production is `https://connection-tools.helloerik.ai` paired only with `https://api.helloerik.ai`.
2. Keep [`environments/dev.json`](environments/dev.json) and [`environments/production.json`](environments/production.json) blocked until provisioning and the exact accepted manifest revision are confirmed. Never infer a revision or bypass a deployment block.
3. Descriptors and [`.env.example`](.env.example) contain setting names and public identities only. Live provisioning, DNS, target markers, private settings, and registry installation are platform actions outside this repository.
4. Build identity comes from clean Git metadata. Production startup refuses missing, dirty, or development provenance.

## Verification

Preserve the baseline invocation refusal tests and the capability tests in [`test/connections.test.ts`](test/connections.test.ts). Access and data guards need success and refusal coverage, plus a deliberate weakening check.

Before handover:

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
```

Create an artifact only from a clean task commit. Dev deployment uses the guarded deployment package after the descriptor is unblocked. Production deploys only from accepted `main` through the configured Velumi GitHub source.
