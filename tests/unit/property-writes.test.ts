import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

vi.mock('../../src/main.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../../src/ableton.js', () => ({ ableton: {} }))

import { modifyObjProps } from '../../src/utils/obj-utils.js'

describe('property writes', () => {
    it('reports failed writes after all pending writes finish', async () => {
        let finish: () => void = () => {}
        let completed = false
        const pending = new Promise<void>(resolve => { finish = resolve })
        const obj = { set: vi.fn((key: string) => key === 'name' ? Promise.reject(new Error('read-only name')) : pending) }
        const operation = modifyObjProps(obj as any, { name: 'New name', mute: true }, z.object({ name: z.string(), mute: z.boolean() }))
        void operation.then(() => { completed = true }, () => { completed = true })
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(completed).toBe(false)
        finish()
        await expect(operation).rejects.toThrow('read-only name')
        expect(obj.set).toHaveBeenCalledTimes(2)
    })

    it('keeps false and zero values, but skips undefined and unknown properties', async () => {
        const obj = { set: vi.fn(async () => undefined) }
        await modifyObjProps(obj as any, { mute: false, volume: 0, name: undefined, unknown: 'x' }, z.object({ mute: z.boolean(), volume: z.number(), name: z.string() }))
        expect(obj.set.mock.calls).toEqual([['mute', false], ['volume', 0]])
    })
})
