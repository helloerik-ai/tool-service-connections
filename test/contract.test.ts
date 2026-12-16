import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseToolServiceManifest, TOOL_SERVICE_HEADERS, toolServiceInvocationPath } from '@helloerik-ai/tool-service-runtime';
import { createToolServiceApp, ToolExecutionError, type ToolHandler } from '../src/app.js';
import {
    createOrganizationConnection, describeConnection, disconnectConnection, listConnections,
    reconnectConnection, retryConnectionSetup,
} from '../src/connections.js';
import { manifest } from '../src/manifest.js';
import { claimResponse, invocationHeaders, stalledRequest, streamedRequest, withServer } from './harness.js';

const emptyList: ToolHandler = async () => ({ connectors: [] });

function app(options: { fetcher?: typeof fetch; handler?: ToolHandler } = {}) {
    return createToolServiceApp({
        apiUrl: 'http://127.0.0.1:3001',
        buildCommit: 'development',
        manifest,
        registration: () => undefined,
        tools: {
            list_connectors: options.handler ?? emptyList,
            list_connections: listConnections,
            describe_connection: describeConnection,
            create_organization_connection: createOrganizationConnection,
            retry_connection_setup: retryConnectionSetup,
            disconnect_connection: disconnectConnection,
            reconnect_connection: reconnectConnection,
        },
        fetcher: options.fetcher ?? (async (_input, init) => claimResponse(undefined, init)),
    });
}

