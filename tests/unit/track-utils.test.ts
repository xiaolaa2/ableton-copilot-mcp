import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Track } from 'ableton-js/ns/track'
import type { Application } from 'ableton-js/ns/application'
import { createArrangementMidiClip as createClip } from '../../src/utils/track-utils.js'

vi.mock('../../src/ableton.js', () => ({ ableton: {} }))

const getVersion = vi.fn()
const application = { get: getVersion } as unknown as Pick<Application, 'get'>
const createArrangementMidiClip = (track: Track, length: number, time: number) => createClip(track, length, time, application)
beforeEach(() => getVersion.mockReset().mockImplementation(async key => key === 'major_version' ? 11 : 0))

function makeTrack(occupied = false) {
    let clip: { raw: { id: string }, length?: number } | null = occupied ? { raw: { id: 'original' } } : null
    let sequence = 0
    const slot = {
        get: vi.fn(async (key: string) => key === 'has_clip' ? !!clip : clip),
        createClip: vi.fn(async (length: number) => {
            if (clip) throw new Error('Slot occupied')
            clip = { raw: { id: `temporary-${++sequence}` }, length }
        }),
        deleteClip: vi.fn(async () => { clip = null }),
    }
    const track = {
        raw: { id: 'track-1' },
        sendCommand: vi.fn(async (_name: string, args: any) => ({ id: `arrangement-${args.start_time}`, length: args.length, time: args.start_time })),
        get: vi.fn(async () => [slot]),
        createMidiClip: vi.fn(async (time: number, length: number) => ({ raw: { id: `native-${time}`, length, time } })),
        duplicateClipToArrangement: vi.fn(async (source: any, time: number) => ({ raw: { id: `arrangement-${time}`, length: source.length, time } })),
    }
    return { track: track as unknown as Track, mock: track, slot, replace: (id: string) => { clip = { raw: { id } } }, current: () => clip }
}

describe('safe arrangement clip creation', () => {
    it.each([[12, 2], [12, 4], [13, 0]])('uses the native API on Live %i.%i even with occupied Session slots', async (major, minor) => {
        getVersion.mockImplementation(async key => key === 'major_version' ? major : minor)
        const { track, mock, slot, current } = makeTrack(true)
        await expect(createArrangementMidiClip(track, 4, 8)).resolves.toHaveProperty('raw.id', 'native-8')
        expect(mock.createMidiClip).toHaveBeenCalledWith(8, 4)
        expect(mock.get).not.toHaveBeenCalled()
        expect(mock.duplicateClipToArrangement).not.toHaveBeenCalled()
        expect(slot.createClip).not.toHaveBeenCalled()
        expect(slot.deleteClip).not.toHaveBeenCalled()
        expect(current()?.raw.id).toBe('original')
    })

    it.each([[11, 3], [12, 0], [12, 1]])('retains staging on Live %i.%i', async (major, minor) => {
        getVersion.mockImplementation(async key => key === 'major_version' ? major : minor)
        const { track, mock, current } = makeTrack()
        await expect(createArrangementMidiClip(track, 4, 8)).resolves.toHaveProperty('raw.id', 'arrangement-8')
        expect(mock.createMidiClip).not.toHaveBeenCalled()
        expect(current()).toBeNull()
    })

    it('propagates native errors without retrying through Session slots, then releases the lock', async () => {
        getVersion.mockImplementation(async key => key === 'major_version' ? 12 : 2)
        const { track, mock } = makeTrack()
        mock.createMidiClip.mockRejectedValueOnce(new Error('Track is frozen'))
        await expect(createArrangementMidiClip(track, 4, 0)).rejects.toThrow('Track is frozen')
        expect(mock.get).not.toHaveBeenCalled()
        await expect(createArrangementMidiClip(track, 8, 16)).resolves.toHaveProperty('raw.id', 'native-16')
    })

    it('serializes native creation on the same track', async () => {
        getVersion.mockImplementation(async key => key === 'major_version' ? 12 : 2)
        const { track, mock } = makeTrack()
        let active = false
        mock.createMidiClip.mockImplementation(async (time, length) => {
            expect(active).toBe(false)
            active = true
            await new Promise(resolve => setTimeout(resolve, 5))
            active = false
            return { raw: { id: `native-${time}`, time, length } }
        })
        const result = await Promise.all([createArrangementMidiClip(track, 4, 0), createArrangementMidiClip(track, 8, 16)])
        expect(result.map(clip => clip.raw)).toEqual([
            { id: 'native-0', time: 0, length: 4 },
            { id: 'native-16', time: 16, length: 8 },
        ])
    })

    it('propagates remote staging failures and releases the track lock', async () => {
        const { track, mock } = makeTrack()
        mock.sendCommand.mockRejectedValueOnce(new Error('No empty Session clip slot'))
        await expect(createArrangementMidiClip(track, 4, 0)).rejects.toThrow('No empty Session clip slot')
        await expect(createArrangementMidiClip(track, 8, 16)).resolves.toHaveProperty('raw.id', 'arrangement-16')
        expect(mock.sendCommand).toHaveBeenLastCalledWith('copilot_create_arrangement_midi_clip', { start_time: 16, length: 8 })
    })

    it('rejects invalid ranges before touching Live', async () => {
        const { track, mock } = makeTrack()
        await expect(createArrangementMidiClip(track, 0, 0)).rejects.toThrow('length must be positive')
        await expect(createArrangementMidiClip(track, 4, -1)).rejects.toThrow('position must be non-negative')
        expect(mock.get).not.toHaveBeenCalled()
    })
})
