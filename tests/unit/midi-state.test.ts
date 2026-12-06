import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip } from 'ableton-js/ns/clip'
vi.mock('../../src/main.js', () => ({ logger: { error: vi.fn() } }))
import { editMidiState, readMidiState, midiPatch } from '../../src/utils/midi-state.js'
import { MIDI_CAPABILITIES } from '../../src/utils/midi-protocol.js'
import { midiOperation } from '../../src/utils/midi-operation.js'
import { invalidateMidiRevisions } from '../../src/utils/midi-revisions.js'

beforeEach(invalidateMidiRevisions)
function fixture() {
    let revision = 1
    const note = { note_id: 1, pitch: 60, velocity: 100 }
    const receipts = new Map<string, any>()
    const sendCommand = vi.fn(async (name: string, args: any) => {
        if (name === 'copilot_midi_protocol') return { protocol: 2, capabilities: MIDI_CAPABILITIES }
        if (args.receipt_only) return receipts.get(args.operation_id) ?? { code: 'MIDI_STATE_EXPIRED' }
        if (name === 'copilot_midi_read') return { rev: `rev${revision}`, notes: [note], context: {} }
        if (args.expected_rev !== `rev${revision}`) return { code: 'MIDI_STATE_CONFLICT', applied: false }
        if (name === 'copilot_midi_snapshot') return { notes: [note] }
        receipts.set(args.operation_id, { status: 'ok', replayed: true })
        return { status: 'ok', rev: `rev${++revision}` }
    })
    const clip = { raw: { id: 'clip1' }, sendCommand } as unknown as Clip
    return { clip, sendCommand, change: () => revision++ }
}

