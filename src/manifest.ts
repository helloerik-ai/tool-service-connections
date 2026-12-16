import { parseToolServiceManifest } from '@helloerik-ai/tool-service-runtime';

export const manifest = parseToolServiceManifest({
    version: 1,
    service: {
        id: 'tool-service-name',
        name: 'Tool service name',
        description: 'Example independently deployed Erik tool service.',
    },
    tools: [{
        name: 'example_text_stats',
        title: 'Count text',
        description: 'Returns deterministic character and word counts for bounded input text.',
        inputSchema: {
            type: 'object',
            properties: { text: { type: 'string', maxLength: 1000 } },
            required: ['text'],
            additionalProperties: false,
        },
        outputSchema: {
            type: 'object',
            properties: {
                characterCount: { type: 'integer', minimum: 0 },
                wordCount: { type: 'integer', minimum: 0 },
            },
            required: ['characterCount', 'wordCount'],
            additionalProperties: false,
        },
        api: [],
    }],
});
