import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { TOOL_SERVICE_HEADERS, type ToolServiceApiGrant } from '@helloerik-ai/tool-service-runtime';

export const credential = 'a'.repeat(32);

export function invocationHeaders(overrides: Record<string, string> = {}): Record<string, string> {
    return {
        Authorization: `Bearer ${credential}`,
        [TOOL_SERVICE_HEADERS.service]: 'connection-tools',
        [TOOL_SERVICE_HEADERS.tool]: 'list_connectors',
        [TOOL_SERVICE_HEADERS.invocation]: 'invocation-1',
        [TOOL_SERVICE_HEADERS.deadline]: new Date(Date.now() + 30_000).toISOString(),
        'Content-Type': 'application/json',
        ...overrides,
    };
}

export function claimResponse(
    api: ToolServiceApiGrant[] = [{ method: 'GET', path: '/api/connectors' }],
    init?: RequestInit,
    toolName = 'list_connectors',
): Response {
    const observed = new Headers(init?.headers);
    return Response.json({
        invocation: {
            serviceId: 'connection-tools',
            toolName,
            invocationId: 'invocation-1',
            actorId: 'actor-1',
            organizationId: 'organization-1',
            conversationId: 'conversation-1',
            manifestRevision: 1,
            deadline: observed.get(TOOL_SERVICE_HEADERS.deadline) ?? invocationHeaders()[TOOL_SERVICE_HEADERS.deadline],
            api,
        },
    });
}

export async function withServer<T>(server: Server, run: (origin: string) => Promise<T>): Promise<T> {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try { return await run(`http://127.0.0.1:${port}`); }
    finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

export async function streamedRequest(origin: string, chunks: Buffer[], headers: Record<string, string>): Promise<{
    status: number;
    text: string;
}> {
    return new Promise((resolve, reject) => {
        const request = httpRequest(`${origin}/erik/tool-service/tools/list_connectors`, {
            method: 'POST',
            headers: { ...headers, 'Transfer-Encoding': 'chunked' },
        }, response => {
            const body: Buffer[] = [];
            response.on('data', chunk => body.push(Buffer.from(chunk)));
            response.on('end', () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(body).toString('utf8') }));
        });
        request.on('error', reject);
        for (const chunk of chunks) request.write(chunk);
        request.end();
    });
}

export async function stalledRequest(origin: string, headers: Record<string, string>): Promise<{
    status: number;
    text: string;
}> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const request = httpRequest(`${origin}/erik/tool-service/tools/list_connectors`, {
            method: 'POST',
            headers: { ...headers, 'Transfer-Encoding': 'chunked' },
        }, response => {
            const body: Buffer[] = [];
            response.on('data', chunk => body.push(Buffer.from(chunk)));
            response.on('end', () => {
                settled = true;
                clearTimeout(timeout);
                request.destroy();
                resolve({ status: response.statusCode ?? 0, text: Buffer.concat(body).toString('utf8') });
            });
        });
        request.on('error', error => {
            if (!settled) reject(error);
        });
        const timeout = setTimeout(() => {
            request.destroy();
            reject(new Error('Stalled request did not receive a bounded response'));
        }, 2_000);
        request.write('{"unfinished"');
    });
}
