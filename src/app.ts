import { createServer, type IncomingMessage } from 'node:http';
import {
    claimToolServiceInvocation,
    parseToolServiceArguments,
    parseToolServiceInvocationRequest,
    parseToolServiceResult,
    toolServiceInvocationPath,
    ToolServiceInvocationError,
    type JsonValue,
    type ToolServiceInvocation,
    type ToolServiceManifest,
} from '@helloerik-ai/tool-service-runtime';
import { DelegatedErikApiClient, DelegatedErikApiError } from './erik-api.js';
import { readBoundedBody, RESULT_LIMIT, sendJson } from './http.js';

export class ToolExecutionError extends Error {
    constructor(
        readonly code: string,
        readonly safeMessage: string,
        readonly outcome: 'not-started' | 'unknown',
        readonly status = 500,
    ) {
        super(code);
        this.name = 'ToolExecutionError';
    }
}

export interface ToolContext {
    invocation: ToolServiceInvocation;
    erik: DelegatedErikApiClient;
}

export type ToolHandler = (argumentsValue: Record<string, JsonValue>, context: ToolContext) => Promise<JsonValue>;

export interface ToolServiceAppOptions {
    apiUrl: string;
    buildCommit: string;
    manifest: ToolServiceManifest;
    registration: () => { manifestRevision: number; manifestDigest: string } | undefined;
    tools: Record<string, ToolHandler>;
    fetcher?: typeof fetch;
}

function sameApiGrants(left: ToolServiceInvocation['api'], right: ToolServiceInvocation['api']): boolean {
    return left.length === right.length
        && left.every((grant, index) => grant.method === right[index]?.method && grant.path === right[index]?.path);
}

function safeError(status: number, code: string, message: string, outcome: 'not-started' | 'unknown') {
    const safeStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
    const safeCode = /^[a-z][a-z0-9_]{1,63}$/.test(code) ? code : 'tool_failed';
    const safeMessage = typeof message === 'string' && message.trim()
        ? message.slice(0, 500) : 'The tool request failed.';
    return {
        status: safeStatus,
        value: parseToolServiceResult(safeStatus, { error: { code: safeCode, message: safeMessage, outcome } }),
    };
}

function requestSignal(req: IncomingMessage, onResponseClose: (listener: () => void) => void): AbortSignal {
    const controller = new AbortController();
    const abort = () => controller.abort(new Error('Invocation request was abandoned'));
    req.once('aborted', abort);
    onResponseClose(abort);
    if (req.aborted) abort();
    return controller.signal;
}

function serializedResult(value: JsonValue): { status: number; value: unknown } {
    try {
        const envelope = { result: value };
        const encoded = JSON.stringify(envelope);
        if (Buffer.byteLength(encoded) > RESULT_LIMIT) throw new Error('Result is too large');
        return { status: 200, value: parseToolServiceResult(200, JSON.parse(encoded)) };
    } catch {
        return safeError(500, 'invalid_result', 'The tool returned an invalid result.', 'unknown');
    }
}

export function createToolServiceApp(options: ToolServiceAppOptions) {
    const toolNames = new Set(options.manifest.tools.map(tool => tool.name));
    if (Object.keys(options.tools).some(name => !toolNames.has(name))
        || options.manifest.tools.some(tool => typeof options.tools[tool.name] !== 'function')) {
        throw new Error('Tool handlers must exactly match the manifest');
    }
    return createServer(async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (req.method === 'GET' && url.pathname === '/health') {
            const registration = options.registration();
            sendJson(res, registration ? 200 : 503, {
                status: registration ? 'ready' : 'starting',
                buildCommit: options.buildCommit,
                ...(registration && registration),
            });
            return;
        }
        if (req.method === 'GET' && url.pathname === '/.well-known/erik-tool-service.json') {
            sendJson(res, 200, options.manifest);
            return;
        }
        const tool = options.manifest.tools.find(candidate => url.pathname === toolServiceInvocationPath(candidate.name));
        if (!tool) {
            sendJson(res, 404, safeError(404, 'tool_not_found', 'Tool not found.', 'not-started').value);
            return;
        }
        if (req.method !== 'POST') {
            sendJson(res, 405, safeError(405, 'method_not_allowed', 'Method not allowed.', 'not-started').value, { Allow: 'POST' });
            return;
        }
        if (req.headers['content-type']?.trim().toLowerCase() !== 'application/json') {
            sendJson(res, 415, safeError(415, 'unsupported_media_type', 'Content-Type must be application/json.', 'not-started').value);
            return;
        }
        let invocationRequest;
        try {
            invocationRequest = parseToolServiceInvocationRequest(req.headers, {
                serviceId: options.manifest.service.id,
                toolName: tool.name,
            }, { signal: requestSignal(req, listener => res.once('close', listener)) });
        } catch (error) {
            const status = error instanceof ToolServiceInvocationError ? error.status : 401;
            sendJson(res, status, safeError(status, 'invalid_invocation',
                status === 408 ? 'Invocation deadline expired.' : 'Invocation authentication required.', 'not-started').value);
            return;
        }
        let argumentsValue: Record<string, JsonValue>;
        try {
            const bytes = await readBoundedBody(req, invocationRequest.signal);
            argumentsValue = parseToolServiceArguments(JSON.parse(bytes.toString('utf8')));
        } catch {
            if (!res.destroyed) {
                const status = invocationRequest.signal.aborted ? 408 : 400;
                sendJson(res, status, safeError(status,
                    status === 408 ? 'invalid_invocation' : 'invalid_arguments',
                    status === 408 ? 'Invocation deadline expired.' : 'A bounded JSON object is required.',
                    'not-started').value, { Connection: 'close' });
            }
            return;
        }
        let invocation: ToolServiceInvocation;
        try {
            invocation = await claimToolServiceInvocation({
                apiUrl: options.apiUrl,
                request: invocationRequest,
                ...(options.fetcher && { fetcher: options.fetcher }),
            });
            if (!sameApiGrants(tool.api, invocation.api)) {
                throw new ToolServiceInvocationError('claim-failed', 'api', 502);
            }
        } catch (error) {
            const status = error instanceof ToolServiceInvocationError && [401, 408].includes(error.status) ? error.status : 502;
            const code = status === 502 ? 'claim_unavailable' : 'invalid_invocation';
            sendJson(res, status, safeError(status, code,
                status === 502 ? 'Erik could not verify the invocation.' : 'Invocation authentication required.', 'not-started').value);
            return;
        }
        try {
            const result = await options.tools[tool.name]!(argumentsValue, {
                invocation,
                erik: new DelegatedErikApiClient({
                    apiUrl: options.apiUrl,
                    invocation,
                    reviewedApi: tool.api,
                    ...(options.fetcher && { fetcher: options.fetcher }),
                }),
            });
            if (invocation.signal.aborted) throw new ToolExecutionError('cancelled', 'The operation may have completed.', 'unknown', 408);
            const response = serializedResult(result);
            sendJson(res, response.status, response.value);
        } catch (error) {
            const safe = error instanceof ToolExecutionError
                ? safeError(error.status, error.code, error.safeMessage, error.outcome)
                : error instanceof DelegatedErikApiError
                    ? safeError(error.status, error.code,
                        error.outcome === 'unknown' ? 'The Erik API operation may have completed.' : 'Erik refused the API request.',
                        error.outcome)
                : safeError(500, 'tool_failed', 'The tool may have started but did not return a result.', 'unknown');
            if (!res.destroyed) sendJson(res, safe.status, safe.value);
        }
    });
}
