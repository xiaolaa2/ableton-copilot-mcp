import { beforeEach, describe, expect, it, vi } from 'vitest'

const { handlers, start, options, state } = vi.hoisted(() => ({
    handlers: new Map<string, (...args: any[]) => void>(),
    start: vi.fn(),
    options: vi.fn(),
    state: { connected: false, socketListeners: new Map<string, () => void>() },
}))
vi.mock('ableton-js', () => ({ Ableton: class {
    song = {}
    internal = { sendCommand: vi.fn().mockResolvedValue({ protocol: 2, capabilities: [] }) }
    client = { addEventListener: (event: string, cb: () => void) => state.socketListeners.set(event, cb) }
    constructor(config: any) { options(config) }
    on(event: string, callback: (...args: any[]) => void) { handlers.set(event, callback) }
    isConnected = () => state.connected
    start = start
} }))

import { ensureAbletonConnected, getConnectionOptions, initAbleton } from '../../src/ableton.js'

beforeEach(() => {
    vi.clearAllMocks()
    handlers.clear()
    state.connected = false
    state.socketListeners.clear()
})

describe('v5 connection', () => {
    it('uses local WebSocket defaults and validates custom ports', () => {
        expect(getConnectionOptions({})).toEqual({ host: '127.0.0.1', port: 39031, password: undefined })
        expect(getConnectionOptions({ ABLETON_HOST: 'localhost', ABLETON_PORT: '39032', ABLETON_PASSWORD: 'test' })).toEqual({ host: 'localhost', port: 39032, password: 'test' })
        for (const port of ['0', '-1', '65536', 'NaN', '12.5']) expect(() => getConnectionOptions({ ABLETON_PORT: port })).toThrow('ABLETON_PORT')
    })

    it('starts the reconnecting client and reports connection errors', async () => {
        const logger = { error: vi.fn(), warn: vi.fn() }
        await initAbleton(logger as any)
        expect(start).toHaveBeenCalledOnce()
        expect(options).toHaveBeenCalledWith(expect.objectContaining({ heartbeatInterval: 5000, commandTimeoutMs: 5000 }))
        const error = new Error('connection lost')
        handlers.get('error')!(error)
        expect(logger.error).toHaveBeenCalledWith('Ableton connection error', error)
    })

    it('waits for an in-flight cold-start handshake and fails fast when offline', async () => {
        const logger = { error: vi.fn(), warn: vi.fn() }
        start.mockImplementation(() => new Promise(() => {}))

        // 1. Live running: connect event arrives 20ms after cold start
        void initAbleton(logger as any)
        setTimeout(() => {
            state.connected = true
            handlers.get('connect')!()
        }, 20)
        await expect(ensureAbletonConnected()).resolves.toBe(true)

        // 2. Live closed: initial socket emits close immediately (ECONNREFUSED)
        state.connected = false
        void initAbleton(logger as any)
        setTimeout(() => state.socketListeners.get('close')?.(), 5)
        await expect(ensureAbletonConnected()).resolves.toBe(false)
    })
})
