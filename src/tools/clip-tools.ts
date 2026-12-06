import { tool } from '../mcp/decorators/tool.js'
import { z } from 'zod'
import { Note, NoteExtended } from 'ableton-js/util/note'
import { ClipSettableProp, ClipGettableProp } from '../types/zod-types.js'
import { modifyClipProp, getClipProps } from '../utils/obj-utils.js'
import { Result } from '../utils/common.js'
import { getClipById } from '../utils/obj-utils.js'
import { createNoteSnapshot } from '../utils/clip-utils.js'
import { readMidiState, editMidiState, expectedRevision, noteRange, midiPatch, newMidiNote, newExtendedMidiNote, type MidiPatch } from '../utils/midi-state.js'
import { ApiError, ErrorTypes } from '../mcp/error-handler.js'

function basicNotes(notes: Note[]) {
    return notes.map(({ time, muted, ...note }) => ({ ...note, start_time: time, mute: muted }))
}
function snapshotWriter(clip: ReturnType<typeof getClipById>, historyId: number) {
    return (notes: NoteExtended[]) => createNoteSnapshot(clip, historyId, notes)
}
function batchError(error: unknown) {
    return error instanceof ApiError ? error.toResponse() : { code: 'INTERNAL_ERROR', message: String(error) }
}

const NOTE_FIELD_ABBREVIATIONS: Record<string, string> = {
    note_id: 'id',
    pitch: 'p',
    start_time: 't',
    duration: 'd',
    velocity: 'v',
    mute: 'm',
    probability: 'pr',
    release_velocity: 'rv',
    velocity_deviation: 'vd'
}

function abbreviateNoteFields(note: Record<string, any>): Record<string, any> {
    const result: Record<string, any> = {}
    for (const [key, value] of Object.entries(note)) {
        const abbrevKey = NOTE_FIELD_ABBREVIATIONS[key] || key
        result[abbrevKey] = value
    }
    return result
}

class ClipTools {

    @tool({
        name: 'get_clip_properties',
        description: 'Get clip properties by clip id. For MIDI editing, read notes and rev with get_clip_notes. To get specific properties, set the corresponding property name to true in the properties parameter.',
        paramsSchema: {
            clip_id: z.string(),
            properties: ClipGettableProp,
        }
    })
    async getClipInfoById({ clip_id, properties }: { clip_id: string, properties: z.infer<typeof ClipGettableProp> }) {
        const clip = getClipById(clip_id)
        return await getClipProps(clip, properties)
    }

    @tool({
        name: 'get_clip_notes',
        description: `Read MIDI notes and rev. Omit all range fields for a full read (required for replace/crop/duplicate/rollback).
Pass since_rev to receive added/removed/modified notes since a prior read; expired baselines fall back to mode=full. Delta modified entries contain only changed fields.
Pass rev as expected_rev when editing. On conflict, reread and replan. Fields: id=note_id, p=pitch,
t=start_time, d=duration, v=velocity, m=mute, pr=probability, rv=release_velocity, vd=velocity_deviation.`,
        paramsSchema: {
            clip_id: z.string(),
            since_rev: expectedRevision.optional().describe('Prior read revision for a compact delta; retain the same range.'),
            from_pitch: noteRange.from_pitch.optional(),
            from_time: noteRange.from_time.optional(),
            time_span: noteRange.time_span.optional(),
            pitch_span: noteRange.pitch_span.optional(),
        }
    })
    async getClipNotes({ clip_id, since_rev, ...range }: { clip_id: string, since_rev?: string, from_pitch?: number, from_time?: number, time_span?: number, pitch_span?: number }) {
        const fields = Object.values(range).filter(value => value !== undefined)
        if (fields.length !== 0 && fields.length !== 4) throw ErrorTypes.INVALID_ARGUMENT('Supply all four range fields, or omit all for a full read')
        const scope = fields.length ? z.object(noteRange).parse(range) : undefined
        const state = await readMidiState(getClipById(clip_id), scope, since_rev)
        return {
            clip_id,
            ...state,
            notes: state.notes?.map(abbreviateNoteFields),
            added: state.added?.map(abbreviateNoteFields),
            modified: state.modified?.map(abbreviateNoteFields),
        }
    }

