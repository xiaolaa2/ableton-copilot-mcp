import { checkMidiProtocol } from './midi-protocol.js'
import { midiOperationId } from './midi-operation.js'
import type { Clip } from 'ableton-js/ns/clip'
import type { NoteExtended } from 'ableton-js/util/note'
import { z } from 'zod'
import { ApiError } from '../mcp/error-handler.js'
import { withOperationLock } from './operation-lock.js'
import { forgetMidiClip, knowsMidiRevision, midiGeneration, rememberMidiRevision } from './midi-revisions.js'

export const expectedRevision = z.string().min(1).max(64).describe('rev from the latest MIDI read/write. On conflict, reread notes and replan; never retry the old edit.')
export const noteRange = {
    from_pitch: z.number().int().min(0).max(127),
    pitch_span: z.number().int().positive().max(128),
    from_time: z.number().finite(),
    time_span: z.number().finite().positive(),
}
export type NoteRange = { from_pitch: number, pitch_span: number, from_time: number, time_span: number }
export const midiPatch = z.object({
    note_id: z.number().int().nonnegative(),
    pitch: z.number().int().min(0).max(127).optional(),
    start_time: z.number().finite().optional(),
    duration: z.number().finite().positive().optional(),
    velocity: z.number().finite().min(0).max(127).optional(),
    mute: z.boolean().optional(),
    probability: z.number().finite().min(0).max(1).optional(),
    release_velocity: z.number().finite().min(0).max(127).optional(),
    velocity_deviation: z.number().finite().min(-127).max(127).optional(),
}).strict().refine(note => Object.keys(note).length > 1, 'Supply at least one field to modify')
export type MidiPatch = z.infer<typeof midiPatch>
export type MidiEditResult = { status: 'ok', rev?: string, note_ids?: number[], normalized_notes?: MidiPatch[], action?: string, undo_token?: string, replayed?: boolean, deleted?: boolean, context?: Record<string, unknown> }
type RemoteResult = MidiEditResult & {
    mode?: 'full' | 'delta', since_rev?: string, added?: NoteExtended[], removed?: number[], modified?: MidiPatch[], fallback?: string,
    recovery?: string, code?: string, applied?: false | 'unknown', notes: NoteExtended[], context: Record<string, unknown> }

function failure(code: string, clipId: string, applied: false | 'unknown' = false): ApiError {
    const message = code === 'MIDI_STATE_CONFLICT'
        ? 'MIDI clip changed since it was read; edit not applied.'
        : code === 'MIDI_GUARD_UNAVAILABLE'
        ? 'Install the bundled AbletonJS Remote Script and restart Live; unguarded MIDI writes are disabled.'
        : code === 'MIDI_STATE_UNSUPPORTED'
            ? 'This Live version lacks full MIDI reads. Guarded MIDI editing requires Live 11.1+.'
            : code === 'MIDI_RECORDING_ACTIVE' ? 'Stop recording, then read current notes before editing.'
                : applied === 'unknown' ? 'Write outcome is uncertain. Read current notes before planning another edit.'
                : 'Edit not applied. Read current notes (whole clip when required), then replan.'
    const [recovery, action] = code === 'MIDI_STATE_CONFLICT'
        ? ['reread_replan', 'The user or another client modified this MIDI clip. Call get_clip_notes to read the latest notes and rev, then replan the edit. Do not retry the stale request.']
        : code === 'MIDI_GUARD_UNAVAILABLE' || code === 'MIDI_STATE_UNSUPPORTED'
            ? ['install_script', 'Install the bundled Remote Script, restart Live, then read get_clip_notes. Live 11.1+ is required.']
            : code === 'MIDI_RECORDING_ACTIVE' ? ['stop_recording', 'Stop recording in Live, then read get_clip_notes and replan.']
                : code === 'INVALID_ARGUMENT' || code === 'MIDI_OPERATION_ID_REUSED'
                    ? ['fix_arguments', 'Correct the arguments. Use a new operation_id for a different edit.']
                    : code.startsWith('MIDI_UNDO_') ? ['manual_review', 'Selective undo is unavailable or conflicts with later edits. Read the current notes and review; do not restore an old full snapshot.']
                        : applied === 'unknown' ? ['inspect_outcome', 'The write may have partially applied. Read get_clip_notes and inspect before any new edit. Do not blindly retry with a new operation_id.']
                            : code === 'MIDI_FULL_READ_REQUIRED' || code === 'MIDI_SCOPE_MISMATCH'
                                ? ['read_full_clip', 'Call get_clip_notes without a range, then replan using its rev.']
                                : ['reread_replan', 'Read get_clip_notes again and replan using the latest rev.']
    return new ApiError(code, message, 409, { clip_id: clipId, applied, recovery, action })
}

