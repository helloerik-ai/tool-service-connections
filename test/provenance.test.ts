import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { selectBuildCommit } from '@helloerik-ai/tool-service-deployment/provenance';
import { readBuildCommit, validateBuildCommit } from '../src/provenance.js';

const commit = '0123456789abcdef0123456789abcdef01234567';

test('build provenance comes from clean Git and development identity stays local', () => {
    assert.equal(selectBuildCommit(commit, false, 'production'), commit);
    assert.equal(selectBuildCommit(commit, true, 'local'), 'development');
    assert.throws(() => selectBuildCommit(commit, true, 'dev'), /dirty Git checkout/);
    assert.equal(validateBuildCommit('local', 'development\n'), 'development');
    assert.throws(() => validateBuildCommit('production', 'development'), /full lowercase Git SHA/);
});

test('runtime requires generated provenance outside local development', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tool-service-provenance-'));
    const path = join(directory, 'build-commit');
    try {
        await writeFile(path, `${commit}\n`);
        assert.equal(readBuildCommit('production', pathToFileURL(path)), commit);
        await rm(path);
        assert.equal(readBuildCommit('local', pathToFileURL(path)), 'development');
        assert.throws(() => readBuildCommit('dev', pathToFileURL(path)), /required outside local/);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
