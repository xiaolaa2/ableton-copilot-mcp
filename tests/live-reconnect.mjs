import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

// Read-only. Keep this process running while manually restarting Live.
const basePath = await fs.mkdtemp(path.join(os.tmpdir(), 'ableton-reconnect-'))
const client = new Client({ name: 'live-reconnect', version: '1.0.0' })
const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/main.js'], env: { ...process.env, BASE_PATH: basePath }, stderr: 'pipe' })
try {
    await client.connect(transport)
    let connected = false
    let disconnected = false
    const deadline = Date.now() + 180000
    while (Date.now() < deadline) {
        const result = await client.callTool({ name: 'get_song_properties', arguments: { tempo: true } })
        if (!result.isError) {
            if (disconnected) {
                assert.equal(typeof JSON.parse(result.content[0].text).tempo, 'number')
                console.log('PASS same MCP process recovered after Live restart')
                break
            }
            if (!connected) console.log('READY: restart Live now; watching for disconnect and recovery')
            connected = true
        } else if (connected && !disconnected) {
            disconnected = true
            console.log('DISCONNECTED: MCP remains responsive while Live is closed')
        }
        await new Promise(resolve => setTimeout(resolve, 500))
    }
    assert(connected && disconnected && Date.now() < deadline, 'Live restart/recovery was not observed before timeout')
} finally {
    await client.close()
    await transport.close()
    await fs.rm(basePath, { recursive: true, force: true })
}
