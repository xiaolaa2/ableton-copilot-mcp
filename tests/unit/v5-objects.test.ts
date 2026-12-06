import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Track } from 'ableton-js/ns/track'

const { client } = vi.hoisted(() => ({ client: { getProp: vi.fn(), sendCommand: vi.fn(), setProp: vi.fn() } }))
vi.mock('../../src/main.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../../src/ableton.js', () => ({ ableton: client }))

import { getAppProperties, getChainById, getChainProps, getDrumPadById, getDrumPadProps, getDeviceById, getDeviceProps,
    getSongViewProps, getTrackProps, modifyChainProp, modifyDrumPadProp } from '../../src/utils/obj-utils.js'
import { ApplicationGettableProps, ClipSettableProp, TrackSettableProp, DeviceGettableProperties } from '../../src/types/zod-types.js'

const rawChain = { id: 'chain', name: 'Kick', color: 0, mute: false, solo: false }
const rawPad = { id: 'pad', name: 'C1', note: 36, mute: false, solo: false }
const rawRack = { id: 'rack', name: 'Drums', type: 'instrument' as const, class_name: 'DrumGroupDevice' }

beforeEach(() => {
    client.sendCommand.mockReset()
    client.getProp.mockReset()
    client.setProp.mockReset().mockResolvedValue(null)
})

describe('ableton-js v5 object adapters', () => {
    it('returns serializable rack chains, return chains and drum pads', async () => {
        client.getProp.mockImplementation(async (_ns, _id, prop) => prop === 'drum_pads' ? [rawPad] : [rawChain])
        const result = await getDeviceProps(getDeviceById('rack'), { chains: true, return_chains: true, drum_pads: true })
        expect(result).toEqual({ chains: [rawChain], return_chains: [rawChain], drum_pads: [rawPad] })
        expect(DeviceGettableProperties.shape).toHaveProperty('return_chains')
        expect(DeviceGettableProperties.shape).not.toHaveProperty('return_chain')
    })

    it('serializes DrumChain instances returned by drum pads', async () => {
        const drumChain = { ...rawChain, is_drum_chain: true, choke_group: 0, in_note: 36, out_note: 60 }
        client.getProp.mockResolvedValue([drumChain])
        const result = await getDrumPadProps(getDrumPadById('pad'), { chains: true })
        expect(result.chains).toEqual([drumChain])
        expect(JSON.stringify(result)).not.toContain('ableton')
    })

    it('serializes RackDevice subclasses on tracks and in chains', async () => {
        client.getProp.mockResolvedValue([rawRack])
        const track = new Track(client as any, { id: 'track', name: '', color: 0, color_index: 0, is_grouped: false, mute: false, solo: false, type: 'midi' })
        expect((await getTrackProps(track, { devices: true })).devices).toEqual([rawRack])
        expect((await getChainProps(getChainById('chain'), { devices: true })).devices).toEqual([rawRack])
    })

    it('reads the v5 ChainMixerDevice and retains null audio controls on MIDI chains', async () => {
        const param = { id: 'activator', name: 'Chain Activator', value: 1, is_quantized: true }
        client.getProp.mockImplementation(async (ns, _id, prop) => {
            if (ns === 'chain') return { id: 'mixer', volume: null }
            if (ns === 'chain-mixer-device') return prop === 'chain_activator' ? param : prop === 'sends' ? [] : null
            if (ns === 'device-parameter') return ({ ...param, min: 0, max: 1, is_enabled: true } as any)[prop]
        })
        const { mixer_device: mixer } = await getChainProps(getChainById('chain'), { mixer_device: true })
        expect(mixer).toMatchObject({ panning: null, volume: null, sends: [], chain_activator: { id: 'activator', value: 1 } })
        expect(JSON.stringify(mixer)).not.toContain('ableton')
    })

    it('propagates failed chain and pad writes', async () => {
        client.sendCommand.mockRejectedValue(new Error('device is unavailable'))
        await expect(modifyChainProp(getChainById('chain'), { mute: true })).rejects.toThrow('device is unavailable')
        await expect(modifyDrumPadProp(getDrumPadById('pad'), { solo: true })).rejects.toThrow('device is unavailable')
    })

    it('accepts v5 string enums and rejects obsolete numeric enum inputs', () => {
        expect(TrackSettableProp.parse({ current_monitoring_state: 'AUTO', mixer_device: { panning_mode: 'stereo_split' } })).toBeDefined()
        expect(ClipSettableProp.parse({ warp_mode: 'beats', launch_mode: 'trigger', launch_quantization: 'q_eighth' })).toBeDefined()
        expect(() => TrackSettableProp.parse({ current_monitoring_state: 1 })).toThrow()
        expect(() => ClipSettableProp.parse({ warp_mode: 0 })).toThrow()
    })

    it('reads all application properties when ApplicationGettableProps schema is supplied and classifies missing detail_clip as ABLETON_ERROR', async () => {
        const appFake = { get: vi.fn(async (k: string) => k === 'version' ? '12.4.16' : 0) }
        const allApp = await getAppProperties(appFake as any, ApplicationGettableProps)
        expect(allApp.version).toBe('12.4.16')
        expect(Object.keys(allApp).length).toBeGreaterThan(3)

        const songFake = { view: { get: vi.fn(async () => null) } }
        await expect(getSongViewProps(songFake as any, { detail_clip: true })).rejects.toMatchObject({ code: 'ABLETON_ERROR' })
    })
})
