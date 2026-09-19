import { Ableton } from 'ableton-js'
import type { Logger } from './utils/logger.js'

export let ableton: Ableton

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

export async function initAbleton(logger: Logger) {
    ableton = new Ableton({
        ...getConnectionOptions(),
        logger,
        heartbeatInterval: 5000,
        commandTimeoutMs: 5000,
    })

    ableton.on('error', error => logger.error('Ableton connection error', error))

    // Keep retrying when Live is closed; MCP remains available for script installation.
    await ableton.start()
}
