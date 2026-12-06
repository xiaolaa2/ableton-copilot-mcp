// Creates and removes only its own test track. Existing MIDI clips are compared before/after.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Ableton } from 'ableton-js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

assert.equal(process.env.ABLETON_MIDI_RELIABILITY_TEST, '1', 'Save your Set; set ABLETON_MIDI_RELIABILITY_TEST=1 to allow an isolated test track')
const basePath = await fs.mkdtemp(path.join(os.tmpdir(), 'ableton-midi-reliability-'))
const runId = path.basename(basePath)
const client = new Client({ name: 'project-reliability', version: '1.0.0' })
const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/main.js'], env: { ...process.env, BASE_PATH: basePath }, stderr: 'pipe' })
const live = new Ableton({ host: process.env.ABLETON_HOST || '127.0.0.1', port: Number(process.env.ABLETON_PORT || 39031), password: process.env.ABLETON_PASSWORD || undefined })
const ownedTracks = new Set()
const originals = []
async function call(name, args, code) {
    const response = await client.callTool({ name, arguments: args })
    const body = JSON.parse(response.content[0].text)
    if (code) { assert.equal(response.isError, true, JSON.stringify(body)); assert.equal(body.code, code); return body }
    assert(!response.isError, `${name}: ${JSON.stringify(body)}`)
    return body
}
try {
    await live.start(15000)
    assert.equal((await live.internal.sendCommand('copilot_midi_protocol')).capabilities.includes('project_guard_v1'), true)
    await client.connect(transport)
    for (let i = 0; ; i++) {
        try { await call('get_song_properties', { tempo: true }); break } catch (error) {
            if (i >= 40) throw error
            await new Promise(resolve => setTimeout(resolve, 250))
        }
    }
    assert.equal(await live.song.get('is_playing'), false)
    assert.equal(Boolean(await live.song.get('record_mode')), false)
    assert.equal(Boolean(await live.song.get('session_record')), false)
    const tracks = await live.song.get('tracks', false)
    for (const track of tracks) {
        const clips = [...await track.get('arrangement_clips', false)]
        for (const slot of await track.get('clip_slots', false)) if (await slot.get('has_clip', false)) clips.push(await slot.get('clip', false))
        for (const clip of clips) if (await clip.get('is_midi_clip', false)) originals.push({ clip, state: await clip.sendCommand('copilot_all_notes') })
    }
    const rev = async () => (await call('get_project_state', {})).rev
    const write = async (name, args) => call(name, { ...args, expected_project_rev: await rev() })
    const createdArgs = { type: 'midi', index: tracks.length, expected_project_rev: await rev(), operation_id: `${runId}-create-track` }
    const created = await call('create_track', createdArgs)
    ownedTracks.add(created.data.id)
    const again = await call('create_track', createdArgs)
    assert.equal(again.replayed, true)
    assert.equal(again.data.id, created.data.id)
    assert.equal(again.rev, undefined)
    assert.equal((await live.song.get('tracks', false)).length, tracks.length + 1)
    const track = (await live.song.get('tracks', false)).find(t => t.raw.id === created.data.id)
    const track_id = track.raw.id
    await track.set('name', 'Copilot project reliability fixture')
    console.log('PASS repeated track creation returns receipt without creating another track')

    const stale = await rev()
    const shifted = await live.song.createMidiTrack(0)
    ownedTracks.add(shifted.raw.id)
    const rejected = await call('delete_track', { track_id, expected_project_rev: stale }, 'PROJECT_STATE_CONFLICT')
    assert.equal(rejected.details.applied, false)
    assert((await live.song.get('tracks', false)).some(t => t.raw.id === track_id))
    await write('delete_track', { track_id: shifted.raw.id })
    ownedTracks.delete(shifted.raw.id)
    console.log('PASS external structure changes reject stale edits without deleting the wrong track')

    const clipArgs = { track_id, time: 0, length: 4, expected_project_rev: await rev() }
    const clipResult = await call('create_midi_clip', clipArgs)
    assert(clipResult.data.id)
    assert.equal((await call('create_midi_clip', clipArgs)).replayed, true)
    assert.equal((await track.get('arrangement_clips', false)).length, 1)
    await live.song.undo()
    assert.equal((await track.get('arrangement_clips', false)).length, 0)
    assert.equal((await call('create_midi_clip', clipArgs)).replayed, true)
    assert.equal((await track.get('arrangement_clips', false)).length, 0, 'Receipt replay must never undo the user\'s Undo')
    const batchArgs = { expected_project_rev: await rev(),
clips: [
        { track_id, time: 8, length: 4 }, { track_id: 'missing', time: 0, length: 4 },
    ] }
    const batch = await call('create_clips_batch', batchArgs)
    assert.equal(batch.data.status, 'partial')
    assert.equal(batch.data.results[1].applied, false)
    assert.equal((await call('create_clips_batch', batchArgs)).replayed, true)
    assert.equal((await track.get('arrangement_clips', false)).length, 1)
    console.log('PASS clip retry/Undo safety and per-entry batch partial outcomes')

    const propertyBatch = await call('set_tracks_property', { tracks: [
        { track_id, property: { mute: true } }, { track_id: 'missing', property: { mute: false } },
    ] })
    assert.equal(propertyBatch.status, 'partial')
    assert.equal(propertyBatch.results[0].status, 'ok')
    assert.equal(propertyBatch.results[1].status, 'error')
    await call('get_track_properties', { track_id: 'missing', properties: { name: true, mute: true } }, 'PROPERTY_READ_FAILED')
    console.log('PASS property batch completion and explicit failed reads')

    const roots = await call('list_resources', { type: 'plugins', limit: 2 })
    assert.equal(roots.items.length, 2)
    assert(roots.next_cursor)
    const second = await call('list_resources', { type: 'plugins', limit: 2, cursor: roots.next_cursor })
    assert(second.items.length > 0)
    const all = [...roots.items, ...second.items]
    const vst = all.find(i => i.name === 'VST3')
    assert(vst)
    const vendor = (await call('list_resources', { type: 'plugins', folder_id: vst.id, query: 'Kilohearts' })).items[0]
    assert(vendor?.is_folder)
    const plugin = (await call('list_resources', { type: 'plugins', folder_id: vendor.id, query: 'kHs Gain' })).items.find(i => i.name === 'kHs Gain')
    assert(plugin?.is_loadable, 'Install kHs Gain VST3 for this acceptance fixture')
    console.log('PASS bounded browser pages, folder navigation and name search')

    const audio = await write('create_track', { type: 'audio', index: (await live.song.get('tracks', false)).length })
    ownedTracks.add(audio.data.id)
    const audioTrack = (await live.song.get('tracks', false)).find(t => t.raw.id === audio.data.id)
    await live.song.view.set('selected_track', track_id)
    const loadArgs = { device_id: plugin.id, track_id: audio.data.id, expected_project_rev: await rev(), operation_id: `${runId}-load-third-party` }
    const loaded = await call('load_device', loadArgs)
    assert.equal(loaded.data.track_id, audio.data.id)
    assert.equal(loaded.data.devices.length, 1)
    assert.equal((await track.get('devices', false)).length, 0)
    assert.equal((await call('load_device', loadArgs)).replayed, true)
    assert.equal((await audioTrack.get('devices', false)).length, 1)
    const pluginDevice = (await audioTrack.get('devices', false))[0]
    assert.equal(pluginDevice.raw.class_name, 'PluginDevice')
    const props = await call('get_device_properties', { device_id: pluginDevice.raw.id, properties: { parameters: true } })
    const param = props.parameters.find(p => p.is_enabled && p.max > p.min && p.name !== 'Device On')
    assert(param, 'Third-party fixture must expose at least one enabled parameter')
    await call('modify_device_parameter_value', { parameter_id: param.id, value: param.value === param.min ? param.max : param.min })
    const readParam = async () => (await call('get_device_properties', { device_id: pluginDevice.raw.id, properties: { parameters: true } })).parameters.find(p => p.id === param.id).value
    const changed = await readParam()
    assert.notEqual(changed, param.value)
    await live.song.undo()
    assert.equal(await readParam(), param.value)
    await live.song.redo()
    assert.equal(await readParam(), changed)
    await live.song.undo()
    console.log(`PASS third-party kHs Gain VST3 loads only on target; retry deduplicates; ${param.name} supports Undo/Redo`)

    await call('delete_device', { track_id, device_id: pluginDevice.raw.id, expected_project_rev: await rev() }, 'PROJECT_TARGET_MISSING')
    assert.equal((await audioTrack.get('devices', false)).length, 1)
    const deleteArgs = { track_id: audio.data.id, device_id: pluginDevice.raw.id, expected_project_rev: await rev() }
    await call('delete_device', deleteArgs)
    assert.equal((await call('delete_device', deleteArgs)).replayed, true)
    assert.equal((await audioTrack.get('devices', false)).length, 0)
    await live.song.undo()
    assert.equal((await audioTrack.get('devices', false)).length, 1)
    assert.equal((await call('delete_device', deleteArgs)).replayed, true)
    assert.equal((await audioTrack.get('devices', false)).length, 1)
    console.log('PASS device owner validation and delete receipt do not repeat deletion after Undo')

    const deletion = { track_id, expected_project_rev: await rev() }
    await call('delete_track', deletion)
    ownedTracks.delete(track_id)
    assert.equal((await call('delete_track', deletion)).replayed, true)
    assert((await live.song.get('tracks', false)).some(t => t.raw.id === audio.data.id))
    console.log('PASS track deletion by ID and repeated delete preserve neighbors')

} finally {
    if (live.isConnected()) {
        const tracks = await live.song.get('tracks', false)
        for (let i = tracks.length - 1; i >= 0; i--) if (ownedTracks.has(tracks[i].raw.id)) await live.song.deleteTrack(i)
    }
    try {
        for (const { clip, state } of originals) assert.deepEqual(await clip.sendCommand('copilot_all_notes'), state)
        console.log(`Preserved ${originals.length} existing MIDI clips; test track removed.`)
    } finally {
        await client.close()
        await transport.close()
        await live.close()
        await fs.rm(basePath, { recursive: true, force: true })
    }
}