async function invoke(origin: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${origin}${toolServiceInvocationPath('list_connectors')}`, {
        method: 'POST',
        headers: invocationHeaders(),
        body: JSON.stringify({}),
        ...init,
    });
}

test('malformed manifests are rejected by the pinned runtime', () => {
    assert.throws(() => parseToolServiceManifest({ ...manifest, unexpected: true }), /Invalid tool-service manifest/);
});

test('serves starting health and the exact retained manifest shape', async () => {
    await withServer(app(), async origin => {
        const health = await fetch(`${origin}/health`);
        assert.equal(health.status, 503);
        assert.deepEqual(await health.json(), { status: 'starting', buildCommit: 'development' });
        const response = await fetch(`${origin}/.well-known/erik-tool-service.json`);
        assert.deepEqual(await response.json(), manifest);
    });
});

test('requires exact method, content type, authentication, and invocation identity', async () => {
    await withServer(app(), async origin => {
        const path = `${origin}${toolServiceInvocationPath('list_connectors')}`;
        assert.equal((await fetch(path)).status, 405);
        assert.equal((await invoke(origin, { headers: { ...invocationHeaders(), 'Content-Type': 'text/plain' } })).status, 415);
        assert.equal((await invoke(origin, { headers: { 'Content-Type': 'application/json' } })).status, 401);
        assert.equal((await invoke(origin, { headers: invocationHeaders({ [TOOL_SERVICE_HEADERS.service]: 'other-service' }) })).status, 401);
    });
});

test('refuses expired deadlines before claim', async () => {
    let calls = 0;
    await withServer(app({ fetcher: async (_input, init) => { calls += 1; return claimResponse(undefined, init); } }), async origin => {
        const response = await invoke(origin, {
            headers: invocationHeaders({ [TOOL_SERVICE_HEADERS.deadline]: new Date(Date.now() - 1000).toISOString() }),
        });
        assert.equal(response.status, 408);
        assert.equal(calls, 0);
    });
});

test('bounds streamed request bodies before parsing or claim', async () => {
    let claims = 0;
    await withServer(app({ fetcher: async (_input, init) => { claims += 1; return claimResponse(undefined, init); } }), async origin => {
        const response = await streamedRequest(origin, [Buffer.alloc(200_000, 32), Buffer.alloc(100_000, 32)], invocationHeaders());
        assert.equal(response.status, 400);
        assert.equal(claims, 0);
    });
});

test('deadline expiry stops a stalled streamed body before claim', async () => {
    let claims = 0;
    await withServer(app({ fetcher: async (_input, init) => { claims += 1; return claimResponse(undefined, init); } }), async origin => {
        const started = Date.now();
        const response = await stalledRequest(origin, invocationHeaders({
            [TOOL_SERVICE_HEADERS.deadline]: new Date(Date.now() + 100).toISOString(),
        }));
        assert.equal(response.status, 408);
        assert.match(response.text, /"code":"invalid_invocation"/);
        assert.equal(claims, 0);
        assert.ok(Date.now() - started < 1_000);
    });
});

test('claim refusal happens before tool state or work', async () => {
    let handled = false;
    await withServer(app({
        fetcher: async () => new Response(null, { status: 401 }),
        handler: async () => { handled = true; return {}; },
    }), async origin => {
        const response = await invoke(origin);
        assert.equal(response.status, 401);
        assert.equal(handled, false);
        assert.equal((await response.json() as { error: { outcome: string } }).error.outcome, 'not-started');
    });
});

test('undeclared API routes are refused after claim but before API dispatch', async () => {
    let calls = 0;
    await withServer(app({
        fetcher: async (_input, init) => {
            calls += 1;
            return claimResponse(undefined, init);
        },
        handler: async (_argumentsValue, context) => {
            await context.erik.request({ method: 'GET', path: '/api/undeclared' });
            return {};
        },
    }), async origin => {
        const response = await invoke(origin);
        const value = await response.json() as { error: { code: string; outcome: string } };
        assert.equal(response.status, 403);
        assert.deepEqual(value.error, { code: 'route_not_granted', message: 'Erik refused the API request.', outcome: 'not-started' });
        assert.equal(calls, 1);
    });
});

test('refuses a host claim that widens the reviewed manifest authority', async () => {
    let claims = 0;
    let delegatedCalls = 0;
    let handled = false;
    await withServer(app({
        fetcher: async (input, init) => {
            const path = new URL(input instanceof Request ? input.url : input.toString()).pathname;
            if (path === '/api/tool-service/invocation/claim') {
                claims += 1;
                return claimResponse([{ method: 'GET', path: '/api/widened' }], init);
            }
            delegatedCalls += 1;
            return Response.json({});
        },
        handler: async () => { handled = true; return {}; },
    }), async origin => {
        const response = await invoke(origin);
        assert.equal(response.status, 502);
        assert.equal((await response.json() as { error: { code: string } }).error.code, 'claim_unavailable');
        assert.equal(claims, 1);
        assert.equal(delegatedCalls, 0);
        assert.equal(handled, false);
    });
});

test('bounds results and never exposes thrown error details', async () => {
    await withServer(app({ handler: async () => 'x'.repeat(1024 * 1024) }), async origin => {
        const response = await invoke(origin);
        assert.equal(response.status, 500);
        assert.equal((await response.json() as { error: { code: string } }).error.code, 'invalid_result');
    });
    await withServer(app({ handler: async () => { throw new Error('PRIVATE_INTERNAL_DETAIL'); } }), async origin => {
        const response = await invoke(origin);
        const text = await response.text();
        assert.equal(response.status, 500);
        assert.doesNotMatch(text, /PRIVATE_INTERNAL_DETAIL/);
        assert.match(text, /"outcome":"unknown"/);
    });
    await withServer(app({
        handler: async () => { throw new ToolExecutionError('INVALID CODE', 'x'.repeat(1000), 'not-started', 999); },
    }), async origin => {
        const response = await invoke(origin);
        const value = await response.json() as { error: { code: string; message: string } };
        assert.equal(response.status, 500);
        assert.equal(value.error.code, 'tool_failed');
        assert.equal(value.error.message.length, 500);
    });
});

test('claims before running a tool handler', async () => {
    let claimed = false;
    await withServer(app({ fetcher: async (_input, init) => { claimed = true; return claimResponse(undefined, init); } }), async origin => {
        const response = await invoke(origin);
        assert.equal(response.status, 200);
        assert.equal(claimed, true);
        assert.deepEqual(await response.json(), { result: { connectors: [] } });
    });
});
