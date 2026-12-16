import { parseToolServiceManifest } from '@helloerik-ai/tool-service-runtime';

const emptyInput = { type: 'object', properties: {}, additionalProperties: false } as const;
const connectionIdInput = {
    type: 'object',
    properties: { connectionId: { type: 'string', format: 'uuid' } },
    required: ['connectionId'],
    additionalProperties: false,
} as const;
const connector = {
    type: 'object',
    properties: {
        id: { type: 'string', minLength: 2, maxLength: 50 },
        name: { type: 'string', minLength: 1, maxLength: 120 },
    },
    required: ['id', 'name'],
    additionalProperties: false,
} as const;
const resource = {
    type: 'object',
    properties: {
        type: { type: 'string', minLength: 1, maxLength: 100 },
        id: { type: 'string', minLength: 1, maxLength: 300 },
        label: { type: 'string', minLength: 1, maxLength: 500 },
        match: { type: 'string', enum: ['exact', 'subtree'] },
    },
    required: ['type', 'id', 'label'],
    additionalProperties: false,
} as const;
const connection = {
    type: 'object',
    properties: {
        id: { type: 'string', format: 'uuid' },
        service: { type: 'string', minLength: 1, maxLength: 50 },
        label: { type: 'string', minLength: 1, maxLength: 500 },
        scope: { type: 'string', enum: ['org', 'member'] },
        status: { type: 'string', enum: ['active', 'revoked'] },
        maxLevel: { type: 'string', enum: ['read', 'prepare', 'change', 'irreversible'] },
        configured: { type: 'boolean' },
        deletionRetainsHistory: { type: 'boolean' },
        resources: { type: 'array', items: resource, maxItems: 200 },
        resourceType: { type: 'string', minLength: 1, maxLength: 100 },
    },
    required: ['id', 'service', 'label', 'scope', 'status', 'maxLevel'],
    additionalProperties: false,
} as const;
const setupResult = {
    type: 'object',
    properties: { connection, setupRequired: { const: true } },
    required: ['connection', 'setupRequired'],
    additionalProperties: false,
} as const;
const setupWrapper = {
    type: 'object',
    properties: {
        $erik: {
            type: 'object',
            properties: {
                version: { const: 1 },
                modelResult: setupResult,
                clientAction: {
                    type: 'object',
                    properties: {
                        type: { const: 'continue_connection_setup' },
                        connectionId: { type: 'string', format: 'uuid' },
                    },
                    required: ['type', 'connectionId'],
                    additionalProperties: false,
                },
            },
            required: ['version', 'modelResult', 'clientAction'],
            additionalProperties: false,
        },
    },
    required: ['$erik'],
    additionalProperties: false,
} as const;

export const manifest = parseToolServiceManifest({
    version: 1,
    service: {
        id: 'connection-tools',
        name: 'Connection tools',
        description: 'Lists, describes, creates, reconnects, and disconnects organization connections through Erik.',
    },
    tools: [
        {
            name: 'list_connectors',
            title: 'List available connectors',
            description: 'Lists the connectors currently available for new organization connections.',
            inputSchema: emptyInput,
            outputSchema: {
                type: 'object', properties: { connectors: { type: 'array', items: connector, maxItems: 200 } },
                required: ['connectors'], additionalProperties: false,
            },
            api: [{ method: 'GET', path: '/api/connectors' }],
        },
        {
            name: 'list_connections',
            title: 'List connections',
            description: 'Lists the current organization connections and their safe status, capability, and resource information.',
            inputSchema: emptyInput,
            outputSchema: {
                type: 'object', properties: { connections: { type: 'array', items: connection, maxItems: 200 } },
                required: ['connections'], additionalProperties: false,
            },
            api: [{ method: 'GET', path: '/api/connections' }],
        },
        {
            name: 'describe_connection',
            title: 'Describe a connection',
            description: 'Returns the safe identity, creator, lifecycle, connector, and provider description for one connection.',
            inputSchema: connectionIdInput,
            outputSchema: {
                type: 'object',
                properties: {
                    connection: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', format: 'uuid' },
                            label: { type: 'string', minLength: 1, maxLength: 500 },
                            scope: { type: 'string', enum: ['org', 'member'] },
                            creator: {
                                anyOf: [
                                    { type: 'object', properties: { name: { type: 'string', minLength: 1, maxLength: 300 } }, required: ['name'], additionalProperties: false },
                                    { type: 'object', properties: { unavailable: { const: true } }, required: ['unavailable'], additionalProperties: false },
                                ],
                            },
                            createdAt: { type: 'string', maxLength: 40 },
                            lifecycle: { type: 'string', enum: ['connected', 'setup', 'disconnected'] },
                        },
                        required: ['id', 'label', 'scope', 'creator', 'createdAt', 'lifecycle'],
                        additionalProperties: false,
                    },
                    connector,
                    provider: {
                        anyOf: [
                            { type: 'object', properties: { state: { const: 'unavailable' } }, required: ['state'], additionalProperties: false },
                            {
                                type: 'object',
                                properties: {
                                    state: { type: 'string', enum: ['live', 'cached'] },
                                    observedAt: { type: 'string', maxLength: 40 },
                                    description: { type: 'string', minLength: 1, maxLength: 1000 },
                                    data: { type: 'object', additionalProperties: true },
                                },
                                required: ['state', 'observedAt', 'description', 'data'],
                                additionalProperties: false,
                            },
                        ],
                    },
                },
                required: ['connection', 'connector', 'provider'],
                additionalProperties: false,
            },
            api: [{ method: 'GET', path: '/api/connections/{connectionId}/description' }],
        },
        {
            name: 'create_organization_connection',
            title: 'Create an organization connection',
            description: 'Creates an organization-scoped connection and asks the client to continue credential setup.',
            inputSchema: {
                type: 'object',
                properties: {
                    connectorId: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,49}$' },
                    label: { type: 'string', minLength: 1, maxLength: 100 },
                },
                required: ['connectorId'],
                additionalProperties: false,
            },
            outputSchema: setupWrapper,
            api: [{ method: 'POST', path: '/api/connections' }],
        },
        {
            name: 'retry_connection_setup',
            title: 'Retry connection setup',
            description: 'Starts a fresh credential setup attempt for an existing manageable connection.',
            inputSchema: connectionIdInput,
            outputSchema: setupWrapper,
            api: [{ method: 'POST', path: '/api/connections/{connectionId}/setup' }],
        },
        {
            name: 'disconnect_connection',
            title: 'Disconnect a connection',
            description: 'Disconnects an existing manageable connection and removes its stored credential.',
            inputSchema: connectionIdInput,
            outputSchema: {
                type: 'object',
                properties: { ok: { const: true }, connectionId: { type: 'string', format: 'uuid' } },
                required: ['ok', 'connectionId'],
                additionalProperties: false,
            },
            api: [
                { method: 'POST', path: '/api/connections/{connectionId}/disconnect' },
                { method: 'GET', path: '/api/connections/{connectionId}/description' },
            ],
        },
        {
            name: 'reconnect_connection',
            title: 'Reconnect a connection',
            description: 'Reactivates a disconnected connection, then starts the required fresh credential setup.',
            inputSchema: connectionIdInput,
            outputSchema: setupWrapper,
            api: [
                { method: 'POST', path: '/api/connections/{connectionId}/reconnect' },
                { method: 'POST', path: '/api/connections/{connectionId}/setup' },
                { method: 'GET', path: '/api/connections/{connectionId}/description' },
            ],
        },
    ],
});
