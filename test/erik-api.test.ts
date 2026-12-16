import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ToolServiceInvocation } from '@helloerik-ai/tool-service-runtime';
import { DelegatedErikApiClient, DelegatedErikApiError } from '../src/erik-api.js';

function invocation(api: ToolServiceInvocation['api']): ToolServiceInvocation {
    return {
        serviceId: 'tool-service-name',
        toolName: 'example_text_stats',
        invocationId: 'invocation-1',
        credential: 'a'.repeat(32),
        deadline: new Date(Date.now() + 30_000),
        signal: new AbortController().signal,
        actorId: 'actor-1',
        organizationId: 'organization-1',
        manifestRevision: 1,
        api,
    };
}

test('refuses undeclared and noncanonical routes before network activity', async () => {
    let calls = 0;
    const client = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation([{ method: 'GET', path: '/api/things/{thingId}' }]),
        reviewedApi: [{ method: 'GET', path: '/api/things/{thingId}' }],
        fetcher: async () => { calls += 1; return Response.json({}); },
    });
    await assert.rejects(client.request({ method: 'POST', path: '/api/things/one' }), (error: unknown) =>
        error instanceof DelegatedErikApiError && error.outcome === 'not-started');
    await assert.rejects(client.request({ method: 'GET', path: '/api/things/../secret' }), /route_not_granted/);
    assert.equal(calls, 0);
});

test('requires every route to match both reviewed and claimed grants', async () => {
    let calls = 0;
    const client = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation([{ method: 'GET', path: '/api/widened' }]),
        reviewedApi: [],
        fetcher: async () => { calls += 1; return Response.json({}); },
    });
    await assert.rejects(client.request({ method: 'GET', path: '/api/widened' }), (error: unknown) =>
        error instanceof DelegatedErikApiError && error.code === 'route_not_granted' && error.outcome === 'not-started');
    assert.equal(calls, 0);
});

test('snapshots both authority sets before capability code runs', async () => {
    let calls = 0;
    const claimed: ToolServiceInvocation['api'] = [];
    const reviewed: ToolServiceInvocation['api'] = [];
    const client = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation(claimed),
        reviewedApi: reviewed,
        fetcher: async () => { calls += 1; return Response.json({}); },
    });
    const widened = { method: 'GET', path: '/api/widened' } as const;
    claimed.push(widened);
    reviewed.push(widened);
    await assert.rejects(client.request({ method: 'GET', path: '/api/widened' }), /route_not_granted/);
    assert.equal(calls, 0);
});

test('uses the invocation credential, refuses redirects, and bounds API responses', async () => {
    let redirect: RequestRedirect | undefined;
    let authorization: string | null = null;
    const client = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation([{ method: 'GET', path: '/api/things/{thingId}' }]),
        reviewedApi: [{ method: 'GET', path: '/api/things/{thingId}' }],
        fetcher: async (_input, init) => {
            redirect = init?.redirect;
            authorization = new Headers(init?.headers).get('authorization');
            return new Response(new Uint8Array(1024 * 1024 + 1), { headers: { 'Content-Type': 'application/json' } });
        },
    });
    await assert.rejects(client.request({ method: 'GET', path: '/api/things/one' }), (error: unknown) =>
        error instanceof DelegatedErikApiError && error.outcome === 'unknown');
    assert.equal(redirect, 'error');
    assert.equal(authorization, `Bearer ${'a'.repeat(32)}`);
});

test('distinguishes known API refusal from unknown post-dispatch failure', async () => {
    const refused = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation([{ method: 'POST', path: '/api/things/{thingId}' }]),
        reviewedApi: [{ method: 'POST', path: '/api/things/{thingId}' }],
        fetcher: async () => new Response(null, { status: 403 }),
    });
    await assert.rejects(refused.request({ method: 'POST', path: '/api/things/one' }), (error: unknown) =>
        error instanceof DelegatedErikApiError && error.outcome === 'not-started');
    const timedOut = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation([{ method: 'POST', path: '/api/things/{thingId}' }]),
        reviewedApi: [{ method: 'POST', path: '/api/things/{thingId}' }],
        fetcher: async () => new Response(null, { status: 408 }),
    });
    await assert.rejects(timedOut.request({ method: 'POST', path: '/api/things/one' }), (error: unknown) =>
        error instanceof DelegatedErikApiError && error.outcome === 'unknown');
    const uncertain = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation([{ method: 'POST', path: '/api/things/{thingId}' }]),
        reviewedApi: [{ method: 'POST', path: '/api/things/{thingId}' }],
        fetcher: async () => { throw new Error('connection lost'); },
    });
    await assert.rejects(uncertain.request({ method: 'POST', path: '/api/things/one' }), (error: unknown) =>
        error instanceof DelegatedErikApiError && error.outcome === 'unknown');
});

test('cancels response bodies that will not be consumed', async () => {
    let refusedCancelled = false;
    let wrongTypeCancelled = false;
    const grant = { method: 'GET', path: '/api/things/{thingId}' } as const;
    const refused = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation([grant]),
        reviewedApi: [grant],
        fetcher: async () => new Response(new ReadableStream({
            start(controller) { controller.enqueue(new Uint8Array([1])); },
            cancel() { refusedCancelled = true; },
        }), { status: 403 }),
    });
    await assert.rejects(refused.request({ method: 'GET', path: '/api/things/one' }), /api_refused/);
    assert.equal(refusedCancelled, true);

    const wrongType = new DelegatedErikApiClient({
        apiUrl: 'https://api-dev.helloerik.ai',
        invocation: invocation([grant]),
        reviewedApi: [grant],
        fetcher: async () => new Response(new ReadableStream({
            start(controller) { controller.enqueue(new Uint8Array([1])); },
            cancel() { wrongTypeCancelled = true; },
        }), { headers: { 'Content-Type': 'text/plain' } }),
    });
    await assert.rejects(wrongType.request({ method: 'GET', path: '/api/things/one' }), /invalid_api_response/);
    assert.equal(wrongTypeCancelled, true);
});
