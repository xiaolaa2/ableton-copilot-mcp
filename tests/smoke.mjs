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
    assert.equal(tools.length, 49)
    assert.equal(names.size, tools.length)
    for (const name of [
        'get_all_tracks',
        'get_project_state',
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
    for (const name of ['add_notes_to_clip', 'modify_clip_notes', 'remove_clip_notes', 'remove_notes_by_ids', 'replace_clip_notes', 'duplicate_clip_region', 'rollback_by_history_id']) {
        assert(tools.find(tool => tool.name === name).inputSchema.required.includes('expected_rev'), `${name} must require expected_rev`)
    }
    for (const name of ['add_notes_to_clip', 'modify_clip_notes', 'delete_clip', 'rollback_by_history_id', 'write_notes_to_clips']) {
        assert(tools.find(tool => tool.name === name).inputSchema.properties.operation_id, `${name} must expose operation_id`)
    }
    assert(tools.find(tool => tool.name === 'get_clip_notes').inputSchema.properties.since_rev)
    assert(tools.find(tool => tool.name === 'delete_clip').inputSchema.properties.expected_rev)
    for (const name of ['create_track', 'load_device', 'delete_device', 'delete_track', 'create_clips_batch']) {
        assert(tools.find(tool => tool.name === name).inputSchema.required.includes('expected_project_rev'))
    }
    assert(tools.find(tool => tool.name === 'delete_track').inputSchema.required.includes('track_id'))
    assert(tools.find(tool => tool.name === 'delete_device').inputSchema.required.includes('device_id'))
    assert(!tools.find(tool => tool.name === 'get_operation_histories').inputSchema.required?.length)
    assert(!tools.find(tool => tool.name === 'get_track_properties').inputSchema.required?.includes('properties'))
    const response = await client.callTool({ name: 'get_song_properties', arguments: { tempo: true } })
    assert.equal(response.isError, true)
    assert.equal(JSON.parse(response.content[0].text).code, 'ABLETON_ERROR')
    console.log(`MCP smoke passed: ${tools.length} tools registered; offline calls return ABLETON_ERROR.`)
} finally {
    await client.close()
    await transport.close()
    await fs.rm(basePath, { recursive: true, force: true })
}
