import type { Song } from 'ableton-js/ns/song'
import type { CuePoint } from 'ableton-js/ns/cue-point'
import { withOperationLock } from './operation-lock.js'

const sameTime = (a: number, b: number) => Math.abs(a - b) < 0.000001

/** Cue toggles share the playhead. Always attempt both restorations on failure. */
async function withStoppedTransport<T>(song: Song, operation: () => Promise<T>): Promise<T> {
    // Reject immediately rather than queue a cue edit behind a timed recording.
    if (await song.get('record_mode', false)) throw new Error('Stop recording before editing cue points')
    return withOperationLock('transport', async () => {
        if (await song.get('record_mode', false)) throw new Error('Stop recording before editing cue points')
        const wasPlaying = await song.get('is_playing', false)
        let originalTime: number | undefined
        let result: T | undefined
        const errors: unknown[] = []
        try {
            if (wasPlaying) await song.set('is_playing', false)
            originalTime = await song.get('current_song_time', false)
            result = await operation()
        } catch (error) {
            errors.push(error)
        } finally {
            if (originalTime !== undefined) {
                try {
                    let restoreTime = originalTime
                    try {
                        const songLength = await song.get('song_length', false)
                        if (Number.isFinite(songLength) && songLength >= 0 && restoreTime > songLength) {
                            restoreTime = songLength
                        }
                    } catch {
                        // Ignore song_length read errors and attempt direct restoration
                    }
                    await song.set('current_song_time', restoreTime)
                } catch (error) { errors.push(error) }
            }
            if (wasPlaying) {
                try { await song.continuePlaying() } catch (error) { errors.push(error) }
            }
        }
        if (errors.length) throw new AggregateError(errors, `Cue operation or transport restoration failed: ${errors.map(String).join('; ')}`)
        return result!
    })
}

export async function createCuePoint(song: Song, time: number, rename?: (cue: CuePoint) => Promise<void>) {
    if (!Number.isFinite(time) || time < 0) throw new Error('Cue time must be non-negative (in beats)')
    return withStoppedTransport(song, async () => {
        try {
            const songLength = await song.get('song_length', false)
            if (Number.isFinite(songLength) && time > songLength) {
                throw new Error(`Cue time ${time} exceeds current song_length (${songLength}); create clips at or past ${time} first`)
            }
        } catch (error) {
            if (error instanceof Error && error.message.includes('exceeds current song_length')) throw error
        }
        const before = await song.get('cue_points', false)
        if (before.some(cue => sameTime(cue.raw.time, time))) {
            throw new Error(`A cue point already exists at time ${time}; it was preserved`)
        }
        await song.set('current_song_time', time)
        await song.setOrDeleteCue()
        const after = await song.get('cue_points', false)
        const created = after.find(cue => sameTime(cue.raw.time, time) && !before.some(old => old.raw.id === cue.raw.id))
        if (!created) throw new Error(`Could not verify the new cue point at time ${time}`)
        if (rename) {
            try { await rename(created) } catch (error) {
                throw new Error(`Cue ${created.raw.id} was created at ${time}, but renaming failed: ${String(error)}`)
            }
        }
        return created
    })
}

export async function deleteCuePoint(song: Song, id: string) {
    return withStoppedTransport(song, async () => {
        const cues = await song.get('cue_points', false)
        const target = cues.find(cue => cue.raw.id === id)
        if (!target) throw new Error(`Cue point ${id} not found`)
        await song.set('current_song_time', target.raw.time)
        await song.setOrDeleteCue()
        const remaining = await song.get('cue_points', false)
        if (remaining.some(cue => cue.raw.id === id)) throw new Error(`Could not verify deletion of cue point ${id}`)
    })
}
