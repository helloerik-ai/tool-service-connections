import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolServiceRegistrationError } from '@helloerik-ai/tool-service-runtime';
import {
    nextRegistrationDelay,
    REGISTRATION_ACCEPTANCE_RETRY_MS,
    REGISTRATION_HEARTBEAT_MS,
} from '../src/registration.js';

test('retries staged manifests quickly and uses a bounded steady heartbeat', () => {
    assert.equal(nextRegistrationDelay(new ToolServiceRegistrationError(409)), REGISTRATION_ACCEPTANCE_RETRY_MS);
    assert.equal(nextRegistrationDelay(), REGISTRATION_HEARTBEAT_MS);
    assert.equal(nextRegistrationDelay(new ToolServiceRegistrationError(401)), REGISTRATION_HEARTBEAT_MS);
});
