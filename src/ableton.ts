import { checkMidiProtocol } from './utils/midi-protocol.js'
import { invalidateMidiRevisions } from './utils/midi-revisions.js'
import { Ableton } from 'ableton-js'
import type { Logger } from './utils/logger.js'

export let ableton: Ableton
let initialHandshake: Promise<boolean> | undefined

export function getConnectionOptions(env: NodeJS.ProcessEnv = process.env) {
    const port = Number(env.ABLETON_PORT || 39031)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('ABLETON_PORT must be an integer between 1 and 65535')
    }
    return {
        host: env.ABLETON_HOST || '127.0.0.1',
        port,
        password: env.ABLETON_PASSWORD || undefined,
    }
}

export function initAbleton(logger: Logger): Promise<void> {
    ableton = new Ableton({
        ...getConnectionOptions(),
        logger,
        heartbeatInterval: 5000,
        commandTimeoutMs: 5000,
    })

    let settleInitial: ((connected: boolean) => void) | undefined
    initialHandshake = new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(Boolean(ableton?.isConnected?.())), 1500)
        timer.unref?.()
        settleInitial = (connected: boolean) => {
            clearTimeout(timer)
            resolve(connected)
        }
    })

    ableton.on('disconnect', () => {
        invalidateMidiRevisions()
        settleInitial?.(false)
    })
    ableton.on('connect', () => {
        invalidateMidiRevisions()
        settleInitial?.(true)
        void checkMidiProtocol((name, args) => ableton.internal.sendCommand(name, args)).then(compatible => {
            if (!compatible) logger.warn('Remote Script capability mismatch: install the bundled AbletonJS script and restart Live. Guarded MIDI and project-edit tools are disabled.')
        })
    })
    ableton.on('error', error => {
        logger.error('Ableton connection error', error)
        settleInitial?.(false)
    })

    // Keep retrying in the background when Live is closed; MCP remains available for script installation.
    const startPromise = Promise.resolve(ableton.start()).catch(error => {
        logger.error('Ableton start failed', error)
        settleInitial?.(false)
    })
    const firstSocket = (ableton as any).client
    if (firstSocket?.addEventListener) {
        firstSocket.addEventListener('close', () => settleInitial?.(false), { once: true })
    } else {
        void startPromise.then(() => settleInitial?.(Boolean(ableton?.isConnected?.())))
    }
    return startPromise
}

export async function ensureAbletonConnected(): Promise<boolean> {
    if (ableton?.isConnected?.()) return true
    if (initialHandshake) {
        await initialHandshake
        initialHandshake = undefined
    }
    return Boolean(ableton?.isConnected?.())
}
