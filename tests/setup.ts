import { beforeAll, afterAll } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { parseMcpResult } from './utils'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

class McpClient {
    client: Client
    transport: StdioClientTransport
    constructor(basePath: string) {
        this.client = new Client({ name: 'ableton-copilot-mcp', version: '0.0.1' })
        this.transport = new StdioClientTransport({
            command: process.execPath,
            args: ['dist/main.js'],
            env: { ...process.env, BASE_PATH: basePath },
        })
    }

    public async ping() {
        await this.client.ping()
    }

    public async connect() {
        await this.client.connect(this.transport)
    }

    public async close() {
        await this.client.close()
    }

    public async callTool(name: string, params: Record<string, any>) {
        const response = await this.client.callTool({ name, arguments: params })
        const result = parseMcpResult(response)
        if (response.isError) {
            throw new Error(JSON.stringify(result))
        }
        return result
    }

    public getClient() {
        return this.client
    }
}

let mcpClient: McpClient | null = null
let basePath: string | undefined

// Global test setup
beforeAll(async () => {
    try {
        console.info('Setting up test environment...')

        basePath = await mkdtemp(path.join(os.tmpdir(), 'ableton-integration-'))
        mcpClient = new McpClient(basePath)
        await mcpClient.connect()

        const deadline = Date.now() + 15000
        let lastError: unknown
        while (Date.now() < deadline) {
            try {
                await mcpClient.callTool('get_song_properties', { tempo: true })
                return
            } catch (error) {
                lastError = error
                await new Promise(resolve => setTimeout(resolve, 250))
            }
        }
        throw new Error(`Live did not connect. Check the matching v5 Remote Script and connection settings: ${String(lastError)}`)

    } catch (error) {
        console.error('Failed to setup test environment:', error)
        throw error
    }
})

afterAll(async () => {
    await mcpClient?.close()
    if (basePath) await rm(basePath, { recursive: true, force: true })
})

export { mcpClient }
