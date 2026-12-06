import { Clip } from 'ableton-js/ns/clip'
import { ableton } from '../ableton.js'
import { SnapshotType, Snapshot, NoteSnapshotData } from '../entities/Snapshot.js'
import { createSnapshot } from './snapshot-utils.js'
import { NoteExtended } from 'ableton-js/util/note'
import { readAllMidiNotes } from './midi-state.js'

export async function getAllNotes(clip: Clip) {
    return readAllMidiNotes(clip)
}

export async function getNotes(clip: Clip, fromPitch: number, pitchSpan: number, fromTime: number, timeSpan: number) {
    const liveVersion = await ableton.application.get('major_version', true)
    if (liveVersion >= 11) {
        return clip.getNotesExtended(fromTime, fromPitch, timeSpan, pitchSpan)
    }
    return clip.getNotes(fromTime, fromPitch, timeSpan, pitchSpan)
}

export async function createNoteSnapshot(clip: Clip, historyId: number, notes?: NoteExtended[]): Promise<number> {
    const data: NoteSnapshotData = {
        clip_id: clip.raw.id,
        notes: notes ?? await getAllNotes(clip),
    }
    const snapshot = {
        history_id: historyId,
        snapshot_data: JSON.stringify(data),
        snapshot_type: SnapshotType.NOTE,
    } as Omit<Snapshot, 'id' | 'createdAt' | 'updatedAt'>
    return createSnapshot(snapshot)
}
