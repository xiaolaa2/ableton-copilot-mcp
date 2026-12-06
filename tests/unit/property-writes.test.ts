import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
vi.mock('../../src/main.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../../src/ableton.js', () => ({ ableton: {} }))
import { modifyObjProps } from '../../src/utils/obj-utils.js'

describe('grouped property writes', () => {
    it('sends same-object changes in one command and propagates partial failures', async () => {
        const obj = { sendCommand: vi.fn().mockRejectedValue(new Error('already applied: name')), set: vi.fn() }
        await expect(modifyObjProps(obj as any, { name: 'New', mute: true }, z.object({ name: z.string(), mute: z.boolean() }))).rejects.toThrow('already applied: name')
        expect(obj.sendCommand).toHaveBeenCalledExactlyOnceWith('copilot_set_properties', { properties: { name: 'New', mute: true } })
        expect(obj.set).not.toHaveBeenCalled()
    })
    it('keeps false and zero, skips undefined/unknown fields and empty writes', async () => {
        const obj = { sendCommand: vi.fn(async () => null) }
        const schema = z.object({ mute: z.boolean(), volume: z.number(), name: z.string() })
        await modifyObjProps(obj as any, { mute: false, volume: 0, name: undefined, unknown: 'x' }, schema)
        expect(obj.sendCommand).toHaveBeenCalledExactlyOnceWith('copilot_set_properties', { properties: { mute: false, volume: 0 } })
        await modifyObjProps(obj as any, { name: undefined }, schema)
        expect(obj.sendCommand).toHaveBeenCalledTimes(1)
    })
})

describe('property read and write outcomes', () => {
    it('only reads value_items for quantized device parameters', async () => {
        const { getDeviceParamterProps } = await import('../../src/utils/obj-utils.js')
        for (const quantized of [false, true]) {
            const parameter = { raw: { id: 'p' },
get: vi.fn(async (key: string) => {
                if (key === 'is_quantized') return quantized
                if (key === 'value_items') { if (!quantized) throw new Error('Only quantized parameters have value items'); return ['Off', 'On'] }
                return 0
            }) }
            const result = await getDeviceParamterProps(parameter as any)
            expect(result).toMatchObject({ id: 'p', is_quantized: quantized })
            expect(result).not.toHaveProperty('errors')
            expect(parameter.get.mock.calls.some(([key]) => key === 'value_items')).toBe(quantized)
        }
    })
    it('preserves partial field failures as structured errors', async () => {
        const result = { status: 'partial', code: 'PROPERTY_WRITE_INCOMPLETE', message: 'failed', applied: 'unknown', applied_fields: ['name'], failed_field: 'mute' }
        const obj = { sendCommand: vi.fn().mockResolvedValue(result) }
        await expect(modifyObjProps(obj as any, { name: 'x' }, z.object({ name: z.string() }))).rejects.toMatchObject({ code: result.code, details: result })
    })
    it('does not silently turn failed reads into empty properties', async () => {
        const { getObjProps } = await import('../../src/utils/obj-utils.js')
        const obj = { get: vi.fn(async (key: string) => { if (key === 'name') return 'Name'; throw new Error('gone') }) }
        expect(await getObjProps(obj as any, { name: true, mute: true })).toMatchObject({ name: 'Name', read_status: 'partial', errors: { mute: 'gone' } })
        await expect(getObjProps(obj as any, { mute: true })).rejects.toMatchObject({ code: 'PROPERTY_READ_FAILED' })
    })
})
