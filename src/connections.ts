import type { JsonValue } from '@helloerik-ai/tool-service-runtime';
import { DelegatedErikApiError } from './erik-api.js';
import { ToolExecutionError, type ToolHandler } from './app.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONNECTOR_ID = /^[a-z][a-z0-9-]{1,49}$/;
const LEVELS = new Set(['read', 'prepare', 'change', 'irreversible']);
const MAX_ITEMS = 200;
const MAX_PROVIDER_DATA_BYTES = 32 * 1024;
const SECRET_VALUE = /(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bBearer\s+\S+|\bxox[baprs]-[A-Za-z0-9-]+|\bsk-[A-Za-z0-9_-]{20,}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|https?:\/\/[^\s/:]+:[^\s/@]+@|\b(?:token|secret|password|authorization)\s*[:=]\s*\S+|(?:^|[-_])secret(?:$|[-_]))/i;

function secretField(key: string): boolean {
    const normalized = key.replaceAll(/[^a-z0-9]/gi, '').toLowerCase();
    return ['password', 'passphrase', 'secret', 'credential', 'privatekey', 'apikey', 'accesskey', 'signingkey',
        'sessionkey', 'token', 'authorization', 'authentication', 'auth', 'cookie']
        .some(name => normalized === name || normalized.endsWith(name))
        || normalized.endsWith('key') || normalized.includes('webhook');
}

function record(value: unknown): Record<string, unknown> {
    if (!value || Array.isArray(value) || typeof value !== 'object'
        || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return value as Record<string, unknown>;
}

function exactArguments(value: Record<string, JsonValue>, allowed: readonly string[], required: readonly string[] = []): void {
    const keys = Object.keys(value);
    if (keys.some(key => !allowed.includes(key)) || required.some(key => !keys.includes(key))) {
        throw new ToolExecutionError('invalid_arguments', 'The tool arguments are invalid.', 'not-started', 400);
    }
}

function string(value: unknown, max: number, label = 'response'): string {
    if (typeof value !== 'string' || !value || value.length > max) {
        throw new ToolExecutionError('invalid_api_response', `Erik returned an invalid ${label}.`, 'unknown', 502);
    }
    return value;
}

function timestamp(value: unknown): string {
    const result = string(value, 40);
    const parsed = new Date(result);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== result) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return result;
}

function connectionId(value: unknown, argument = false): string {
    if (typeof value !== 'string' || !UUID.test(value)) {
        throw new ToolExecutionError(argument ? 'invalid_arguments' : 'invalid_api_response',
            argument ? 'A valid connection id is required.' : 'Erik returned an invalid response.',
            argument ? 'not-started' : 'unknown', argument ? 400 : 502);
    }
    return value;
}

function boundedJson(value: unknown, state: { nodes: number }, depth = 0): JsonValue {
    if (++state.nodes > 500 || depth > 6) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        if (value.length > 2_000 || SECRET_VALUE.test(value)) {
            throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
        }
        return value;
    }
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (Array.isArray(value)) {
        if (value.length > 100) throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
        return value.map(item => boundedJson(item, state, depth + 1));
    }
    const source = record(value);
    const entries = Object.entries(source);
    if (entries.length > 100 || entries.some(([key]) => !key || key.length > 80 || key.includes('.') || key.startsWith('$')
        || ['__proto__', 'constructor', 'prototype'].includes(key) || secretField(key))) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return Object.fromEntries(entries.map(([key, item]) => [key, boundedJson(item, state, depth + 1)]));
}

function providerData(value: unknown): Record<string, JsonValue> {
    const result = boundedJson(value, { nodes: 0 });
    if (!result || Array.isArray(result) || typeof result !== 'object'
        || Buffer.byteLength(JSON.stringify(result)) > MAX_PROVIDER_DATA_BYTES) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return result;
}

function safeConnector(value: unknown): JsonValue {
    const source = record(value);
    const id = string(source.id, 50);
    if (!CONNECTOR_ID.test(id)) throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    return { id, name: string(source.name, 120) };
}