    @tool({
        name: 'remove_clip_notes',
        description: 'Remove notes in a range. Requires current rev; on conflict reread and replan.',
        enableSnapshot: true,
        paramsSchema: { clip_id: z.string(), expected_rev: expectedRevision, ...noteRange }
    })
    async removeClipNotes({ clip_id, expected_rev, historyId, ...range }: {
        clip_id: string, expected_rev: string, historyId: number, from_pitch: number, pitch_span: number, from_time: number, time_span: number
    }) {
        const clip = getClipById(clip_id)
        return editMidiState(clip, expected_rev, 'remove_range', range, snapshotWriter(clip, historyId))
    }

    @tool({
        name: 'remove_notes_by_ids',
        description: 'Remove note IDs from the latest read. Requires current rev; on conflict reread and replan.',
        enableSnapshot: true,
        paramsSchema: { clip_id: z.string(), expected_rev: expectedRevision, note_ids: z.array(z.number().int().nonnegative()) }
    })
    async removeClipNotesById({ clip_id, expected_rev, note_ids, historyId }: { clip_id: string, expected_rev: string, note_ids: number[], historyId: number }) {
        const clip = getClipById(clip_id)
        return editMidiState(clip, expected_rev, 'remove_ids', { note_ids }, snapshotWriter(clip, historyId))
    }

    @tool({
        name: 'add_notes_to_clip',
        description: 'Add notes using current rev, including for empty clips. Returns new rev and IDs in input order. On conflict reread and replan.',
        enableSnapshot: true,
        paramsSchema: { clip_id: z.string(), expected_rev: expectedRevision, notes: z.array(newMidiNote) }
    })
    async addClipNotes({ notes, clip_id, expected_rev, historyId }: { notes: Note[], clip_id: string, expected_rev: string, historyId: number }) {
        const clip = getClipById(clip_id)
        return editMidiState(clip, expected_rev, 'add', { notes: basicNotes(notes) }, snapshotWriter(clip, historyId))
    }

    @tool({
        name: 'modify_clip_notes',
        description: 'Patch notes by ID: send only fields to change, plus current rev. On conflict reread and replan.',
        enableSnapshot: true,
        paramsSchema: { clip_id: z.string(), expected_rev: expectedRevision, notes: z.array(midiPatch) }
    })
    async modifyClipNotes({ notes, clip_id, expected_rev, historyId }: { notes: MidiPatch[], clip_id: string, expected_rev: string, historyId: number }) {
        const clip = getClipById(clip_id)
        return editMidiState(clip, expected_rev, 'modify', { notes }, snapshotWriter(clip, historyId))
    }

    @tool({
        name: 'replace_clip_notes',
        description: 'Replace all notes. Requires rev from a whole-clip read. Supply exactly one note array; [] clears the clip. Returns new note IDs. On conflict reread and replan.',
        enableSnapshot: true,
        paramsSchema: {
            clip_id: z.string(),
            expected_rev: expectedRevision,
            notes: z.array(newMidiNote).optional(),
            notes_extended: z.array(newExtendedMidiNote).optional()
        }
    })
    async replaceClipNotes({ notes, clip_id, expected_rev, historyId, notes_extended }: {
        notes?: Note[], clip_id: string, expected_rev: string, historyId: number, notes_extended?: z.infer<typeof newExtendedMidiNote>[]
    }) {
        if ((notes === undefined) === (notes_extended === undefined)) throw ErrorTypes.INVALID_ARGUMENT('Supply exactly one of notes or notes_extended')
        const clip = getClipById(clip_id)
        return editMidiState(clip, expected_rev, 'replace', { notes: notes_extended ?? basicNotes(notes!) }, snapshotWriter(clip, historyId))
    }

    @tool({
        name: 'write_notes_to_clips',
        description: 'Batch add/replace notes with a separate expected_rev for each clip. Replace requires full reads. Entries succeed/fail independently; no per-clip undo snapshot. On conflict reread only affected clips and replan.',
        paramsSchema: { writes: z.array(z.object({
            clip_id: z.string(), expected_rev: expectedRevision, notes: z.array(newMidiNote), mode: z.enum(['add', 'replace']).default('add')
        })) }
    })
    async writeNotesToClips({ writes }: { writes: { clip_id: string, expected_rev: string, notes: Note[], mode?: 'add' | 'replace' }[] }) {
        const results = await Promise.all(writes.map(async ({ clip_id, expected_rev, notes, mode = 'add' }) => {
            try {
                return { clip_id, ...await editMidiState(getClipById(clip_id), expected_rev, mode, { notes: basicNotes(notes) }) }
            } catch (error) {
                return { clip_id, status: 'error', ...batchError(error) }
            }
        }))
        return Result.data(results)
    }

