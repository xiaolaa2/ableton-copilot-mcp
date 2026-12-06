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
const client = new Client({ name: 'project-native-undo', version: '1.0.0' })
const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/main.js'], env: { ...process.env, BASE_PATH: basePath }, stderr: 'pipe' })
const live = new Ableton({ host: process.env.ABLETON_HOST || '127.0.0.1', port: Number(process.env.ABLETON_PORT || 39031), password: process.env.ABLETON_PASSWORD || undefined })
let ownedTrack
const originals = []
async function call(name, args, code) {
    const structural = new Set(['create_track', 'delete_track', 'duplicate_track', 'load_device', 'delete_device', 'create_midi_clip', 'create_clips_batch', 'create_audio_clip', 'duplicate_clip_to_track'])
    if (structural.has(name) && !args.expected_project_rev) args = { ...args, expected_project_rev: (await call('get_project_state', {})).rev }
    const response = await client.callTool({ name, arguments: args })
    const body = JSON.parse(response.content[0].text)
    if (code) { assert.equal(response.isError, true, JSON.stringify(body)); assert.equal(body.code, code); return body }
    assert(!response.isError, `${name}: ${JSON.stringify(body)}`)
    return structural.has(name) ? body.data : body
}
try {
    await live.start(15000)
    assert.equal((await live.internal.sendCommand('copilot_midi_protocol')).capabilities.includes('project_undo_group'), true)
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
    const track = await live.song.createMidiTrack(tracks.length)
    ownedTrack = track.raw.id
    await track.set('name', 'Copilot reliability fixture')
    const mixer = await track.get('mixer_device', false)
    const volume = await mixer.get('volume', false)
    const pan = await mixer.get('panning', false)
    const state = async () => ({ name: await track.get('name', false),
mute: await track.get('mute', false),
        solo: await track.get('solo', false),
volume: await volume.get('value', false),
pan: await pan.get('value', false) })
    const before = await state()
    const groupedResult = await call('set_tracks_property', { tracks: [{ track_id: ownedTrack,
property: {
        name: 'Grouped parameters', mute: true, solo: true, mixer_device: { volume: .35, panning: -.4 },
    } }] })
    assert.deepEqual(groupedResult.undo_excluded, [`${ownedTrack}.name`, `${ownedTrack}.solo`])
    const after = await state()
    assert.equal(after.name, 'Grouped parameters')
    assert.equal(after.mute, true)
    assert.equal(after.solo, true)
    await live.song.undo()
    assert.deepEqual(await state(), { ...before, name: after.name, solo: after.solo }, 'Live preserves API track name and solo; mixer and mute must revert')
    await live.song.redo()
    assert.deepEqual(await state(), after)
    await live.song.undo()
    await track.set('solo', false)
    console.log('PASS grouped track volume/pan/mute Undo/Redo; API name/solo explicitly confirmed non-undoable')

    const sends = await mixer.get('sends', false)
    assert(sends.length, 'A return track is needed for the Send fixture')
    const sendBefore = await sends[0].get('value', false)
    await call('set_track_send', { track_id: ownedTrack, send_index: 0, value: .4 })
    const sendAfter = await sends[0].get('value', false)
    await live.song.undo()
    assert.equal(await sends[0].get('value', false), sendBefore)
    await live.song.redo()
    assert.equal(await sends[0].get('value', false), sendAfter)
    await live.song.undo()
    console.log('PASS Send Undo/Redo')

    const tempo = await live.song.get('tempo', false)
    const groove = await live.song.get('groove_amount', false)
    try {
        await call('set_song_property', { tempo: tempo + 7, groove_amount: groove === .5 ? .4 : .5 })
        await live.song.undo()
        assert.equal(await live.song.get('tempo', false), tempo)
        assert.equal(await live.song.get('groove_amount', false), groove)
        await live.song.redo()
        assert.equal(await live.song.get('tempo', false), tempo + 7)
        await live.song.undo()
    } finally {
        if (await live.song.get('tempo', false) !== tempo) await live.song.set('tempo', tempo)
        if (await live.song.get('groove_amount', false) !== groove) await live.song.set('groove_amount', groove)
    }
    console.log('PASS grouped song tempo/groove Undo/Redo')

    await call('create_midi_clip', { track_id: ownedTrack, time: 0, length: 4 })
    assert.equal((await track.get('arrangement_clips', false)).length, 1)
    await live.song.undo()
    assert.equal((await track.get('arrangement_clips', false)).length, 0)
    await live.song.redo()
    assert.equal((await track.get('arrangement_clips', false)).length, 1)
    // Exercise old-Live fallback on this Live too: all staging steps must disappear together.
    await track.sendCommand('copilot_create_arrangement_midi_clip', { start_time: 8, length: 4 })
    const slots = await track.get('clip_slots', false)
    assert.equal(await slots[0].get('has_clip', false), false)
    await live.song.undo()
    assert.equal((await track.get('arrangement_clips', false)).length, 1)
    assert.equal(await slots[0].get('has_clip', false), false)
    await live.song.redo()
    assert.equal((await track.get('arrangement_clips', false)).length, 2)
    assert.equal(await slots[0].get('has_clip', false), false)
    console.log('PASS native and staged arrangement creation Undo/Redo')

    const kit = (await live.application.browser.get('drums')).find(item => item.raw.name === '505 Core Kit.adg')
    assert(kit, 'Core Library 505 Core Kit required')
    await call('load_device', { track_id: ownedTrack, device_id: kit.raw.id })
    assert.equal((await track.get('devices', false)).length, 1)
    await live.song.undo()
    assert.equal((await track.get('devices', false)).length, 0)
    await live.song.redo()
    const rack = (await track.get('devices', false))[0]
    const props = await call('get_device_properties', { device_id: rack.raw.id, properties: { chains: true, drum_pads: true, parameters: true } })
    const parameter = props.parameters.find(p => p.is_enabled && p.max > p.min && p.name !== 'Device On')
    assert(parameter)
    const value = parameter.value === parameter.min ? parameter.max : parameter.min
    await call('modify_device_parameter_value', { parameter_id: parameter.id, value })
    const getParameter = async () => (await call('get_device_properties', { device_id: rack.raw.id, properties: { parameters: true } })).parameters.find(p => p.id === parameter.id).value
    // Rack macro propagation completes on Live's following update; confirm the write
    // before immediately undoing it from a second client connection.
    assert.equal(await getParameter(), value)
    await live.song.undo()
    assert.equal(await getParameter(), parameter.value)
    await live.song.redo()
    assert.equal(await getParameter(), value)
    await live.song.undo()
    console.log('PASS device load and parameter Undo/Redo')

    let populatedPad
    for (const pad of props.drum_pads) {
        const state = await call('get_drum_pad_properties', { drum_pad_id: pad.id, properties: { chains: true } })
        if (state.chains.length) { populatedPad = pad; break }
    }
    assert(populatedPad)
    for (const [setTool, getTool, key, id] of [
        ['set_chain_property', 'get_chain_properties', 'chain_id', props.chains[0].id],
        ['set_drum_pad_property', 'get_drum_pad_properties', 'drum_pad_id', populatedPad.id],
    ]) {
        const read = () => call(getTool, { [key]: id, properties: { mute: true, solo: true } })
        const baseline = await read()
        await call(setTool, { [key]: id, property: { mute: !baseline.mute, solo: !baseline.solo } })
        const changed = await read()
        assert.deepEqual(changed, { mute: !baseline.mute, solo: !baseline.solo }, setTool + ' must write real values')
        await live.song.undo()
        assert.deepEqual(await read(), { ...baseline, solo: changed.solo }, setTool)
        await live.song.redo()
        assert.deepEqual(await read(), changed, setTool)
        await live.song.undo()
        await call(setTool, { [key]: id, property: { solo: baseline.solo } })
    }
    console.log('PASS Rack Chain/Drum Pad mute Undo/Redo; solo confirmed non-undoable')
    await call('delete_device', { track_id: ownedTrack, device_id: (await track.get('devices', false))[0].raw.id })
    assert.equal((await track.get('devices', false)).length, 0)
    await live.song.undo()
    assert.equal((await track.get('devices', false)).length, 1)
    await live.song.redo()
    assert.equal((await track.get('devices', false)).length, 0)
    console.log('PASS device deletion Undo/Redo')

    let audioTrackId
    try {
        const audioIndex = (await live.song.get('tracks', false)).length
        const audio = await call('create_track', { type: 'audio', index: audioIndex })
        audioTrackId = audio.id
        const findAudio = async () => (await live.song.get('tracks', false)).find(t => t.raw.id === audioTrackId)
        await live.song.undo()
        assert.equal(await findAudio(), undefined)
        await live.song.redo()
        const audioTrack = (await live.song.get('tracks', false))[audioIndex]
        assert(audioTrack)
        audioTrackId = audioTrack.raw.id
        await call('create_audio_clip', { track_id: audioTrackId, file_path: path.resolve('node_modules/ableton-js/test-fixtures/silence.wav'), position: 0 })
        let audioClip = (await audioTrack.get('arrangement_clips', false))[0]
        assert(audioClip)
        await live.song.undo()
        assert.equal((await audioTrack.get('arrangement_clips', false)).length, 0)
        await live.song.redo()
        audioClip = (await audioTrack.get('arrangement_clips', false))[0]
        const baseline = { name: await audioClip.get('name', false), muted: await audioClip.get('muted', false) }
        const response = await call('set_clips_property', { clips: [{ clip_id: audioClip.raw.id, property: { name: 'Grouped audio', muted: !baseline.muted } }] })
        assert(!JSON.stringify(response).includes('"status":"error"'), JSON.stringify(response))
        await live.song.undo()
        assert.equal(await audioClip.get('name', false), baseline.name)
        assert.equal(await audioClip.get('muted', false), baseline.muted)
        await live.song.redo()
        assert.equal(await audioClip.get('name', false), 'Grouped audio')
        const index = (await live.song.get('tracks', false)).findIndex(t => t.raw.id === audioTrackId)
        await call('delete_track', { track_id: audioTrackId })
        assert.equal(await findAudio(), undefined)
        await live.song.undo()
        const restored = (await live.song.get('tracks', false))[index]
        assert(restored)
        audioTrackId = restored.raw.id
        await live.song.redo()
        assert.equal(await findAudio(), undefined)
        console.log('PASS track create/delete, audio clip creation/properties Undo/Redo')
    } finally {
        const tracks = await live.song.get('tracks', false)
        const index = tracks.findIndex(t => t.raw.id === audioTrackId)
        if (index >= 0) await live.song.deleteTrack(index)
    }

} finally {
    if (ownedTrack && live.isConnected()) {
        const tracks = await live.song.get('tracks', false)
        const index = tracks.findIndex(track => track.raw.id === ownedTrack)
        if (index >= 0) await live.song.deleteTrack(index)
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
