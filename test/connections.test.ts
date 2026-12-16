import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOOL_SERVICE_HEADERS, toolServiceInvocationPath } from '@helloerik-ai/tool-service-runtime';
import { createToolServiceApp } from '../src/app.js';
import {
    createOrganizationConnection, describeConnection, disconnectConnection, listConnections, listConnectors,
    reconnectConnection, retryConnectionSetup,
} from '../src/connections.js';
import { manifest } from '../src/manifest.js';
import { claimResponse, invocationHeaders, withServer } from './harness.js';

const CONNECTION_ID = '123e4567-e89b-42d3-a456-426614174000';
const OTHER_CONNECTION_ID = '223e4567-e89b-42d3-a456-426614174000';
const tools = {
    list_connectors: listConnectors,
    list_connections: listConnections,
    describe_connection: describeConnection,
    create_organization_connection: createOrganizationConnection,
    retry_connection_setup: retryConnectionSetup,
    disconnect_connection: disconnectConnection,
    reconnect_connection: reconnectConnection,
};

function tool(name: keyof typeof tools) {
    return manifest.tools.find(item => item.name === name)!;
}

function app(fetcher: typeof fetch) {
    return createToolServiceApp({
        apiUrl: 'http://127.0.0.1:3001', buildCommit: 'development', manifest,
        registration: () => undefined, tools, fetcher,
    });
}

function fetcherFor(name: keyof typeof tools, respond: (url: URL, init?: RequestInit) => Response | Promise<Response>): typeof fetch {
    return async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        if (url.pathname === '/api/tool-service/invocation/claim') return claimResponse(tool(name).api, init, name);
        return respond(url, init);
    };
}

async function invoke(origin: string, name: keyof typeof tools, argumentsValue: unknown): Promise<Response> {
    return fetch(`${origin}${toolServiceInvocationPath(name)}`, {
        method: 'POST',
        headers: invocationHeaders({ [TOOL_SERVICE_HEADERS.tool]: name }),
        body: JSON.stringify(argumentsValue),
    });
}

function connection(overrides: Record<string, unknown> = {}) {
    return {
        id: CONNECTION_ID,
        service: 'slack',
        label: 'Agency Slack',
        scope: 'org',
        status: 'active',
        configured: true,
        deletionRetainsHistory: false,
        maxLevel: 'change',
        resources: [{ type: 'slack.channel', id: 'C1', label: 'general', match: 'exact' }],
        resourceType: 'slack.channel',
        ...overrides,
    };
}

function safeSetup(overrides: Record<string, unknown> = {}) {
    return { connection: connection(overrides), setupRequired: true };
}

function description(lifecycle: 'connected' | 'setup' | 'disconnected', connectionOverrides: Record<string, unknown> = {}) {
    return {
        connection: {
            id: CONNECTION_ID, label: 'Agency Slack', scope: 'org', creator: { name: 'Ada' },
            createdAt: '2026-12-16T10:00:00.000Z', lifecycle, ...connectionOverrides,
        },
        connector: { id: 'slack', name: 'Slack' },
        provider: { state: 'unavailable' },
    };
}

test('manifest exposes exactly seven tools, exact route grants, and no caller-selected identity or scope', () => {
    assert.deepEqual(manifest.tools.map(item => item.name), [
        'list_connectors', 'list_connections', 'describe_connection', 'create_organization_connection',
        'retry_connection_setup', 'disconnect_connection', 'reconnect_connection',
    ]);
    assert.deepEqual(Object.fromEntries(manifest.tools.map(item => [item.name, item.api])), {
        list_connectors: [{ method: 'GET', path: '/api/connectors' }],
        list_connections: [{ method: 'GET', path: '/api/connections' }],
        describe_connection: [{ method: 'GET', path: '/api/connections/{connectionId}/description' }],
        create_organization_connection: [{ method: 'POST', path: '/api/connections' }],
        retry_connection_setup: [{ method: 'POST', path: '/api/connections/{connectionId}/setup' }],
        disconnect_connection: [
            { method: 'GET', path: '/api/connections/{connectionId}/description' },
            { method: 'POST', path: '/api/connections/{connectionId}/disconnect' },
        ],
        reconnect_connection: [
            { method: 'GET', path: '/api/connections/{connectionId}/description' },
            { method: 'POST', path: '/api/connections/{connectionId}/reconnect' },
            { method: 'POST', path: '/api/connections/{connectionId}/setup' },
        ],
    });
    for (const item of manifest.tools) {
        const properties = item.inputSchema.properties as Record<string, unknown>;
        for (const forbidden of ['organizationId', 'orgId', 'actorId', 'memberId', 'scope', 'requestId']) {
            assert.equal(properties[forbidden], undefined, `${item.name} must not accept ${forbidden}`);
        }
    }
});

