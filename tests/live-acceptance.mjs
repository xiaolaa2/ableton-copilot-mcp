import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Ableton } from 'ableton-js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

// Opt-in: creates/deletes fixtures and moves the transport in an empty disposable Set.
assert.equal(process.env.ABLETON_EMPTY_SET_TEST, '1', 'Open a disposable empty Set and set ABLETON_EMPTY_SET_TEST=1')
const basePath = await fs.mkdtemp(path.join(os.tmpdir(), 'ableton-live-acceptance-'))
const client = new Client({ name: 'live-acceptance', version: '1.0.0' })
const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/main.js'], env: { ...process.env, BASE_PATH: basePath }, stderr: 'pipe' })
const live = new Ableton({ host: process.env.ABLETON_HOST || '127.0.0.1', port: Number(process.env.ABLETON_PORT || 39031), password: process.env.ABLETON_PASSWORD || undefined, commandTimeoutMs: 5000 })
const ownedTracks = new Set()
const ownedCues = new Set()
const passed = []
let initialTime
async function call(name, args = {}, expectError = false) {
    const structural = new Set(['create_track', 'delete_track', 'duplicate_track', 'load_device', 'delete_device', 'create_midi_clip', 'create_clips_batch', 'create_audio_clip', 'duplicate_clip_to_track'])
    if (structural.has(name) && !args.expected_project_rev) args = { ...args, expected_project_rev: (await call('get_project_state', {})).rev }
    const response = await client.callTool({ name, arguments: args })
    const result = JSON.parse(response.content[0].text)
    if (expectError) { assert.equal(response.isError, true, `${name}: expected error`); return result }
    assert(!response.isError, `${name}: ${JSON.stringify(result)}`)
    return result?.data ?? result
}
function pass(name) { passed.push(name); console.log(`PASS ${name}`) }
try {
    await live.start(15000)
    await client.connect(transport)
    for (let attempt = 0; ; attempt++) {
        try { await call('get_song_properties', { tempo: true }); break } catch (error) {
            if (attempt >= 40) throw error
            await new Promise(resolve => setTimeout(resolve, 250))
        }
    }
    assert.equal(await live.song.get('is_playing'), false, 'Stop playback before acceptance')
    assert.equal(Boolean(await live.song.get('record_mode')), false)
    assert.equal((await live.song.get('cue_points')).length, 0, 'Empty Set must have no cues')
    const originalTracks = await live.song.get('tracks')
    for (const track of originalTracks) {
        assert.equal((await track.get('arrangement_clips')).length, 0, 'Empty Set must have no arrangement clips')
        for (const slot of await track.get('clip_slots')) assert.equal(await slot.get('has_clip'), false, 'Empty Set must have no Session clips')
    }
    initialTime = await live.song.get('current_song_time')
    const major = await live.application.get('major_version')
    const minor = await live.application.get('minor_version')
    const nativeMidiCreation = major > 12 || (major === 12 && minor >= 2)
    console.log(`Live version: ${major}.${minor}; native arrangement creation: ${nativeMidiCreation}`)
    const tracks = await call('get_all_tracks')
    assert.equal(tracks.length, originalTracks.length + (await live.song.get('return_tracks')).length)
    assert(tracks.every(t => t.id && t.name && t.type))
    pass('v5 connection and track enumeration')
    const raw = await call('create_track', { type: 'midi', index: originalTracks.length })
    ownedTracks.add(raw.id)
    const track = (await live.song.get('tracks', false)).find(t => t.raw.id === raw.id)
    await call('set_tracks_property', { tracks: [{ track_id: raw.id, property: { name: 'Codex v5 QA MIDI', mute: true, current_monitoring_state: 'OFF' } }] })
    assert(['OFF', '2'].includes(await track.get('current_monitoring_state')))
    const slots = await track.get('clip_slots', false)
    await slots[0].createClip(4)
    const preserved = await slots[0].get('clip', false)
    await preserved.set('name', 'Preserve this Session clip')
    const batch = await call('create_clips_batch', { clips: [{ track_id: raw.id, length: 4, time: 0 }, { track_id: raw.id, length: 8, time: 8 }] })
    assert(batch.results.every(r => r.status === 'ok'), JSON.stringify(batch))
    const clips = await track.get('arrangement_clips', false)
    assert.deepEqual(clips.map(c => [c.raw.start_time, c.raw.end_time]).sort((a,b) => a[0]-b[0]), [[0,4],[8,16]])
    assert.equal((await slots[0].get('clip', false)).raw.id, preserved.raw.id)
    for (const slot of slots.slice(1)) assert.equal(await slot.get('has_clip', false), false)
    pass('same-track batch creation preserves occupied Session clip and leaves other Session slots empty')
    for (const slot of slots.slice(1)) await slot.createClip(4)
    const slotIds = await Promise.all(slots.map(async slot => (await slot.get('clip', false)).raw.id))
    const fullSlotResult = await call('create_midi_clip', { track_id: raw.id, length: 4, time: 20 }, !nativeMidiCreation)
    if (nativeMidiCreation) {
        const created = (await track.get('arrangement_clips', false)).find(clip => clip.raw.id === fullSlotResult.id)
        assert(created, 'Native creation must return the new arrangement Clip')
        assert.equal(created.raw.start_time, 20)
        assert.equal(created.raw.end_time, 24)
    }
    assert.deepEqual(await Promise.all(slots.map(async slot => (await slot.get('clip', false)).raw.id)), slotIds)
    pass(nativeMidiCreation ? 'native creation succeeds with full Session slots and preserves every Session clip' : 'full Session slots reject legacy creation without deleting clips')
    const clip_id = clips[0].raw.id
    const note = { pitch: 60, time: 0, duration: 1, velocity: 100, muted: false }
    const readNotes = () => call('get_clip_notes', { clip_id })
    let state = await readNotes()
    await call('add_notes_to_clip', { clip_id, expected_rev: state.rev, notes: [note] })
    state = await readNotes()
    assert.equal(state.notes.length, 1)
    await call('modify_clip_notes', { clip_id, expected_rev: state.rev, notes: [{ note_id: state.notes[0].id, velocity: 77 }] })
    state = await readNotes()
    assert.equal(state.notes[0].v, 77)
    const replaced = await call('replace_clip_notes', { clip_id, expected_rev: state.rev, notes: [{ ...note, pitch: 64 }] })
    state = await readNotes()
    assert.equal(state.notes[0].p, 64)
    await call('rollback_by_history_id', { history_id: replaced.history_id, expected_rev: state.rev })
    state = await readNotes()
    assert.equal(state.notes[0].p, 60)
    assert.equal(state.notes[0].v, 77)

    // This second client changes the clip independently, like an edit in Live's UI.
    const stale = state.rev
    await clips[0].applyNoteModifications([{ note_id: state.notes[0].id, pitch: 62 }])
    const conflict = await call('modify_clip_notes', { clip_id, expected_rev: stale, notes: [{ note_id: state.notes[0].id, velocity: 99 }] }, true)
    assert.equal(conflict.code, 'MIDI_STATE_CONFLICT')
    assert.equal(conflict.details.applied, false)
    state = await readNotes()
    assert.equal(state.notes[0].p, 62)
    assert.equal(state.notes[0].v, 77, 'Rejected write must not change velocity')
    const rollbackConflict = await call('rollback_by_history_id', { history_id: replaced.history_id, expected_rev: stale }, true)
    assert(['MIDI_STATE_CONFLICT', 'MIDI_STATE_EXPIRED'].includes(rollbackConflict.code))
    const partial = await call('get_clip_notes', { clip_id, from_pitch: 0, pitch_span: 128, from_time: 0, time_span: 4 })
    const partialReplace = await call('replace_clip_notes', { clip_id, expected_rev: partial.rev, notes: [] }, true)
    assert.equal(partialReplace.code, 'MIDI_FULL_READ_REQUIRED')
    // Separate clips in a batch must have independent success/conflict outcomes.
    const secondId = clips[1].raw.id
    const second = await call('get_clip_notes', { clip_id: secondId })
    state = await readNotes()
    await clips[0].applyNoteModifications([{ note_id: state.notes[0].id, velocity: 75 }])
    const written = await call('write_notes_to_clips', { writes: [
        { clip_id, expected_rev: state.rev, notes: [note] },
        { clip_id: secondId, expected_rev: second.rev, notes: [note] },
    ] })
    assert.equal(written[0].code, 'MIDI_STATE_CONFLICT')
    assert.equal(written[1].status, 'ok')
    assert.equal((await readNotes()).notes.length, 1)
    const preservedState = await call('get_clip_notes', { clip_id: preserved.raw.id })
    const propertyResult = await call('set_clips_property', { clips: [{ clip_id: preserved.raw.id, expected_rev: preservedState.rev, property: { launch_mode: 'trigger' } }] })
    assert.equal(propertyResult[0].status, 'ok')
    assert(['trigger', '0'].includes(await preserved.get('launch_mode')))
    pass('versioned MIDI add/modify/replace/rollback; external edit conflict; partial-read rejection; independent batch outcomes')
    await live.song.set('current_song_time', 2)
    for (const playing of [false, true]) {
        if (playing) await live.song.continuePlaying()
        const before = await live.song.get('current_song_time')
        const cue = await call('create_cue_point', { time: 64, name: 'Codex v5 QA cue' })
        ownedCues.add(cue.id)
        assert.equal(cue.time, 64)
        assert.equal((await live.song.get('cue_points', false))[0].raw.name, 'Codex v5 QA cue')
        assert.equal(await live.song.get('is_playing'), playing)
        const after = await live.song.get('current_song_time')
        assert(Math.abs(after - before) < 4, `Cue transport moved from ${before} to ${after}`)
        await call('create_cue_point', { time: 64, name: 'must not replace' }, true)
        assert.equal((await live.song.get('cue_points', false))[0].raw.id, cue.id)
        await call('delete_cue_point', { id: cue.id })
        ownedCues.delete(cue.id)
        assert.equal((await live.song.get('cue_points', false)).length, 0)
        assert.equal(await live.song.get('is_playing'), playing)
        await live.song.stopPlaying()
    }
    await live.song.set('record_mode', 1)
    await call('create_cue_point', { time: 64 }, true)
    await live.song.set('record_mode', 0)
    await live.song.stopPlaying()
    pass('cue naming, duplicate preservation, deletion, transport restoration and recording guard')
    const drums = await live.application.browser.get('drums')
    const kit = drums.find(item => item.raw.name === '505 Core Kit.adg')
    assert(kit, 'Install the Core Library 505 Core Kit for the rack acceptance fixture')
    await call('load_device', { track_id: raw.id, device_id: kit.raw.id })
    const devices = await call('get_track_properties', { track_id: raw.id, properties: { devices: true } })
    const rack = devices.devices.find(d => d.class_name === 'DrumGroupDevice')
    assert(rack, JSON.stringify(devices))
    const rackProps = await call('get_device_properties', { device_id: rack.id, properties: { chains: true, return_chains: true, drum_pads: true } })
    assert.equal(rackProps.drum_pads.length, 128)
    assert(rackProps.chains.length > 0)
    let populatedPad
    for (const pad of rackProps.drum_pads) {
        const props = await call('get_drum_pad_properties', { drum_pad_id: pad.id, properties: { chains: true, note: true, name: true, mute: true, solo: true } })
        if (props.chains.length) { populatedPad = { ...pad, ...props }; break }
    }
    assert(populatedPad)
    for (const property of [{ mute: true }, { mute: false }, { solo: true }, { solo: false }]) {
        await call('set_drum_pad_property', { drum_pad_id: populatedPad.id, property })
        const props = await call('get_drum_pad_properties', { drum_pad_id: populatedPad.id, properties: Object.fromEntries(Object.keys(property).map(key => [key, true])) })
        assert.deepEqual(props, property)
    }
    const chain_id = populatedPad.chains[0].id
    const chainProps = await call('get_chain_properties', { chain_id, properties: { name: true, devices: true, mixer_device: true } })
    assert(chainProps.devices.length > 0)
    assert.equal(typeof chainProps.mixer_device.volume.value, 'number')
    for (const property of [{ mute: true }, { mute: false }, { solo: true }, { solo: false }]) {
        await call('set_chain_property', { chain_id, property })
        assert.deepEqual(await call('get_chain_properties', { chain_id, properties: Object.fromEntries(Object.keys(property).map(key => [key, true])) }), property)
    }
    pass('populated Drum Rack, 128 pads, chains, nested devices, mixer, mute/solo read/write')
    const audio = await call('create_track', { type: 'audio', index: (await live.song.get('tracks', false)).length })
    ownedTracks.add(audio.id)
    await call('set_tracks_property', { tracks: [{ track_id: audio.id, property: { name: 'Codex v5 QA Audio', mute: true, mixer_device: { panning_mode: 'stereo_split' } } }] })
    const audioTrack = (await live.song.get('tracks', false)).find(t => t.raw.id === audio.id)
    assert(['stereo_split', '1'].includes(await (await audioTrack.get('mixer_device')).get('panning_mode')))
    await call('create_audio_clip', { track_id: audio.id, file_path: path.resolve('node_modules/ableton-js/test-fixtures/silence.wav'), position: 0 })
    const audioClip = (await audioTrack.get('arrangement_clips', false))[0]
    await call('set_clips_property', { clips: [{ clip_id: audioClip.raw.id, property: { warping: true, warp_mode: 'beats' } }] })
    assert(['beats', '0'].includes(await audioClip.get('warp_mode')))
    pass('audio clip creation and panning/warp enum writes')
    const recording = call('record_by_time_range', { start_time: 32, end_time: 36 })
    recording.catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 300))
    const recordingPosition = await live.song.get('current_song_time')
    assert(recordingPosition >= 32 && recordingPosition < 36, 'Recording must start at start_time')
    await recording
    assert.equal(Boolean(await live.song.get('record_mode')), false)
    assert.equal(await live.song.get('is_playing'), false)
    assert(await live.song.get('current_song_time') >= 34)
    pass('timed recording starts and stops at the requested range')
    const interrupted = call('record_by_time_range', { start_time: 40, end_time: 80 }, true)
    interrupted.catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 300))
    await live.song.stopPlaying()
    assert.match((await interrupted).message, /stopped before end_time/)
    assert.equal(Boolean(await live.song.get('record_mode')), false)
    pass('manual recording stop settles the tool request and clears recording mode')

} finally {
    if (initialTime !== undefined && live.isConnected()) {
        await live.song.set('record_mode', 0)
        await live.song.stopPlaying()
        for (const id of ownedCues) await call('delete_cue_point', { id })
        const tracks = await live.song.get('tracks', false)
        for (let i = tracks.length - 1; i >= 0; i--) if (ownedTracks.has(tracks[i].raw.id)) await live.song.deleteTrack(i)
        await live.song.set('current_song_time', initialTime)
    }
    await client.close()
    await transport.close()
    await live.close()
    await fs.rm(basePath, { recursive: true, force: true })
    console.log(`${passed.length} acceptance groups passed; test fixtures cleaned up.`)
}
