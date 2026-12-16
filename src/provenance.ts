import { readFileSync } from 'node:fs';

const fullCommit = /^[0-9a-f]{40}$/;

export function validateBuildCommit(environment: string, value: string | undefined): string {
    const commit = value?.trim();
    if (commit === 'development' && environment === 'local') return commit;
    if (!commit || !fullCommit.test(commit)) {
        throw new Error('Build provenance must be a full lowercase Git SHA outside local development');
    }
    return commit;
}

export function readBuildCommit(environment: string, path: URL = new URL('../build-commit', import.meta.url)): string {
    try {
        return validateBuildCommit(environment, readFileSync(path, 'utf8'));
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            if (environment === 'local') return 'development';
            throw new Error('Build provenance file is required outside local development', { cause: error });
        }
        throw error;
    }
}
