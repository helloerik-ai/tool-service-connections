import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { readEnvironment } from '@helloerik-ai/tool-service-deployment/environment';
import { readConfig } from '../src/config.js';

test('runtime configuration fixes each environment to its Erik API and service origin', () => {
    const base = {
        ERIK_ENVIRONMENT: 'dev',
        ERIK_API_URL: 'https://api-dev.helloerik.ai',
        PUBLIC_URL: 'https://connection-tools-dev.helloerik.ai',
        ERIK_TOOL_SERVICE_REGISTRATION_SECRET: 'not-a-real-secret',
    };
    assert.equal(readConfig(base).apiUrl, base.ERIK_API_URL);
    assert.throws(() => readConfig({ ...base, ERIK_API_URL: 'https://api.helloerik.ai' }), /does not match/);
    assert.throws(() => readConfig({ ...base, PUBLIC_URL: 'https://other-dev.helloerik.ai' }), /does not match/);
});

test('descriptors use connection-tools identity and operator-confirmed manifest revisions', async () => {
    const dev = await readEnvironment('environments/dev.json', true);
    assert.equal(dev.serviceId, 'connection-tools');
    assert.equal(dev.erikApiUrl, 'https://api-dev.helloerik.ai');
    assert.equal(dev.deployHost, 'runner@34.51.246.205');
    assert.equal(dev.expectedManifestRevision, 1);
    const production = await readEnvironment('environments/production.json', true);
    assert.equal(production.serviceId, 'connection-tools');
    assert.equal(production.erikApiUrl, 'https://api.helloerik.ai');
    assert.equal(production.serviceOrigin, 'https://connection-tools.helloerik.ai');
    assert.equal(production.expectedManifestRevision, 1);
    assert.equal(production.deploymentBlockedReason, undefined);
});

test('pod descriptor matches Dev and uses private tool-service configuration', async () => {
    const [environment, pod] = await Promise.all([
        readFile('environments/dev.json', 'utf8').then(JSON.parse),
        readFile('deploy/pod.yaml', 'utf8'),
    ]);
    const podName = pod.match(/metadata:\s*\n\s+name:\s*(\S+)/)?.[1];
    const container = pod.match(/containers:\s*\n\s+- name:\s*(\S+)/)?.[1];
    assert.equal(`${podName}-${container}`, environment.podName);
    assert.match(pod, /name: HOST, value: "0\.0\.0\.0"/);
    assert.match(pod, /\/run\/tool-service\/runtime\.env/);
});

test('Velumi generated Dockerfile is the only ignored generated source input', () => {
    assert.equal(execFileSync('git', ['check-ignore', 'Dockerfile.generated'], { encoding: 'utf8' }).trim(), 'Dockerfile.generated');
});
