# Erik Connection Tool Service

`@helloerik-ai/tool-service-connections` is Erik's independently deployed service for managing organization connections through model tools. Its service id is `connection-tools`; its public hosts are `connection-tools-dev.helloerik.ai` and `connection-tools.helloerik.ai`.

The service publishes `/health` and `/.well-known/erik-tool-service.json`, registers with one environment-fixed Erik API, and accepts claimed invocations at `/erik/tool-service/tools/<tool>`. It has no database, provider integration, credential access, browser session, or MCP transport.

## Tools

1. `list_connectors` calls `GET /api/connectors`.
2. `list_connections` calls `GET /api/connections`.
3. `describe_connection` calls `GET /api/connections/{connectionId}/description`.
4. `create_organization_connection` calls `POST /api/connections` with fixed `scope: "org"` and the claimed invocation id as API-only `requestId`.
5. `retry_connection_setup` calls `POST /api/connections/{connectionId}/setup`.
6. `disconnect_connection` calls `POST /api/connections/{connectionId}/disconnect` and may read its safe description to reconcile a replay or uncertain dispatch.
7. `reconnect_connection` calls `POST /api/connections/{connectionId}/reconnect`, may read its safe description to reconcile, then calls `POST /api/connections/{connectionId}/setup` for fresh credentials.

The manifest in [`src/manifest.ts`](src/manifest.ts) grants each tool only these routes. Arguments cannot select an organization, actor, member, scope, request id, or delegated administrator. The claimed invocation supplies identity, organization context, and create request id to Erik.

## Safe Results

[`src/connections.ts`](src/connections.ts) validates and projects every API response. Lists expose connector identity and current connection status, configuration, capability level, and resource information. Descriptions expose connection identity, creator, creation time, lifecycle, connector identity, and bounded provider description data when Erik supplies it.

Setup actions, fields, handoffs, tokens, credentials, cookies, and control-plane fields are never returned. Create, retry, and reconnect require Erik's delegated setup response to have the exact safe shape `{ connection, setupRequired: true }`. They return:

```json
{
  "$erik": {
    "version": 1,
    "modelResult": {
      "connection": {},
      "setupRequired": true
    },
    "clientAction": {
      "type": "continue_connection_setup",
      "connectionId": "..."
    }
  }
}
```

The output schemas validate the complete wrapper. The client, not the model or this service, continues credential setup.

Create idempotency is owned durably by Erik: duplicate delivery sends the same claimed invocation id even if model arguments differ, and the service never retries an uncertain create transport. Disconnect and reconnect also never redispatch a mutation. After a mutation 409 or uncertain dispatch they may make one safe description read; `disconnected` proves disconnect, while only `setup` proves reconnect restored a disconnected connection that still lacks credentials and allows fresh setup to proceed. `connected` may describe a pre-existing active configured connection, so it remains unknown. API 401, 403, and 404 refusals are preserved. If the read cannot prove completion, or fresh setup after reconnect is uncertain, the result remains `unknown`.

## Architecture

[`src/app.ts`](src/app.ts) owns strict HTTP handling, bounded request reads, atomic invocation claim, exact reviewed-versus-claimed grant validation, dispatch, cancellation, and safe bounded serialization. [`src/erik-api.ts`](src/erik-api.ts) is the only Erik API client and sends only the invocation credential to granted canonical routes.

[`src/registration.ts`](src/registration.ts) maintains registration readiness. `/health` reports `503 starting` until the first successful registration, then reports build commit and accepted manifest evidence. [`src/config.ts`](src/config.ts) fixes each environment to its API and public service origin.

## Provenance And Pins

This repository was generated from `tool-service-template` commit `f7b2f5dd3f07defeadfa24535e6fad0adc373bdd` before its identity and example capability were replaced.

The shared packages remain pinned to reviewed full commits:

1. `@helloerik-ai/tool-service-runtime`: `519efb0057bdc03b9ea5358482cf86f208c4fbbc`
2. `@helloerik-ai/tool-service-deployment`: `cc59deb1fa74f4a44ce541b68f97ae3de4aee2f5`

Do not substitute a branch, tag, workspace link, or floating range.

## Local Verification

Node 24.15.0 and pnpm 10.17.1 are required:

```sh
n exec 24.15.0 pnpm install --frozen-lockfile
n exec 24.15.0 pnpm verify
n exec 24.15.0 pnpm secret-scan
git diff --check
```

Copy the setting names from [`.env.example`](.env.example) into an ignored local `.env`, supply local values, and run `n exec 24.15.0 pnpm dev` when an Erik API with the delegated routes is available.

## Environments And Deployment

The descriptors in [`environments/`](environments/) contain public identities and required setting names only. Local pairs with `http://127.0.0.1:3001`. Dev pairs `https://connection-tools-dev.helloerik.ai` only with `https://api-dev.helloerik.ai`. Production pairs `https://connection-tools.helloerik.ai` only with `https://api.helloerik.ai`.

Dev and Production remain blocked until their service, route, DNS, settings, registry entry, and exact accepted manifest revision are confirmed. Do not remove a `deploymentBlockedReason` or invent `expectedManifestRevision`.

After provisioning and manifest acceptance, validate and deploy Dev only through the guarded package scripts:

```sh
n exec 24.15.0 pnpm validate:environment environments/dev.json --deployed
n exec 24.15.0 pnpm deploy:dev
```

Production deploys only after acceptance and merge, from clean `main` equal to `origin/main`, through the configured Velumi GitHub source. Never upload a local archive or deploy Production from a task branch.
