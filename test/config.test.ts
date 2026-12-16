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
        PUBLIC_URL: 'https://tool-service-name-dev.helloerik.ai',
        ERIK_TOOL_SERVICE_REGISTRATION_SECRET: 'not-a-real-secret',
    };
    assert.equal(readConfig(base).apiUrl, base.ERIK_API_URL);
    assert.throws(() => readConfig({ ...base, ERIK_API_URL: 'https://api.helloerik.ai' }), /does not match/);
    assert.throws(() => readConfig({ ...base, PUBLIC_URL: 'https://other-dev.helloerik.ai' }), /does not match/);
});

test('descriptors use tool-service identity and block unprovisioned Dev', async () => {
    const dev = await readEnvironment('environments/dev.json');
    assert.equal(dev.serviceId, 'tool-service-name');
    assert.equal(dev.erikApiUrl, 'https://api-dev.helloerik.ai');
    assert.match(dev.deploymentBlockedReason ?? '', /Provision/);
    await assert.rejects(readEnvironment('environments/dev.json', true), /Provision/);
    const production = await readEnvironment('environments/production.json');
    assert.equal(production.serviceId, 'tool-service-name');
    assert.equal(production.erikApiUrl, 'https://api.helloerik.ai');
    assert.equal(production.serviceOrigin, 'https://tool-service-name.helloerik.ai');
    assert.match(production.deploymentBlockedReason ?? '', /manifest revision/);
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
