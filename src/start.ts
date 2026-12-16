import { createToolServiceApp } from './app.js';
import { readConfig } from './config.js';
import { exampleTextStats } from './example.js';
import { manifest } from './manifest.js';
import { readBuildCommit } from './provenance.js';
import { nextRegistrationDelay, registrationOptions, ToolServiceRegistration } from './registration.js';

const config = readConfig();
const buildCommit = readBuildCommit(config.environment);
const registration = new ToolServiceRegistration();
const server = createToolServiceApp({
    apiUrl: config.apiUrl,
    buildCommit,
    manifest,
    registration: registration.current,
    tools: { example_text_stats: exampleTextStats },
});

async function register(): Promise<void> {
    await registration.refresh(registrationOptions(config));
}

let stopping = false;
let registrationTimer: NodeJS.Timeout | undefined;
async function refreshRegistration(): Promise<void> {
    let error: unknown;
    try { await register(); }
    catch (caught) {
        error = caught;
        console.error(JSON.stringify({ event: 'registration_failed' }));
    }
    if (!stopping) {
        registrationTimer = setTimeout(() => void refreshRegistration(), nextRegistrationDelay(error));
        registrationTimer.unref();
    }
}

server.listen(config.port, config.host, () => {
    console.log(JSON.stringify({ event: 'listening', environment: config.environment, port: config.port, buildCommit }));
    void refreshRegistration();
});

async function shutdown(): Promise<void> {
    if (stopping) return;
    stopping = true;
    if (registrationTimer) clearTimeout(registrationTimer);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