test('lists bounded safe connector and connection projections without API extras', async () => {
    const calls: string[] = [];
    const fetcher = fetcherFor('list_connectors', url => {
        calls.push(url.pathname);
        return Response.json([{ id: 'slack', name: 'Slack', domain: 'private.example', registrationSecret: 'secret' }]);
    });
    await withServer(app(fetcher), async origin => {
        const response = await invoke(origin, 'list_connectors', {});
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { result: { connectors: [{ id: 'slack', name: 'Slack' }] } });
    });
    assert.deepEqual(calls, ['/api/connectors']);

    const connectionFetcher = fetcherFor('list_connections', () => Response.json([
        { ...connection(), credential: 'secret', setup: { action: 'private' }, internalVersion: 4 },
    ]));
    await withServer(app(connectionFetcher), async origin => {
        const response = await invoke(origin, 'list_connections', {});
        const text = await response.text();
        assert.equal(response.status, 200);
        assert.doesNotMatch(text, /credential|setup|internalVersion|secret|private/);
        assert.deepEqual(JSON.parse(text), { result: { connections: [connection()] } });
    });
});

test('describes creator, lifecycle, connector, and bounded provider data while dropping control fields', async () => {
    const fetcher = fetcherFor('describe_connection', url => {
        assert.equal(url.pathname, `/api/connections/${CONNECTION_ID}/description`);
        return Response.json({
            connection: {
                id: CONNECTION_ID, label: 'Agency Slack', scope: 'org', creator: { name: 'Ada' },
                createdAt: '2026-12-16T10:00:00.000Z', lifecycle: 'connected', actorId: 'private',
            },
            connector: { id: 'slack', name: 'Slack', domain: 'private.example' },
            provider: {
                state: 'live', observedAt: '2026-12-16T10:01:00.000Z', description: 'Hej Erik workspace',
                data: { workspaceId: 'T123', plan: 'business' }, token: 'secret',
            },
            cacheKey: 'private',
        });
    });
    await withServer(app(fetcher), async origin => {
        const response = await invoke(origin, 'describe_connection', { connectionId: CONNECTION_ID });
        const value = await response.json() as { result: unknown };
        assert.equal(response.status, 200);
        assert.deepEqual(value.result, {
            connection: {
                id: CONNECTION_ID, label: 'Agency Slack', scope: 'org', creator: { name: 'Ada' },
                createdAt: '2026-12-16T10:00:00.000Z', lifecycle: 'connected',
            },
            connector: { id: 'slack', name: 'Slack' },
            provider: {
                state: 'live', observedAt: '2026-12-16T10:01:00.000Z', description: 'Hej Erik workspace',
                data: { workspaceId: 'T123', plan: 'business' },
            },
        });
        assert.doesNotMatch(JSON.stringify(value), /token|secret|domain|actorId|cacheKey/);
    });
});

test('rejects secret-shaped provider fields and values before returning description data', async () => {
    for (const data of [{ accessToken: 'plain-secret' }, { note: 'authorization: private-value' }]) {
        const fetcher = fetcherFor('describe_connection', () => Response.json({
            connection: {
                id: CONNECTION_ID, label: 'Agency Slack', scope: 'org', creator: { name: 'Ada' },
                createdAt: '2026-12-16T10:00:00.000Z', lifecycle: 'connected',
            },
            connector: { id: 'slack', name: 'Slack' },
            provider: {
                state: 'live', observedAt: '2026-12-16T10:01:00.000Z', description: 'Workspace', data,
            },
        }));
        await withServer(app(fetcher), async origin => {
            const response = await invoke(origin, 'describe_connection', { connectionId: CONNECTION_ID });
            const text = await response.text();
            assert.equal(response.status, 502);
            assert.doesNotMatch(text, /accessToken|plain-secret|private-value/);
        });
    }
});