    @tool({
        name: 'read_notes_from_clips',
        description: 'Read all notes and rev for each clip. Fields use the same abbreviations as get_clip_notes. Entries succeed/fail independently.',
        paramsSchema: { clip_ids: z.array(z.string()) }
    })
    async readNotesFromClips({ clip_ids }: { clip_ids: string[] }) {
        const results = await Promise.all(clip_ids.map(async clip_id => {
            try {
                const state = await readMidiState(getClipById(clip_id))
                return { clip_id, status: 'ok', rev: state.rev, notes: state.notes.map(abbreviateNoteFields), context: state.context }
            } catch (error) {
                return { clip_id, status: 'error', ...batchError(error) }
            }
        }))
        return Result.data(results)
    }

    @tool({
        name: 'set_clips_property',
        description: 'Batch set clip properties. MIDI clips require expected_rev from a whole-clip read; audio clips do not. Returns per-clip results.',
        paramsSchema: {
            clips: z.array(z.object({
                clip_id: z.string(),
                property: ClipSettableProp,
                expected_rev: expectedRevision.optional(),
            }))
        }
    })
    async setClipProperty({ clips }: { clips: { clip_id: string, expected_rev?: string, property: z.infer<typeof ClipSettableProp> }[] }) {
        return Result.data(await Promise.all(clips.map(async ({ clip_id, expected_rev, property }) => {
            try {
                const clip = getClipById(clip_id)
                if (await clip.get('is_midi_clip', false)) {
                    return { clip_id, ...await editMidiState(clip, expected_rev!, 'properties', property) }
                }
                await modifyClipProp(clip, property)
                return { clip_id, status: 'ok' }
            } catch (error) {
                return { clip_id, status: 'error', ...batchError(error) }
            }
        })))
    }

    @tool({
        name: 'crop_clip',
        description: `MIDI clips require expected_rev from a full read. After success reread notes. Crops the clip. The region that is cropped depends on whether the clip is looped or not.
            If looped, the region outside of the loop is removed. If not looped,
            the region outside the start and end markers is removed.`,
        paramsSchema: {
            clip_id: z.string(),
            expected_rev: expectedRevision.optional(),
        }
    })
    async cropClip({ clip_id, expected_rev }: { clip_id: string, expected_rev?: string }) {
        const clip = getClipById(clip_id)
        if (await clip.get('is_midi_clip', false)) return editMidiState(clip, expected_rev!, 'crop')
        await clip.crop()
        return Result.ok()
    }

    @tool({
        name: 'duplicate_clip_loop',
        description: `MIDI clips require expected_rev from a full read. After success reread notes. Makes the loop twice as long and duplicates notes and envelopes.
        Duplicates the clip start/end range if the clip is not looped.`,
        paramsSchema: {
            clip_id: z.string(),
            expected_rev: expectedRevision.optional(),
        }
    })
    async duplicateLoop({ clip_id, expected_rev }: { clip_id: string, expected_rev?: string }) {
        const clip = getClipById(clip_id)
        if (await clip.get('is_midi_clip', false)) return editMidiState(clip, expected_rev!, 'duplicate_loop')
        await clip.duplicateLoop()
        return Result.ok()
    }

    @tool({
        name: 'duplicate_clip_region',
        description: `Requires expected_rev from a full read; after success reread notes. Duplicates the notes in the specified region to the destination_time.
            Only notes of the specified pitch are duplicated if pitch is not -1.
            If the transposition_amount is not 0, the notes in the region will be
            transposed by the transposition_amount of semitones.
            Raises an error on audio clips..`,
        paramsSchema: {
            clip_id: z.string(),
            expected_rev: expectedRevision,
            region_start: z.number(),
            region_end: z.number(),
            destination_time: z.number(),
            pitch: z.number(),
            transposition_amount: z.number(),
        }
    })
    async duplicateRegion({ clip_id, expected_rev, region_start, region_end, destination_time, pitch, transposition_amount }: {
        clip_id: string,
        expected_rev: string,
        region_start: number,
        region_end: number,
        destination_time: number,
        pitch: number,
        transposition_amount: number
    }) {
        const clip = getClipById(clip_id)
        return editMidiState(clip, expected_rev, 'duplicate_region', {
            region_start, region_length: region_end - region_start, destination_time, pitch, transposition_amount
        })
    }
}

export default ClipTools
