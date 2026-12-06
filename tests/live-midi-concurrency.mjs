import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Ableton } from 'ableton-js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

assert.equal(process.env.ABLETON_EMPTY_SET_TEST, '1', 'Use a disposable empty Set and set ABLETON_EMPTY_SET_TEST=1')
const basePath = await fs.mkdtemp(path.join(os.tmpdir(), 'ableton-midi-concurrency-'))
const client = new Client({ name: 'midi-concurrency', version: '1.0.0' })
const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/main.js'], env: { ...process.env, BASE_PATH: basePath }, stderr: 'pipe' })
const live = new Ableton({ host: process.env.ABLETON_HOST || '127.0.0.1', port: Number(process.env.ABLETON_PORT || 39031), password: process.env.ABLETON_PASSWORD || undefined })
let ownedTrack
async function call(name, args, expectedCode) {
    const response = await client.callTool({ name, arguments: args })
    const body = JSON.parse(response.content[0].text)
    if (expectedCode) { assert.equal(response.isError, true); assert.equal(body.code, expectedCode); return body }
    assert(!response.isError, `${name}: ${JSON.stringify(body)}`)
    return body.result ?? body.data ?? body
}
try {
    await live.start(15000)
    await client.connect(transport)
    for (let i = 0; ; i++) {
        try { await call('get_song_properties', { tempo: true }); break } catch (error) {
            if (i >= 40) throw error
            await new Promise(resolve => setTimeout(resolve, 250))
        }
    }
    assert.equal(await live.song.get('is_playing'), false)
    assert.equal(Boolean(await live.song.get('record_mode')), false)
    const tracks = await live.song.get('tracks')
    for (const track of tracks) {
        assert.equal((await track.get('arrangement_clips')).length, 0)
        for (const slot of await track.get('clip_slots')) assert.equal(await slot.get('has_clip'), false)
    }
    const track = await live.song.createMidiTrack(tracks.length)
    ownedTrack = track.raw.id
    const slot = (await track.get('clip_slots'))[0]
    await slot.createClip(4)
    const clip = await slot.get('clip', false)
    const clip_id = clip.raw.id
    const read = () => call('get_clip_notes', { clip_id })
    const edit = async (name, payload = {}) => call(name, { clip_id, expected_rev: (await read()).rev, ...payload })
    await edit('replace_clip_notes', { notes_extended: [
        { pitch: 60, start_time: 0, duration: 0.333333333, velocity: 91, probability: 0.4, release_velocity: 55, velocity_deviation: 12 },
        { pitch: 127, start_time: -1, duration: 1, velocity: 100 },
        { pitch: 0, start_time: 10000, duration: 1, velocity: 80 },
    ] })
    let state = await read()
    assert.equal(state.notes.length, 3)
    assert(state.notes.some(n => n.p === 127 && n.t === -1))
    assert(state.notes.some(n => n.t === 10000))
    const before = state.notes.find(n => n.p === 60)
    await call('modify_clip_notes', { clip_id, expected_rev: state.rev, notes: [{ note_id: before.id, velocity: 73 }] })
    const after = (await read()).notes.find(n => n.id === before.id)
    assert.deepEqual(after, { ...before, v: 73 })
    console.log('PASS full read includes negative times, pitch 127 and notes beyond beat 9999; sparse patches preserve extended fields')
    await edit('remove_clip_notes', { from_pitch: 0, pitch_span: 1, from_time: 10000, time_span: 1 })
    state = await read()
    assert.equal(state.notes.length, 2)
    await call('remove_notes_by_ids', { clip_id, expected_rev: state.rev, note_ids: [state.notes.find(n => n.p === 127).id] })
    assert.equal((await read()).notes.length, 1)
    console.log('PASS delete by range and ID')
    const duplicate = await edit('duplicate_clip_region', { region_start: 0, region_end: 1, destination_time: 2, pitch: -1, transposition_amount: 0 })
    assert.equal(duplicate.action, 'read_notes_again')
    assert.equal(duplicate.rev, undefined)
    assert.equal((await read()).notes.length, 2)
    await edit('duplicate_clip_loop')
    state = await read()
    assert.equal(state.notes.length, 4)
    assert.equal(state.context.loop_end, 8)
    await edit('crop_clip')
    assert.equal((await read()).notes.length, 4)
    console.log('PASS duplicate region, loop and crop require reread and produce expected notes')
    state = await read()
    await clip.set('loop_end', 6)
    const conflict = await call('replace_clip_notes', { clip_id, expected_rev: state.rev, notes: [] }, 'MIDI_STATE_CONFLICT')
    assert.equal(conflict.details.applied, false)
    assert.equal((await read()).notes.length, 4)
    console.log('PASS changed clip boundary invalidates revision without deleting notes')
    state = await read()
    const concurrent = await Promise.all([1, 2].map(index => client.callTool({ name: 'modify_clip_notes', arguments: { clip_id, expected_rev: state.rev, notes: [{ note_id: state.notes[0].id, velocity: 70 + index }] } })))
    assert.equal(concurrent.filter(result => !result.isError).length, 1)
    assert.equal(concurrent.filter(result => result.isError).length, 1)
    console.log('PASS two concurrent writes using one revision: exactly one succeeds')
    state = await read()
    await live.song.set('record_mode', 1)
    try {
        await call('remove_notes_by_ids', { clip_id, expected_rev: state.rev, note_ids: [state.notes[0].id] }, 'MIDI_RECORDING_ACTIVE')
    } finally { await live.song.set('record_mode', 0) }
    assert.equal((await read()).notes.length, 4)
    console.log('PASS recording rejects MIDI edits without modifying notes')
} finally {
    if (ownedTrack && live.isConnected()) {
        const tracks = await live.song.get('tracks', false)
        const index = tracks.findIndex(track => track.raw.id === ownedTrack)
        if (index >= 0) await live.song.deleteTrack(index)
    }
    await client.close()
    await transport.close()
    await live.close()
    await fs.rm(basePath, { recursive: true, force: true })
    console.log('MIDI concurrency fixtures cleaned up.')
}