function safeResource(value: unknown): JsonValue {
    const source = record(value);
    const match = source.match;
    if (match !== undefined && match !== 'exact' && match !== 'subtree') {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return {
        type: string(source.type, 100),
        id: string(source.id, 300),
        label: string(source.label, 500),
        ...(match !== undefined && { match }),
    };
}

function safeConnection(value: unknown): Record<string, JsonValue> {
    const source = record(value);
    if (!['org', 'member'].includes(String(source.scope)) || !['active', 'revoked'].includes(String(source.status))
        || !LEVELS.has(String(source.maxLevel))) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    const resources = source.resources;
    if (resources !== undefined && (!Array.isArray(resources) || resources.length > MAX_ITEMS)) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    for (const booleanField of ['configured', 'deletionRetainsHistory']) {
        if (source[booleanField] !== undefined && typeof source[booleanField] !== 'boolean') {
            throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
        }
    }
    return {
        id: connectionId(source.id),
        service: (() => {
            const service = string(source.service, 50);
            if (!CONNECTOR_ID.test(service)) {
                throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
            }
            return service;
        })(),
        label: string(source.label, 500),
        scope: source.scope as 'org' | 'member',
        status: source.status as 'active' | 'revoked',
        maxLevel: source.maxLevel as 'read' | 'prepare' | 'change' | 'irreversible',
        ...(source.configured !== undefined && { configured: source.configured as boolean }),
        ...(source.deletionRetainsHistory !== undefined && { deletionRetainsHistory: source.deletionRetainsHistory as boolean }),
        ...(resources !== undefined && { resources: resources.map(safeResource) }),
        ...(source.resourceType !== undefined && { resourceType: string(source.resourceType, 100) }),
    };
}

function safeDescription(value: unknown): JsonValue {
    const source = record(value);
    const connection = record(source.connection);
    const creator = record(connection.creator);
    const lifecycle = connection.lifecycle;
    if (!['org', 'member'].includes(String(connection.scope)) || !['connected', 'setup', 'disconnected'].includes(String(lifecycle))) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    let safeCreator: JsonValue;
    if (typeof creator.name === 'string' && creator.name && creator.name.length <= 300 && Object.keys(creator).length === 1) {
        safeCreator = { name: creator.name };
    } else if (creator.unavailable === true && Object.keys(creator).length === 1) {
        safeCreator = { unavailable: true };
    } else {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    const provider = record(source.provider);
    let safeProvider: JsonValue;
    if (provider.state === 'unavailable') {
        safeProvider = { state: 'unavailable' };
    } else if (provider.state === 'live' || provider.state === 'cached') {
        safeProvider = {
            state: provider.state,
            observedAt: timestamp(provider.observedAt),
            description: (() => {
                const description = string(provider.description, 1_000).trim();
                if (!description || SECRET_VALUE.test(description)) {
                    throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
                }
                return description;
            })(),
            data: providerData(provider.data),
        };
    } else {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return {
        connection: {
            id: connectionId(connection.id),
            label: string(connection.label, 500),
            scope: connection.scope as 'org' | 'member',
            creator: safeCreator,
            createdAt: timestamp(connection.createdAt),
            lifecycle: lifecycle as 'connected' | 'setup' | 'disconnected',
        },
        connector: safeConnector(source.connector),
        provider: safeProvider,
    };
}

function reconciliationLifecycle(value: unknown): string {
    const safe = safeDescription(value) as Record<string, JsonValue>;
    const safeConnection = record(safe.connection);
    return String(safeConnection.lifecycle);
}

function shouldReconcile(error: unknown): boolean {
    return error instanceof DelegatedErikApiError && (error.status === 409 || error.outcome === 'unknown')
        || error instanceof ToolExecutionError && error.outcome === 'unknown';
}

async function reconcileConnection(
    context: Parameters<ToolHandler>[1],
    id: string,
    completed: (lifecycle: string) => boolean,
): Promise<void> {
    try {
        const lifecycle = reconciliationLifecycle(await context.erik.request({
            method: 'GET', path: `/api/connections/${encodeURIComponent(id)}/description`,
        }));
        if (completed(lifecycle)) return;
    } catch {
        // The mutation outcome remains unknown unless the safe read proves the requested lifecycle.
    }
    throw new ToolExecutionError('outcome_unknown', 'The Erik API operation may have completed.', 'unknown', 502);
}

function safeSetupResult(value: unknown, expectedConnectionId?: string): Record<string, JsonValue> {
    const source = record(value);
    if (Object.keys(source).some(key => !['connection', 'setupRequired'].includes(key)) || source.setupRequired !== true) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an unsafe setup response.', 'unknown', 502);
    }
    const connection = safeConnection(source.connection);
    if (expectedConnectionId !== undefined && connection.id !== expectedConnectionId) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return { connection, setupRequired: true };
}

function setupWrapper(result: Record<string, JsonValue>): JsonValue {
    const id = result.connection && !Array.isArray(result.connection) && typeof result.connection === 'object'
        ? result.connection.id : undefined;
    return {
        $erik: {
            version: 1,
            modelResult: result,
            clientAction: { type: 'continue_connection_setup', connectionId: connectionId(id) },
        },
    };
}

export const listConnectors: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, []);
    const result = await context.erik.request({ method: 'GET', path: '/api/connectors' });
    if (!Array.isArray(result) || result.length > MAX_ITEMS) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return { connectors: result.map(safeConnector) };
};

