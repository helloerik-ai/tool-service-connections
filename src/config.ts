import { manifest } from './manifest.js';

export interface Config {
    host: string;
    port: number;
    environment: 'local' | 'dev' | 'production';
    apiUrl: string;
    publicUrl: string;
    registrationSecret: string;
}

const apiUrls = {
    local: 'http://127.0.0.1:3001',
    dev: 'https://api-dev.helloerik.ai',
    production: 'https://api.helloerik.ai',
} as const;

function origin(name: string, value: string, local: boolean): string {
    const url = new URL(value);
    const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password
        || (url.protocol !== 'https:' && !(local && loopback && url.protocol === 'http:'))) {
        throw new Error(`Invalid ${name}`);
    }
    return url.origin;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
    const required = (name: string): string => {
        const value = env[name];
        if (!value) throw new Error(`${name} is required`);
        return value;
    };
    const environment = required('ERIK_ENVIRONMENT');
    if (environment !== 'local' && environment !== 'dev' && environment !== 'production') {
        throw new Error('Invalid ERIK_ENVIRONMENT');
    }
    const port = Number(env.PORT ?? 3000);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
    const apiUrl = origin('ERIK_API_URL', required('ERIK_API_URL'), environment === 'local');
    if (apiUrl !== apiUrls[environment]) throw new Error('ERIK_API_URL does not match ERIK_ENVIRONMENT');
    const publicUrl = origin('PUBLIC_URL', required('PUBLIC_URL'), environment === 'local');
    if (environment !== 'local') {
        const suffix = environment === 'dev' ? '-dev.helloerik.ai' : '.helloerik.ai';
        if (new URL(publicUrl).hostname !== `${manifest.service.id}${suffix}`) {
            throw new Error('PUBLIC_URL does not match service identity and environment');
        }
    }
    return {
        host: env.HOST ?? '127.0.0.1',
        port,
        environment,
        apiUrl,
        publicUrl,
        registrationSecret: required('ERIK_TOOL_SERVICE_REGISTRATION_SECRET'),
    };
}