test('accepts valid resource, creator, and create-label bounds and rejects one character beyond them', async () => {
    const resourceFetcher = fetcherFor('list_connections', () => Response.json([
        connection({ resources: [{ type: 'drive.item', id: 'r'.repeat(300), label: 'Boundary item' }] }),
    ]));
    await withServer(app(resourceFetcher), async origin => {
        assert.equal((await invoke(origin, 'list_connections', {})).status, 200);
    });
    const oversizedResourceFetcher = fetcherFor('list_connections', () => Response.json([
        connection({ resources: [{ type: 'drive.item', id: 'r'.repeat(301), label: 'Too large' }] }),
    ]));
    await withServer(app(oversizedResourceFetcher), async origin => {
        assert.equal((await invoke(origin, 'list_connections', {})).status, 502);
    });

    const creatorFetcher = fetcherFor('describe_connection', () => Response.json(
        description('connected', { creator: { name: 'c'.repeat(300) } }),
    ));
    await withServer(app(creatorFetcher), async origin => {
        assert.equal((await invoke(origin, 'describe_connection', { connectionId: CONNECTION_ID })).status, 200);
    });
    const oversizedCreatorFetcher = fetcherFor('describe_connection', () => Response.json(
        description('connected', { creator: { name: 'c'.repeat(301) } }),
    ));
    await withServer(app(oversizedCreatorFetcher), async origin => {
        assert.equal((await invoke(origin, 'describe_connection', { connectionId: CONNECTION_ID })).status, 502);
    });

    let createCalls = 0;
    const createFetcher = fetcherFor('create_organization_connection', (_url, init) => {
        createCalls += 1;
        const body = JSON.parse(String(init?.body)) as { label: string };
        return Response.json(safeSetup({ label: body.label }));
    });
    await withServer(app(createFetcher), async origin => {
        assert.equal((await invoke(origin, 'create_organization_connection', {
            connectorId: 'slack', label: 'l'.repeat(100),
        })).status, 200);
        assert.equal((await invoke(origin, 'create_organization_connection', {
            connectorId: 'slack', label: 'l'.repeat(101),
        })).status, 400);
    });
    assert.equal(createCalls, 1);
});

test('create fixes scope to org and returns the exact client-action wrapper', async () => {
    let body: unknown;
    const fetcher = fetcherFor('create_organization_connection', async (url, init) => {
        assert.equal(url.pathname, '/api/connections');
        body = JSON.parse(String(init?.body));
        return Response.json(safeSetup());
    });
    await withServer(app(fetcher), async origin => {
        const response = await invoke(origin, 'create_organization_connection', { connectorId: 'slack', label: ' Agency Slack ' });
        assert.equal(response.status, 200);
        assert.deepEqual(body, { connectorId: 'slack', scope: 'org', requestId: 'invocation-1', label: 'Agency Slack' });
        assert.deepEqual(await response.json(), { result: { $erik: {
            version: 1,
            modelResult: safeSetup(),
            clientAction: { type: 'continue_connection_setup', connectionId: CONNECTION_ID },
        } } });
    });
});

test('duplicate create delivery uses the claimed invocation id and API idempotency binds changed arguments', async () => {
    const bodies: Record<string, unknown>[] = [];
    const results = new Map<string, ReturnType<typeof safeSetup>>();
    let effects = 0;
    const fetcher = fetcherFor('create_organization_connection', (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        bodies.push(body);
        const requestId = String(body.requestId);
        let result = results.get(requestId);
        if (!result) {
            effects += 1;
            result = safeSetup({ label: body.label });
            results.set(requestId, result);
        }
        return Response.json(result);
    });
    await withServer(app(fetcher), async origin => {
        const first = await invoke(origin, 'create_organization_connection', { connectorId: 'slack', label: 'First label' });
        const changed = await invoke(origin, 'create_organization_connection', { connectorId: 'slack', label: 'Changed label' });
        assert.equal(first.status, 200);
        assert.equal(changed.status, 200);
        const firstValue = await first.json();
        const changedValue = await changed.json();
        assert.deepEqual(changedValue, firstValue);
        assert.doesNotMatch(JSON.stringify(firstValue), /requestId|invocation-1/);
    });
    assert.equal(effects, 1);
    assert.deepEqual(bodies.map(body => body.requestId), ['invocation-1', 'invocation-1']);
    assert.deepEqual(bodies.map(body => body.label), ['First label', 'Changed label']);
});

