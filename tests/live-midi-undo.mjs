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
const client = new Client({ name: 'midi-native-undo', version: '1.0.0' })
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
    assert.equal((await live.internal.sendCommand('copilot_midi_protocol')).capabilities.includes('native_undo_group'), true)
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
    const full = () => clip.sendCommand('copilot_all_notes').then(s => s.notes)
    const comparable = notes => notes.map(note => Object.fromEntries(Object.entries(note).filter(([key]) => key !== 'note_id'))).sort((a, b) => a.pitch - b.pitch || a.start_time - b.start_time)
    const edit = async (operation, payload) => {
        const state = await clip.sendCommand('copilot_midi_read')
        const result = await clip.sendCommand('copilot_midi_edit', { expected_rev: state.rev, operation, payload })
        assert.equal(result.status, 'ok', JSON.stringify(result))
        return result
    }
    await edit('add', { notes: [{ pitch: 60, start_time: 0, duration: 1, velocity: 90 }, { pitch: 64, start_time: 2, duration: 1, velocity: 80 }] })
    const baseline = comparable(await full())
    const replaced = await call('replace_clip_notes', {
        clip_id,
        expected_rev: (await read()).rev,
        notes: [{ pitch: 72, time: 0, duration: 1, velocity: 100 }, { pitch: 76, time: 2, duration: 1, velocity: 100 }] })
    const modelState = comparable(await full())
    assert.equal(await live.song.get('can_undo', false), true)
    await live.song.undo()
    assert.deepEqual(comparable(await full()), baseline, 'One native Undo must reverse BOTH delete and add')
    await live.song.redo()
    assert.deepEqual(comparable(await full()), modelState)
    console.log('PASS one native Undo/Redo reverses/reapplies the entire multi-step MIDI replacement')

    // A later independent edit should be undone first, without undoing the model replacement.
    const noteId = (await full())[0].note_id
    await live.song.beginUndoStep()
    try { await clip.applyNoteModifications([{ note_id: noteId, velocity: 55 }]) }
    finally { await live.song.endUndoStep() }
    await live.song.undo()
    assert.deepEqual(comparable(await full()), modelState)
    await live.song.undo()
    assert.deepEqual(comparable(await full()), baseline)
    const stale = await call('modify_clip_notes', {
        clip_id,
        expected_rev: replaced.result.rev,
        notes: [{ note_id: noteId, velocity: 20 }] }, 'MIDI_STATE_CONFLICT')
    assert.equal(stale.details.applied, false)
    await live.song.redo()
    assert.deepEqual(comparable(await full()), modelState)
    console.log('PASS later edits are separate undo steps; manual Undo invalidates stale MIDI state')

    const state = await read()
    const undoable = await call('replace_clip_notes', { clip_id, expected_rev: state.rev, notes: [{ pitch: 50, time: 0, duration: 1, velocity: 88 }] })
    const replacement = comparable(await full())
    await call('rollback_by_history_id', { history_id: undoable.history_id, expected_rev: (await read()).rev })
    assert.deepEqual(comparable(await full()), modelState)
    await live.song.undo()
    assert.deepEqual(comparable(await full()), replacement, 'Selective undo is itself one native undo step')
    await live.song.redo()
    assert.deepEqual(comparable(await full()), modelState)
    console.log('PASS selective rollback itself supports native Undo/Redo')

    await call('set_clips_property', { clips: [{ clip_id, expected_rev: (await read()).rev, property: { name: 'Undo group fixture', muted: true } }] })
    await live.song.undo()
    assert.equal(await clip.get('muted', false), false)
    assert.notEqual(await clip.get('name', false), 'Undo group fixture')
    await call('delete_clip', { clip_id, track_id: track.raw.id, expected_rev: (await read()).rev })
    assert.equal(await slot.get('has_clip', false), false)
    await live.song.undo()
    assert.equal(await slot.get('has_clip', false), true)
    const restored = await slot.get('clip', false)
    assert.deepEqual(comparable((await restored.sendCommand('copilot_all_notes')).notes), modelState)
    console.log('PASS native Undo restores grouped properties and a deleted MIDI clip')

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
