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
const client = new Client({ name: 'midi-reliability', version: '1.0.0' })
const transport = new StdioClientTransport({ command: process.execPath, args: ['dist/main.js'], env: { ...process.env, BASE_PATH: basePath }, stderr: 'pipe' })
const live = new Ableton({ host: process.env.ABLETON_HOST || '127.0.0.1', port: Number(process.env.ABLETON_PORT || 39031), password: process.env.ABLETON_PASSWORD || undefined })
let ownedTrack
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
    assert.equal((await live.internal.sendCommand('copilot_midi_protocol')).protocol, 2)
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
    const slot = (await track.get('clip_slots', false))[0]
    await slot.createClip(4)
    const clip = await slot.get('clip', false)
    const clip_id = clip.raw.id
    const read = extra => call('get_clip_notes', { clip_id, ...extra })
    let state = await read()
    const addArgs = { clip_id, expected_rev: state.rev, operation_id: 'add-once', notes: [{ pitch: 60, time: 0, duration: 1, velocity: 90 }] }
    const added = await call('add_notes_to_clip', addArgs)
    const retry = await call('add_notes_to_clip', addArgs)
    assert.equal(retry.result.replayed, true)
    assert.equal(retry.result.rev, undefined)
    assert.equal((await read()).notes.length, 1)
    console.log('PASS protocol v2 handshake and add retry writes only once')
    const noteId = added.result.note_ids[0]
    state = await read()
    const changed = await call('modify_clip_notes', { clip_id, expected_rev: state.rev, notes: [{ note_id: noteId, velocity: 70 }] })
    const vector = (await clip.sendCommand('copilot_all_notes')).notes
    vector[0].pitch = 65
    await clip.applyNoteModifications(vector)
    await clip.setNotes([{ pitch: 75, time: 2, duration: 1, velocity: 100, muted: false }])
    let delta = await read({ since_rev: state.rev })
    assert.equal(delta.mode, 'delta')
    assert.equal(delta.added.length, 1)
    assert.deepEqual(delta.modified, [{ id: noteId, p: 65, v: 70 }])
    assert.equal(delta.notes, undefined)
    const stale = await call('modify_clip_notes', { clip_id, expected_rev: changed.result.rev, notes: [{ note_id: noteId, velocity: 50 }] }, 'MIDI_STATE_CONFLICT')
    assert.equal(stale.details.recovery, 'reread_replan')
    assert(stale.details.action.includes('user or another client'))
    delta = await read({ since_rev: changed.result.rev })
    assert.equal(delta.mode, 'delta')
    assert.deepEqual(delta.modified, [{ id: noteId, p: 65 }])
    await call('rollback_by_history_id', { history_id: changed.history_id, expected_rev: (await read()).rev })
    state = await read()
    assert.equal(state.notes.find(n => n.id === noteId).v, 90)
    assert.equal(state.notes.find(n => n.id === noteId).p, 65)
    assert(state.notes.some(n => n.p === 75))
    console.log('PASS sparse delta after conflict; selective undo preserves user note and unrelated pitch edit')
    const modified = await call('modify_clip_notes', { clip_id, expected_rev: state.rev, notes: [{ note_id: noteId, velocity: 80 }] })
    const userVector = (await clip.sendCommand('copilot_all_notes')).notes
    userVector.find(n => n.note_id === noteId).velocity = 60
    await clip.applyNoteModifications(userVector)
    const beforeUndo = await read()
    const conflict = await call('rollback_by_history_id', { history_id: modified.history_id, expected_rev: beforeUndo.rev }, 'MIDI_UNDO_CONFLICT')
    assert.equal(conflict.details.applied, false)
    assert.equal(conflict.details.recovery, 'manual_review')
    assert.deepEqual((await read()).notes, beforeUndo.notes)
    console.log('PASS selective undo refuses later edits to affected fields without changing notes')
    state = await read()
    await clip.set('muted', true)
    const props = await call('set_clips_property', { clips: [{ clip_id, expected_rev: state.rev, property: { muted: false } }] })
    assert.equal(props.data[0].code, 'MIDI_STATE_CONFLICT')
    const success = await call('set_clips_property', { clips: [{ clip_id, expected_rev: (await read()).rev, property: { muted: false, launch_mode: 'trigger' } }] })
    assert.equal(success.data[0].status, 'ok', JSON.stringify(success))
    assert.equal(await clip.get('muted', false), false)
    assert.equal((await read({ since_rev: 'expired-revision' })).mode, 'full')
    console.log('PASS property conflict, enum property write, and expired delta fallback')
    state = await read()
    await clip.set('name', 'User renamed this clip')
    await call('delete_clip', { clip_id, track_id: track.raw.id, expected_rev: state.rev }, 'MIDI_STATE_CONFLICT')
    const deleteArgs = { clip_id, track_id: track.raw.id, expected_rev: (await read()).rev, operation_id: 'delete-once' }
    assert.equal((await call('delete_clip', deleteArgs)).deleted, true)
    assert.equal(await slot.get('has_clip', false), false)
    assert.equal((await call('delete_clip', deleteArgs)).replayed, true)
    const arrangement = await track.createMidiClip(0, 4)
    const arrangementState = await call('get_clip_notes', { clip_id: arrangement.raw.id })
    await call('delete_clip', { clip_id: arrangement.raw.id, track_id: track.raw.id, expected_rev: arrangementState.rev })
    assert.equal((await track.get('arrangement_clips', false)).length, 0)
    console.log('PASS guarded Session and Arrangement deletion; repeated delete returns original receipt')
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
