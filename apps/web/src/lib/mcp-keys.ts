/* MCP API キーの一覧・発行・削除を行うクライアント */

export type McpApiKeyScope = "draft" | "full"

export interface McpApiKeySummary {
    readonly keyHash: string
    readonly keyPrefix: string
    readonly label: string
    readonly scope: McpApiKeyScope
    readonly createdAt: number
    readonly lastUsedAt: number | null
}

export interface IssuedMcpApiKey extends McpApiKeySummary {
    readonly apiKey: string
}

export async function listMcpApiKeys(pubHex: string): Promise<McpApiKeySummary[]> {
    const res = await fetch(`/v1/mcp-keys/${encodeURIComponent(pubHex)}`, { cache: "no-store" })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = (await res.json()) as { keys?: McpApiKeySummary[] }
    return Array.isArray(body.keys) ? body.keys : []
}

export async function issueMcpApiKey(input: {
    readonly pubHex: string
    readonly label: string
    readonly scope: McpApiKeyScope
    readonly agentWif?: string
}): Promise<IssuedMcpApiKey> {
    const res = await fetch("/v1/mcp-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as IssuedMcpApiKey
}

export async function revokeMcpApiKey(keyHash: string, pubHex: string): Promise<void> {
    const res = await fetch("/v1/mcp-keys/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyHash, pubHex }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
}

export function buildMcpClientConfigJson(origin: string, apiKey: string): string {
    return JSON.stringify(
        {
            mcpServers: {
                printhash: {
                    url: `${origin}/mcp`,
                    headers: {
                        Authorization: `Bearer ${apiKey}`,
                    },
                },
            },
        },
        null,
        2,
    )
}
