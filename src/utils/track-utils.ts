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

        const slots = await track.get('clip_slots', false)
        for (const slot of slots) {
            if (await slot.get('has_clip', false)) continue

            await slot.createClip(length)
            const temporaryClip = await slot.get('clip', false)
            if (!temporaryClip) throw new Error('Could not read the temporary MIDI clip')

            let result: Awaited<ReturnType<Track['duplicateClipToArrangement']>> | undefined
            const errors: unknown[] = []
            try {
                result = await track.duplicateClipToArrangement(temporaryClip, time)
            } catch (error) {
                errors.push(error)
            }
            try {
                // A user may have replaced the staging clip while the request was running.
                const currentClip = await slot.get('clip', false)
                if (currentClip?.raw.id === temporaryClip.raw.id) await slot.deleteClip()
            } catch (error) {
                errors.push(error)
            }
            if (errors.length) {
                throw new AggregateError(errors, `MIDI clip creation or staging cleanup failed: ${errors.map(String).join('; ')}`)
            }
            return result!
        }
        throw new Error('No empty Session clip slot available. Add an empty scene and try again; existing clips were preserved.')
    })
}