export const listConnections: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, []);
    const result = await context.erik.request({ method: 'GET', path: '/api/connections' });
    if (!Array.isArray(result) || result.length > MAX_ITEMS) {
        throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
    }
    return { connections: result.map(safeConnection) };
};

export const describeConnection: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['connectionId'], ['connectionId']);
    const id = connectionId(argumentsValue.connectionId, true);
    return safeDescription(await context.erik.request({
        method: 'GET', path: `/api/connections/${encodeURIComponent(id)}/description`,
    }));
};

export const createOrganizationConnection: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['connectorId', 'label'], ['connectorId']);
    const connectorId = argumentsValue.connectorId;
    if (typeof connectorId !== 'string' || !CONNECTOR_ID.test(connectorId)
        || (argumentsValue.label !== undefined && (typeof argumentsValue.label !== 'string'
            || !argumentsValue.label.trim() || argumentsValue.label.length > 100))) {
        throw new ToolExecutionError('invalid_arguments', 'The tool arguments are invalid.', 'not-started', 400);
    }
    const result = await context.erik.request({
        method: 'POST', path: '/api/connections',
        body: {
            connectorId,
            scope: 'org',
            requestId: context.invocation.invocationId,
            ...(argumentsValue.label !== undefined && { label: argumentsValue.label.trim() }),
        },
    });
    return setupWrapper(safeSetupResult(result));
};

export const retryConnectionSetup: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['connectionId'], ['connectionId']);
    const id = connectionId(argumentsValue.connectionId, true);
    const result = await context.erik.request({ method: 'POST', path: `/api/connections/${encodeURIComponent(id)}/setup`, body: {} });
    return setupWrapper(safeSetupResult(result, id));
};

export const disconnectConnection: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['connectionId'], ['connectionId']);
    const id = connectionId(argumentsValue.connectionId, true);
    try {
        const source = record(await context.erik.request({
            method: 'POST', path: `/api/connections/${encodeURIComponent(id)}/disconnect`, body: {},
        }));
        if (source.ok !== true) {
            throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
        }
    } catch (error) {
        if (!shouldReconcile(error)) throw error;
        await reconcileConnection(context, id, lifecycle => lifecycle === 'disconnected');
    }
    return { ok: true, connectionId: id };
};

export const reconnectConnection: ToolHandler = async (argumentsValue, context) => {
    exactArguments(argumentsValue, ['connectionId'], ['connectionId']);
    const id = connectionId(argumentsValue.connectionId, true);
    try {
        const reconnected = record(await context.erik.request({
            method: 'POST', path: `/api/connections/${encodeURIComponent(id)}/reconnect`, body: {},
        }));
        if (reconnected.ok !== true) {
            throw new ToolExecutionError('invalid_api_response', 'Erik returned an invalid response.', 'unknown', 502);
        }
    } catch (error) {
        if (!shouldReconcile(error)) throw error;
        await reconcileConnection(context, id, lifecycle => lifecycle === 'setup');
    }
    try {
        const result = await context.erik.request({
            method: 'POST', path: `/api/connections/${encodeURIComponent(id)}/setup`, body: {},
        });
        return setupWrapper(safeSetupResult(result, id));
    } catch (error) {
        if (error instanceof DelegatedErikApiError || error instanceof ToolExecutionError) {
            throw new ToolExecutionError('outcome_unknown', 'The connection was reconnected but setup may not have started.', 'unknown', 502);
        }
        throw error;
    }
};