test('create does not retry an unknown transport outcome', async () => {
    let calls = 0;
    const fetcher = fetcherFor('create_organization_connection', () => {
        calls += 1;
        throw new Error('transport failed after dispatch');
    });
    await withServer(app(fetcher), async origin => {
        const response = await invoke(origin, 'create_organization_connection', { connectorId: 'slack' });
        assert.equal(response.status, 502);
        assert.match(await response.text(), /outcome_unknown/);
    });
    assert.equal(calls, 1);
});

test('create and retry reject setup handoff, fields, tokens, and any expanded setup response', async () => {
    for (const unsafe of [
        { ...safeSetup(), setup: { action: 'https://private', fields: { handoff: 'secret' } } },
        { ...safeSetup(), token: 'secret' },
        { connection: connection(), setupRequired: false },
    ]) {
        const fetcher = fetcherFor('retry_connection_setup', () => Response.json(unsafe));
        await withServer(app(fetcher), async origin => {
            const response = await invoke(origin, 'retry_connection_setup', { connectionId: CONNECTION_ID });
            const text = await response.text();
            assert.equal(response.status, 502);
            assert.match(text, /invalid_api_response/);
            assert.doesNotMatch(text, /handoff|token|secret|https:\/\/private/);
        });
    }
});

test('retry, disconnect, and reconnect use only their exact routes and reconnect starts fresh setup', async () => {
    const retryCalls: string[] = [];
    const retryFetcher = fetcherFor('retry_connection_setup', url => {
        retryCalls.push(url.pathname);
        return Response.json(safeSetup());
    });
    await withServer(app(retryFetcher), async origin => {
        assert.equal((await invoke(origin, 'retry_connection_setup', { connectionId: CONNECTION_ID })).status, 200);
    });
    assert.deepEqual(retryCalls, [`/api/connections/${CONNECTION_ID}/setup`]);

    const disconnectCalls: string[] = [];
    const disconnectFetcher = fetcherFor('disconnect_connection', url => {
        disconnectCalls.push(url.pathname);
        return Response.json({ ok: true });
    });
    await withServer(app(disconnectFetcher), async origin => {
        const response = await invoke(origin, 'disconnect_connection', { connectionId: CONNECTION_ID });
        assert.deepEqual(await response.json(), { result: { ok: true, connectionId: CONNECTION_ID } });
    });
    assert.deepEqual(disconnectCalls, [`/api/connections/${CONNECTION_ID}/disconnect`]);

    const reconnectCalls: string[] = [];
    const reconnectFetcher = fetcherFor('reconnect_connection', url => {
        reconnectCalls.push(url.pathname);
        return Response.json(url.pathname.endsWith('/reconnect') ? { ok: true } : safeSetup());
    });
    await withServer(app(reconnectFetcher), async origin => {
        const response = await invoke(origin, 'reconnect_connection', { connectionId: CONNECTION_ID });
        assert.equal(response.status, 200);
        assert.equal((await response.json() as { result: { $erik: { clientAction: { connectionId: string } } } })
            .result.$erik.clientAction.connectionId, CONNECTION_ID);
    });
    assert.deepEqual(reconnectCalls, [
        `/api/connections/${CONNECTION_ID}/reconnect`,
        `/api/connections/${CONNECTION_ID}/setup`,
    ]);
});

