import {
    delegatedErikApiHeaders,
    matchesToolServiceApiGrant,
    type ToolServiceApiGrant,
    type ToolServiceInvocation,
} from '@helloerik-ai/tool-service-runtime';
import { readBoundedResponse, REQUEST_LIMIT, RESULT_LIMIT } from './http.js';

export type DispatchOutcome = 'not-started' | 'unknown';

export class DelegatedErikApiError extends Error {
    constructor(readonly code: string, readonly outcome: DispatchOutcome, readonly status = 502) {
        super(code);
        this.name = 'DelegatedErikApiError';
    }
}

export interface DelegatedErikApiClientOptions {
    apiUrl: string;
    invocation: ToolServiceInvocation;
    reviewedApi: ToolServiceApiGrant[];
    fetcher?: typeof fetch;
}

export class DelegatedErikApiClient {
    readonly #apiUrl: string;
    readonly #invocation: ToolServiceInvocation;
    readonly #reviewedApi: ToolServiceApiGrant[];
    readonly #claimedApi: ToolServiceApiGrant[];
    readonly #fetcher: typeof fetch;

    constructor(options: DelegatedErikApiClientOptions) {
        this.#apiUrl = options.apiUrl;
        this.#invocation = options.invocation;
        this.#reviewedApi = options.reviewedApi.map(grant => ({ ...grant }));
        this.#claimedApi = options.invocation.api.map(grant => ({ ...grant }));
        this.#fetcher = options.fetcher ?? fetch;
    }

    async request(input: {
        method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
        path: string;
        body?: unknown;
    }): Promise<unknown> {
        let url: URL;
        try { url = new URL(input.path, this.#apiUrl); }
        catch { throw new DelegatedErikApiError('invalid_route', 'not-started', 400); }
        const rawPath = input.path.split(/[?#]/, 1)[0];
        if (!input.path.startsWith('/api/') || url.origin !== this.#apiUrl || rawPath !== url.pathname
            || !this.#reviewedApi.some(grant => matchesToolServiceApiGrant(grant, input.method, url.pathname))
            || !this.#claimedApi.some(grant => matchesToolServiceApiGrant(grant, input.method, url.pathname))) {
            throw new DelegatedErikApiError('route_not_granted', 'not-started', 403);
        }
        let body: string | undefined;
        if (input.body !== undefined) {
            try { body = JSON.stringify(input.body); }
            catch { throw new DelegatedErikApiError('invalid_request', 'not-started', 400); }
            if (Buffer.byteLength(body) > REQUEST_LIMIT) {
                throw new DelegatedErikApiError('request_too_large', 'not-started', 413);
            }
        }
        let response: Response;
        try {
            response = await this.#fetcher(url, {
                method: input.method,
                redirect: 'error',
                signal: this.#invocation.signal,
                headers: {
                    ...delegatedErikApiHeaders(this.#invocation.credential),
                    ...(body !== undefined && { 'Content-Type': 'application/json' }),
                },
                ...(body !== undefined && { body }),
            });
        } catch {
            throw new DelegatedErikApiError('outcome_unknown', 'unknown');
        }
        if (!response.ok) {
            await response.body?.cancel().catch(() => undefined);
            if (response.status >= 400 && response.status < 500 && response.status !== 408) {
                throw new DelegatedErikApiError('api_refused', 'not-started', response.status);
            }
            throw new DelegatedErikApiError('outcome_unknown', 'unknown');
        }
        if (response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
            await response.body?.cancel().catch(() => undefined);
            throw new DelegatedErikApiError('invalid_api_response', 'unknown');
        }
        try { return await readBoundedResponse(response, RESULT_LIMIT); }
        catch { throw new DelegatedErikApiError('invalid_api_response', 'unknown'); }
    }
}
