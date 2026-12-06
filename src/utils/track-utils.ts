import { Clip } from 'ableton-js/ns/clip'
import { ableton } from '../ableton.js'
import type { Track } from 'ableton-js/ns/track'
import type { Application } from 'ableton-js/ns/application'
import { withOperationLock } from './operation-lock.js'

/** Prefer native arrangement creation; older Live versions use an empty Session slot. */
export async function createArrangementMidiClip(track: Track, length: number, time: number, application: Pick<Application, 'get'>) {
    if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(time) || time < 0) {
        throw new Error('Clip length must be positive and position must be non-negative (in beats)')
    }
    return withOperationLock(`track:${track.raw.id}`, async () => {
        const [major, minor] = await Promise.all([
            application.get('major_version', true),
            application.get('minor_version', true),
        ])
        if (major > 12 || (major === 12 && minor >= 2)) {
            // Propagate native errors; retrying via staging could create a second clip.
            return track.createMidiClip(time, length)
        }

        const raw = await track.sendCommand('copilot_create_arrangement_midi_clip', { start_time: time, length })
        return new Clip(ableton, raw)
    })
}