test('exact disconnect and reconnect invocation replay converges through one safe description read', async () => {
    const disconnectPaths: string[] = [];
    let disconnectMutations = 0;
    const disconnectFetcher = fetcherFor('disconnect_connection', url => {
        disconnectPaths.push(url.pathname);
        if (url.pathname.endsWith('/disconnect')) {
            disconnectMutations += 1;
            return disconnectMutations === 1 ? Response.json({ ok: true }) : new Response(null, { status: 409 });
        }
        return Response.json(description('disconnected'));
    });
    await withServer(app(disconnectFetcher), async origin => {
        assert.equal((await invoke(origin, 'disconnect_connection', { connectionId: CONNECTION_ID })).status, 200);
        assert.equal((await invoke(origin, 'disconnect_connection', { connectionId: CONNECTION_ID })).status, 200);
    });
    assert.deepEqual(disconnectPaths, [
        `/api/connections/${CONNECTION_ID}/disconnect`,
        `/api/connections/${CONNECTION_ID}/disconnect`,
        `/api/connections/${CONNECTION_ID}/description`,
    ]);

    const reconnectPaths: string[] = [];
    let reconnectMutations = 0;
    const reconnectFetcher = fetcherFor('reconnect_connection', url => {
        reconnectPaths.push(url.pathname);
        if (url.pathname.endsWith('/reconnect')) {
            reconnectMutations += 1;
            return reconnectMutations === 1 ? Response.json({ ok: true }) : new Response(null, { status: 409 });
        }
        if (url.pathname.endsWith('/description')) return Response.json(description('setup'));
        return Response.json(safeSetup());
    });
    await withServer(app(reconnectFetcher), async origin => {
        assert.equal((await invoke(origin, 'reconnect_connection', { connectionId: CONNECTION_ID })).status, 200);
        assert.equal((await invoke(origin, 'reconnect_connection', { connectionId: CONNECTION_ID })).status, 200);
    });
    assert.deepEqual(reconnectPaths, [
        `/api/connections/${CONNECTION_ID}/reconnect`,
        `/api/connections/${CONNECTION_ID}/setup`,
        `/api/connections/${CONNECTION_ID}/reconnect`,
        `/api/connections/${CONNECTION_ID}/description`,
        `/api/connections/${CONNECTION_ID}/setup`,
    ]);
});

test('uncertain mutations reconcile without redispatch and only proven lifecycle changes succeed', async () => {
    const disconnectPaths: string[] = [];
    const disconnectFetcher = fetcherFor('disconnect_connection', url => {
        disconnectPaths.push(url.pathname);
        if (url.pathname.endsWith('/disconnect')) throw new Error('transport failed after dispatch');
        return Response.json(description('disconnected'));
    });
    await withServer(app(disconnectFetcher), async origin => {
        assert.equal((await invoke(origin, 'disconnect_connection', { connectionId: CONNECTION_ID })).status, 200);
    });
    assert.deepEqual(disconnectPaths, [
        `/api/connections/${CONNECTION_ID}/disconnect`,
        `/api/connections/${CONNECTION_ID}/description`,
    ]);

    const reconnectPaths: string[] = [];
    const reconnectFetcher = fetcherFor('reconnect_connection', url => {
        reconnectPaths.push(url.pathname);
        if (url.pathname.endsWith('/reconnect')) throw new Error('transport failed after dispatch');
        if (url.pathname.endsWith('/description')) return Response.json(description('setup'));
        return Response.json(safeSetup());
    });
    await withServer(app(reconnectFetcher), async origin => {
        assert.equal((await invoke(origin, 'reconnect_connection', { connectionId: CONNECTION_ID })).status, 200);
    });
    assert.deepEqual(reconnectPaths, [
        `/api/connections/${CONNECTION_ID}/reconnect`,
        `/api/connections/${CONNECTION_ID}/description`,
        `/api/connections/${CONNECTION_ID}/setup`,
    ]);

    for (const [name, proof] of [
        ['disconnect_connection', description('connected')],
        ['reconnect_connection', description('disconnected')],
        ['reconnect_connection', description('connected')],
        ['reconnect_connection', description('disconnected', { status: 'active' })],
    ] as const) {
        const paths: string[] = [];
        const fetcher = fetcherFor(name, url => {
            paths.push(url.pathname);
            if (!url.pathname.endsWith('/description')) return new Response(null, { status: 409 });
            return Response.json(proof);
        });
        await withServer(app(fetcher), async origin => {
            const response = await invoke(origin, name, { connectionId: CONNECTION_ID });
            assert.equal(response.status, 502);
            assert.match(await response.text(), /outcome_unknown/);
        });
        assert.equal(paths.filter(path => path.endsWith(name === 'disconnect_connection' ? '/disconnect' : '/reconnect')).length, 1);
        assert.equal(paths.some(path => path.endsWith('/setup')), false);
    }
});

