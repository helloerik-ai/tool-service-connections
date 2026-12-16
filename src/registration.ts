import {
    registerToolService,
    ToolServiceRegistrationError,
    type RegisterToolServiceOptions,
    type ToolServiceRegistrationResult,
} from '@helloerik-ai/tool-service-runtime';
import type { Config } from './config.js';
import { manifest } from './manifest.js';

export const REGISTRATION_HEARTBEAT_MS = 5 * 60_000;
export const REGISTRATION_ACCEPTANCE_RETRY_MS = 3_000;

export function nextRegistrationDelay(error?: unknown): number {
    return error instanceof ToolServiceRegistrationError && error.status === 409
        ? REGISTRATION_ACCEPTANCE_RETRY_MS
        : REGISTRATION_HEARTBEAT_MS;
}

export function registrationOptions(
    config: Pick<Config, 'apiUrl' | 'publicUrl' | 'registrationSecret'>,
): RegisterToolServiceOptions {
    return {
        apiUrl: config.apiUrl,
        serviceId: manifest.service.id,
        expectedDomain: new URL(config.publicUrl).host,
        secret: config.registrationSecret,
    };
}

export class ToolServiceRegistration {
    #result: ToolServiceRegistrationResult | undefined;

    readonly current = (): ToolServiceRegistrationResult | undefined => this.#result;

    async refresh(options: RegisterToolServiceOptions): Promise<ToolServiceRegistrationResult> {
        const result = await registerToolService(options);
        this.#result = result;
        return result;
    }
}