describe('MIDI revision protocol', () => {
    it('refuses missing/unread revisions without making a remote write', async () => {
        const { clip, sendCommand } = fixture()
        await expect(editMidiState(clip, 'invented', 'add')).rejects.toMatchObject({ code: 'MIDI_STATE_EXPIRED' })
        expect(sendCommand.mock.calls.filter(([name, args]) => name === 'copilot_midi_edit' && !args.receipt_only)).toHaveLength(0)
    })
    it('returns a compact revision and serves exact retries from receipts without a new rev', async () => {
        const { clip } = fixture()
        const { rev } = await readMidiState(clip)
        expect(await editMidiState(clip, rev, 'modify')).toEqual({ status: 'ok', rev: 'rev2' })
        await expect(editMidiState(clip, rev, 'modify')).resolves.toEqual({ status: 'ok', replayed: true })
        await expect(editMidiState(clip, 'rev2', 'modify')).resolves.toMatchObject({ rev: 'rev3' })
    })
    it('serializes competing writers so only one succeeds', async () => {
        const { clip, sendCommand } = fixture()
        const { rev } = await readMidiState(clip)
        const results = await Promise.allSettled([editMidiState(clip, rev, 'modify', { value: 1 }), editMidiState(clip, rev, 'modify', { value: 2 })])
        expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
        expect(sendCommand.mock.calls.filter(([name, args]) => name === 'copilot_midi_edit' && !args.receipt_only)).toHaveLength(1)
    })
    it('checks again after saving the snapshot and preserves conflict details', async () => {
        const { clip, change } = fixture()
        const { rev } = await readMidiState(clip)
        const snapshot = vi.fn(async () => change())
        await expect(editMidiState(clip, rev, 'modify', {}, snapshot)).rejects.toMatchObject({
            code: 'MIDI_STATE_CONFLICT',
            message: 'MIDI clip changed since it was read; edit not applied.',
            details: { applied: false, action: 'The user or another client modified this MIDI clip. Call get_clip_notes to read the latest notes and rev, then replan the edit. Do not retry the stale request.' },
        })
        expect(snapshot).toHaveBeenCalledWith([expect.objectContaining({ note_id: 1 })])
    })
    it('does not write if snapshot persistence fails', async () => {
        const { clip, sendCommand } = fixture()
        const { rev } = await readMidiState(clip)
        await expect(editMidiState(clip, rev, 'modify', {}, async () => { throw new Error('DB failed') })).rejects.toThrow('DB failed')
        expect(sendCommand.mock.calls.map(([name]) => name)).not.toContain('copilot_midi_edit')
    })
    it('invalidates revisions on reconnect and refuses a read from the old connection', async () => {
        const { clip, sendCommand } = fixture()
        const { rev } = await readMidiState(clip)
        invalidateMidiRevisions()
        await expect(editMidiState(clip, rev, 'modify')).rejects.toMatchObject({ code: 'MIDI_STATE_EXPIRED' })
        sendCommand.mockImplementationOnce(async () => {
            invalidateMidiRevisions()
            return { rev: 'old-connection', notes: [], context: {} }
        })
        await expect(readMidiState(clip)).rejects.toMatchObject({ code: 'MIDI_STATE_EXPIRED' })
    })
    it('does not write if disconnected while persisting snapshot', async () => {
        const { clip, sendCommand } = fixture()
        const { rev } = await readMidiState(clip)
        await expect(editMidiState(clip, rev, 'modify', {}, async () => invalidateMidiRevisions())).rejects.toMatchObject({ code: 'MIDI_STATE_EXPIRED' })
        expect(sendCommand.mock.calls.map(([name]) => name)).not.toContain('copilot_midi_edit')
    })
    it('never downgrades to an unguarded command for an old script', async () => {
        const { clip, sendCommand } = fixture()
        sendCommand.mockRejectedValueOnce(new Error('Function call failed: copilot_midi_read doesn\'t exist or isn\'t callable'))
        await expect(readMidiState(clip)).rejects.toMatchObject({ code: 'MIDI_GUARD_UNAVAILABLE' })
        expect(sendCommand).toHaveBeenCalledTimes(1)
    })
    it('reports transport failure as uncertain rather than not applied', async () => {
        const { clip, sendCommand } = fixture()
        const { rev } = await readMidiState(clip)
        sendCommand.mockRejectedValueOnce(new Error('Timed out'))
        await expect(editMidiState(clip, rev, 'add')).rejects.toMatchObject({ code: 'MIDI_WRITE_UNCERTAIN', details: { applied: 'unknown' } })
        await expect(editMidiState(clip, rev, 'add')).rejects.toMatchObject({ code: 'MIDI_STATE_EXPIRED' })
    })
    it('does not issue a revision after an uncertain partial write', async () => {
        const { clip, sendCommand } = fixture()
        const { rev } = await readMidiState(clip)
        sendCommand.mockResolvedValueOnce({ code: 'MIDI_WRITE_INCOMPLETE', applied: 'unknown' } as any)
        await expect(editMidiState(clip, rev, 'replace')).rejects.toMatchObject({ code: 'MIDI_WRITE_INCOMPLETE', details: { applied: 'unknown' } })
    })
    it('checks protocol capabilities before reading and repeats the check after reconnect', async () => {
        const { clip, sendCommand } = fixture()
        sendCommand.mockResolvedValueOnce({ protocol: 2, capabilities: ['delta_read'] } as any)
        await expect(readMidiState(clip)).rejects.toMatchObject({ code: 'MIDI_GUARD_UNAVAILABLE', details: { recovery: 'install_script' } })
        expect(sendCommand).toHaveBeenCalledTimes(1)
        invalidateMidiRevisions()
        await readMidiState(clip)
        expect(sendCommand.mock.calls.filter(([name]) => name === 'copilot_midi_protocol')).toHaveLength(2)
    })
    it('passes deltas without expanding them into full notes', async () => {
        const { clip, sendCommand } = fixture()
        const state = await readMidiState(clip)
        sendCommand.mockResolvedValueOnce({ mode: 'delta',
            since_rev: state.rev,
            rev: 'delta-rev',
            added: [],
            removed: [2],
            modified: [{ note_id: 1, velocity: 80 }],
            context: {} } as any)
        const delta = await readMidiState(clip, undefined, state.rev)
        expect(delta.mode).toBe('delta')
        expect(delta.notes).toBeUndefined()
        expect(delta.modified).toEqual([{ note_id: 1, velocity: 80 }])
        expect(sendCommand).toHaveBeenLastCalledWith('copilot_midi_read', { scope: null, since_rev: state.rev })
    })
    it('preserves remote recovery instructions and prevents retry writes after a lost response', async () => {
        const { clip, sendCommand } = fixture()
        const { rev } = await readMidiState(clip)
        sendCommand.mockRejectedValueOnce(new Error('lost reply'))
        await expect(editMidiState(clip, rev, 'add')).rejects.toMatchObject({ details: { recovery: 'inspect_outcome' } })
        sendCommand.mockResolvedValueOnce({ status: 'ok', replayed: true, undo_token: 'undo1' } as any)
        await expect(editMidiState(clip, rev, 'add')).resolves.toMatchObject({ replayed: true, undo_token: 'undo1' })
        expect(sendCommand).toHaveBeenLastCalledWith('copilot_midi_edit', expect.objectContaining({ receipt_only: true }))
    })
    it('carries an explicit operation ID through asynchronous calls', async () => {
        const { clip, sendCommand } = fixture()
        const { rev } = await readMidiState(clip)
        await midiOperation.run('op-1', () => editMidiState(clip, rev, 'modify'))
        const firstId = sendCommand.mock.calls.at(-1)![1].operation_id
        await midiOperation.run('op-1', () => editMidiState(clip, rev, 'modify'))
        expect(sendCommand.mock.calls.at(-1)![1].operation_id).toBe(firstId)
    })
    it('patch schema requires an ID and change but never inserts defaults', () => {
        expect(midiPatch.parse({ note_id: 1, velocity: 90 })).toEqual({ note_id: 1, velocity: 90 })
        for (const patch of [{ velocity: 90 }, { note_id: 1 }, { note_id: 1, velocity: 128 }, { note_id: 1, duration: 0 }]) {
            expect(midiPatch.safeParse(patch).success).toBe(false)
        }
    })
})