test('invalid arguments are refused before API dispatch', async () => {
    let apiCalls = 0;
    const fetcher = fetcherFor('create_organization_connection', () => {
        apiCalls += 1;
        return Response.json(safeSetup());
    });
    await withServer(app(fetcher), async origin => {
        assert.equal((await invoke(origin, 'create_organization_connection', {
            connectorId: 'slack', organizationId: 'org-b',
        })).status, 400);
    });
    assert.equal(apiCalls, 0);

    const describeFetcher = fetcherFor('describe_connection', () => {
        apiCalls += 1;
        return Response.json({});
    });
    await withServer(app(describeFetcher), async origin => {
        assert.equal((await invoke(origin, 'describe_connection', { connectionId: '../../other' })).status, 400);
    });
    assert.equal(apiCalls, 0);
});

test('member, API-key, and cross-organization refusals remain observable safe errors', async () => {
    for (const name of ['disconnect_connection', 'reconnect_connection'] as const) {
        for (const status of [401, 403, 404]) {
            let calls = 0;
            const fetcher = fetcherFor(name, () => {
                calls += 1;
                return new Response('PRIVATE REFUSAL DETAIL', { status });
            });
            await withServer(app(fetcher), async origin => {
                const response = await invoke(origin, name, { connectionId: OTHER_CONNECTION_ID });
                const text = await response.text();
                assert.equal(response.status, status);
                assert.match(text, /api_refused/);
                assert.match(text, /not-started/);
                assert.doesNotMatch(text, /PRIVATE|organization|member|API-key/);
            });
            assert.equal(calls, 1, 'a refusal must not trigger reconciliation');
        }
    }
});

test('unknown outcomes remain unknown when reconciliation itself cannot prove completion', async () => {
    const paths: string[] = [];
    const fetcher = fetcherFor('disconnect_connection', url => {
        paths.push(url.pathname);
        throw new Error('transport unavailable');
    });
    await withServer(app(fetcher), async origin => {
        const response = await invoke(origin, 'disconnect_connection', { connectionId: CONNECTION_ID });
        const text = await response.text();
        assert.equal(response.status, 502);
        assert.match(text, /outcome_unknown/);
        assert.match(text, /unknown/);
    });
    assert.deepEqual(paths, [
        `/api/connections/${CONNECTION_ID}/disconnect`,
        `/api/connections/${CONNECTION_ID}/description`,
    ]);

    let reconnectCalls = 0;
    const reconnectFetcher = fetcherFor('reconnect_connection', () => {
        reconnectCalls += 1;
        if (reconnectCalls === 1) return Response.json({ ok: true });
        throw new Error('setup dispatch uncertain');
    });
    await withServer(app(reconnectFetcher), async origin => {
        const response = await invoke(origin, 'reconnect_connection', { connectionId: CONNECTION_ID });
        assert.equal(response.status, 502);
        assert.match(await response.text(), /outcome_unknown/);
    });
    assert.equal(reconnectCalls, 2);
});

test('setup output schemas validate the complete wrapper and reject additional wrapper fields', () => {
    for (const name of ['create_organization_connection', 'retry_connection_setup', 'reconnect_connection'] as const) {
        const schema = tool(name).outputSchema as Record<string, any>;
        assert.equal(schema.additionalProperties, false);
        assert.deepEqual(schema.required, ['$erik']);
        assert.equal(schema.properties.$erik.additionalProperties, false);
        assert.deepEqual(schema.properties.$erik.required, ['version', 'modelResult', 'clientAction']);
        assert.equal(schema.properties.$erik.properties.modelResult.additionalProperties, false);
        assert.deepEqual(schema.properties.$erik.properties.modelResult.required, ['connection', 'setupRequired']);
        assert.equal(schema.properties.$erik.properties.clientAction.additionalProperties, false);
        assert.deepEqual(schema.properties.$erik.properties.clientAction.required, ['type', 'connectionId']);
    }
});
