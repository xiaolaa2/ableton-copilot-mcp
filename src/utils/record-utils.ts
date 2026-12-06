import type { Song } from 'ableton-js/ns/song'
import { withOperationLock } from './operation-lock.js'

/** Poll fresh state so manual stops and reconnects cannot orphan a property listener. */
export async function recordByTimeRange(song: Song, start_time: number, end_time: number) {
    if (!Number.isFinite(start_time) || !Number.isFinite(end_time) || start_time < 0 || end_time <= start_time) {
        throw new Error('Recording requires finite times with 0 <= start_time < end_time')
    }
    return withOperationLock('transport', async () => {
        if (await song.get('record_mode', false)) throw new Error('Stop the current recording before starting another')
        const originalLoop = await song.get('loop', false)
        const originalStart = await song.get('start_time', false)
        const errors: unknown[] = []
        try {
            await song.stopPlaying()
            if (originalLoop) await song.set('loop', false)
            await song.set('start_time', start_time)
            await song.set('current_song_time', start_time)
            await song.set('record_mode', 1)
            // The "Start Playback with Record" preference may be disabled.
            if (!await song.get('is_playing', false) && !await song.get('is_counting_in', false)) {
                await song.continuePlaying()
            }
            while (true) {
                const time = await song.get('current_song_time', false)
                if (time >= end_time) break
                const countingIn = await song.get('is_counting_in', false)
                if (!await song.get('record_mode', false) || (!countingIn && !await song.get('is_playing', false))) {
                    throw new Error('Recording was stopped before end_time')
                }
                await new Promise(resolve => setTimeout(resolve, 100))
            }
        } catch (error) {
            errors.push(error)
        } finally {
            // Attempt every cleanup even if a previous one fails.
            try { await song.set('record_mode', 0) } catch (error) { errors.push(error) }
            try { await song.stopPlaying() } catch (error) { errors.push(error) }
            try { await song.set('start_time', originalStart) } catch (error) { errors.push(error) }
            if (originalLoop) {
                try { await song.set('loop', true) } catch (error) { errors.push(error) }
            }
        }
        if (errors.length) throw new AggregateError(errors, `Recording failed: ${errors.map(String).join('; ')}`)
        return 'ok'
    })
}