async function command(clip: Clip, name: string, args: Record<string, unknown> = {}): Promise<RemoteResult> {
    let response: RemoteResult
    try {
        response = await clip.sendCommand(name, args)
    } catch (error) {
        if (/Unknown object id|no longer exists|invalid.*Live.*object/i.test(String(error))) throw failure('MIDI_STATE_EXPIRED', clip.raw.id)
        if (/copilot_.*(doesn't exist|not.*callable)|No handler/i.test(String(error))) throw failure('MIDI_GUARD_UNAVAILABLE', clip.raw.id)
        throw error
    }
    if (response.code) {
        const error = failure(response.code, clip.raw.id, response.applied)
        if (response.action) error.details.action = response.action
        if (response.recovery) error.details.recovery = response.recovery
        throw error
    }
    return response
}

export async function readMidiState(clip: Clip, scope?: NoteRange, sinceRev?: string) {
    return withOperationLock(`midi:${clip.raw.id}`, async () => {
        const epoch = midiGeneration()
        if (!await checkMidiProtocol((name, args) => clip.sendCommand(name, args))) throw failure('MIDI_GUARD_UNAVAILABLE', clip.raw.id)
        const result = await command(clip, 'copilot_midi_read', { scope: scope ?? null, since_rev: sinceRev })
        if (epoch !== midiGeneration()) throw failure('MIDI_STATE_EXPIRED', clip.raw.id)
        if (!result.rev || (result.mode === 'delta' ? !Array.isArray(result.added) || !Array.isArray(result.modified) || !Array.isArray(result.removed) : !Array.isArray(result.notes))) throw failure('MIDI_GUARD_UNAVAILABLE', clip.raw.id)
        rememberMidiRevision(clip.raw.id, result.rev)
        return {
            rev: result.rev,
            notes: result.notes,
            context: result.context,
            mode: result.mode ?? 'full',
            ...(result.mode === 'delta' ? { since_rev: result.since_rev, added: result.added, removed: result.removed, modified: result.modified } : {}),
            ...(result.fallback ? { fallback: result.fallback } : {}),
        }
    })
}

export async function readAllMidiNotes(clip: Clip): Promise<NoteExtended[]> {
    return (await command(clip, 'copilot_all_notes')).notes
}

/** Snapshot persistence happens before editing; the Remote Script rechecks the
 * same revision after that await and executes the mutation in one command tick. */
export async function editMidiState(
    clip: Clip, expectedRev: string, operation: string, payload: Record<string, unknown> = {},
    saveSnapshot?: (notes: NoteExtended[]) => Promise<unknown>,
): Promise<MidiEditResult> {
    return withOperationLock(`midi:${clip.raw.id}`, async () => {
        if (!expectedRev) throw failure('MIDI_STATE_EXPIRED', clip.raw.id)
        const epoch = midiGeneration()
        if (!await checkMidiProtocol((name, args) => clip.sendCommand(name, args))) throw failure('MIDI_GUARD_UNAVAILABLE', clip.raw.id)
        const args = { expected_rev: expectedRev, operation, payload, operation_id: midiOperationId(clip.raw.id, expectedRev, operation, payload) }
        if (!knowsMidiRevision(clip.raw.id, expectedRev)) {
            // Read-only receipt lookup permits safe retries after a timeout/reconnect.
            try {
                const receipt = await command(clip, 'copilot_midi_edit', { ...args, receipt_only: true })
                if (receipt.status !== 'ok' || !receipt.replayed) throw failure('MIDI_WRITE_UNCERTAIN', clip.raw.id, 'unknown')
                return receipt
            } catch (error) {
                if (error instanceof ApiError) throw error
                throw failure('MIDI_WRITE_UNCERTAIN', clip.raw.id, 'unknown')
            }
        }
        if (saveSnapshot) {
            const before = await command(clip, 'copilot_midi_snapshot', { expected_rev: expectedRev })
            await saveSnapshot(before.notes)
        }
        if (epoch !== midiGeneration()) throw failure('MIDI_STATE_EXPIRED', clip.raw.id)
        let result: RemoteResult
        try {
            result = await command(clip, 'copilot_midi_edit', args)
        } catch (error) {
            forgetMidiClip(clip.raw.id)
            if (error instanceof ApiError) throw error
            throw failure('MIDI_WRITE_UNCERTAIN', clip.raw.id, 'unknown')
        }
        forgetMidiClip(clip.raw.id)
        if (result.status !== 'ok') throw failure('MIDI_WRITE_UNCERTAIN', clip.raw.id, 'unknown')
        if (epoch !== midiGeneration()) throw failure('MIDI_WRITE_UNCERTAIN', clip.raw.id, 'unknown')
        if (result.rev) rememberMidiRevision(clip.raw.id, result.rev)
        return result
    })
}

export const newMidiNote = z.object({
    pitch: z.number().int().min(0).max(127),
    time: z.number().finite(),
    duration: z.number().finite().positive(),
    velocity: z.number().finite().min(0).max(127).default(100),
    muted: z.boolean().default(false),
}).strict()
export const newExtendedMidiNote = z.object({
    pitch: z.number().int().min(0).max(127),
    start_time: z.number().finite(),
    duration: z.number().finite().positive(),
    velocity: z.number().finite().min(0).max(127).optional(),
    mute: z.boolean().optional(),
    probability: z.number().finite().min(0).max(1).optional(),
    release_velocity: z.number().finite().min(0).max(127).optional(),
    velocity_deviation: z.number().finite().min(-127).max(127).optional(),
}).strict()
