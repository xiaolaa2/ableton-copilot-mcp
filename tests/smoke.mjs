import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

// Exercise the built server through MCP, without touching a running Live instance.
const basePath = await fs.mkdtemp(path.join(os.tmpdir(), 'ableton-mcp-smoke-'))
const client = new Client({ name: 'offline-smoke', version: '1.0.0' })
const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/main.js'],
    env: { ...process.env, BASE_PATH: basePath, ABLETON_HOST: '127.0.0.1', ABLETON_PORT: '1', ABLETON_PASSWORD: '' },
    stderr: 'pipe',
})
try {
    await client.connect(transport)
    await client.ping()
    const { tools } = await client.listTools()
    const names = new Set(tools.map(tool => tool.name))
    assert.equal(tools.length, 48)
    assert.equal(names.size, tools.length)
    for (const name of [
        'get_all_tracks',
        'create_cue_point',
        'delete_cue_point',
        'get_chain_properties',
        'set_chain_property',
        'get_drum_pad_properties',
        'set_drum_pad_property',
        'create_clips_batch',
    ]) {
        assert(names.has(name), `Missing tool: ${name}`)
    }
    const response = await client.callTool({ name: 'get_song_properties', arguments: { tempo: true } })
    assert.equal(response.isError, true)
    assert.equal(JSON.parse(response.content[0].text).code, 'ABLETON_ERROR')
    console.log(`MCP smoke passed: ${tools.length} tools registered; offline calls return ABLETON_ERROR.`)
} finally {
    await client.close()
    await transport.close()
    await fs.rm(basePath, { recursive: true, force: true })
}
