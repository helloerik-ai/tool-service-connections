import type { IncomingMessage, ServerResponse } from 'node:http';

export const REQUEST_LIMIT = 256 * 1024;
export const RESULT_LIMIT = 1024 * 1024;

export async function readBoundedBody(
    req: IncomingMessage,
    signal: AbortSignal,
    limit = REQUEST_LIMIT,
): Promise<Buffer> {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) throw new Error('Request is too large');
    return new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let settled = false;
        const cleanup = () => {
            req.off('data', onData);
            req.off('end', onEnd);
            req.off('error', onError);
            signal.removeEventListener('abort', onAbort);
        };
        const fail = (error: Error) => {
            if (settled) return;
            settled = true;
            req.pause();
            cleanup();
            reject(error);
        };
        const onData = (chunk: Buffer | Uint8Array | string) => {
            const bytes = Buffer.from(chunk);
            size += bytes.byteLength;
            if (size > limit) {
                fail(new Error('Request is too large'));
                return;
            }
            chunks.push(bytes);
        };
        const onEnd = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(Buffer.concat(chunks));
        };
        const onError = (error: Error) => fail(error);
        const onAbort = () => fail(signal.reason instanceof Error ? signal.reason : new Error('Request aborted'));
        req.on('data', onData);
        req.once('end', onEnd);
        req.once('error', onError);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
    });
}

export async function readBoundedResponse(response: Response, limit = RESULT_LIMIT): Promise<unknown> {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limit) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error('Response is too large');
    }
    if (!response.body) throw new Error('Response body is required');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
            await reader.cancel();
            throw new Error('Response is too large');
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export function sendJson(res: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
    const data = JSON.stringify(value);
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data).toString(),
        'Cache-Control': 'no-store',
        ...headers,
    });
    res.end(data);
}
