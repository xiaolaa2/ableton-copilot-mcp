import path from 'path'
import { fileURLToPath } from 'url'
import fs from 'fs'
import os from 'os'
import { createRequire } from 'module'

export interface Logger {
    warn: (message: string) => void;
    debug: (message: string) => void;
    error: (message: string | unknown) => void;
}

export function createConsoleLogger(): Logger {
    return {
        warn: (message) => console.warn(message),
        debug: (message) => console.debug(message),
        error: (message) => console.error(message instanceof Error ? message.message : String(message))
    }
}

/** Stage the complete v5 script, keep a backup, and preserve v5 connection settings. */
export function installRemoteScripts(source: string, target: string, extension?: string): string | undefined {
    const parent = path.dirname(target)
    fs.mkdirSync(parent, { recursive: true })
    const staging = fs.mkdtempSync(path.join(parent, '.AbletonJS-install-'))
    let backup: string | undefined
    try {
        fs.cpSync(source, staging, { recursive: true })
        if (extension) {
            fs.copyFileSync(extension, path.join(staging, 'Namespaces', 'CopilotMidi.py'))
            for (const namespace of ['Clip', 'Internal']) {
                const scriptPath = path.join(staging, 'Namespaces', `${namespace}.py`)
                const original = fs.readFileSync(scriptPath, 'utf8')
                const declaration = `class ${namespace}(Interface):`
                if (!original.includes(declaration)) throw new Error(`Unsupported ableton-js ${namespace} script; cannot install MIDI guard`)
                fs.writeFileSync(scriptPath, original.replace(declaration,
                    `from .CopilotMidi import CopilotMidi\n\n\nclass ${namespace}(CopilotMidi, Interface):`))
            }
        }
        if (extension) {
            fs.copyFileSync(path.join(path.dirname(extension), 'CopilotProject.py'), path.join(staging, 'Namespaces', 'CopilotProject.py'))
            fs.copyFileSync(path.join(path.dirname(extension), 'CopilotUndo.py'), path.join(staging, 'Namespaces', 'CopilotUndo.py'))
            const interfacePath = path.join(staging, 'Namespaces', 'Interface.py')
            const original = fs.readFileSync(interfacePath, 'utf8')
            if (!original.includes('class Interface:') || !original.includes('    def dispatch(self, payload, connection):')) {
                throw new Error('Unsupported ableton-js Interface script; cannot install undo groups')
            }
            fs.writeFileSync(interfacePath, original
                .replace('class Interface:', 'from .CopilotUndo import CopilotUndo\nfrom .CopilotProject import CopilotProject\n\n\nclass Interface(CopilotProject, CopilotUndo):')
                .replace('    def dispatch(self, payload, connection):', '    def _copilot_dispatch(self, payload, connection):'))
        }
        const existingConfig = path.join(target, 'Config.py')
        if (fs.existsSync(existingConfig)) {
            const config = fs.readFileSync(existingConfig, 'utf8')
            // A v4 configuration cannot replace v5's WebSocket configuration.
            if (config.includes('WEBSOCKET_PORT')) fs.writeFileSync(path.join(staging, 'Config.py'), config)
        }
        if (fs.existsSync(target)) {
            backup = `${target}.backup-${Date.now()}`
            fs.renameSync(target, backup)
        }
        try {
            fs.renameSync(staging, target)
        } catch (error) {
            if (backup) fs.renameSync(backup, target)
            throw error
        }
        return backup
    } finally {
        if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true })
    }
}

/**
 * Copy midi-scripts from ableton-js library to Ableton Live's MIDI Remote Scripts folder
 * @param logger Optional logger to use, defaults to console logger
 */
export function installAbletonJsScripts(logger?: Logger) {
    const log = logger || createConsoleLogger()
    // Use createRequire to get the ableton-js module path
    const require = createRequire(import.meta.url)
    let abletonJSPath = ''

    try {
        // Try to resolve the ableton-js module path
        const abletonJsMainPath = require.resolve('ableton-js')
        // Get the directory of node_modules/ableton-js
        const abletonJsDir = path.dirname(abletonJsMainPath)
        // Get the path to the midi-script folder
        abletonJSPath = path.join(abletonJsDir, 'midi-script')

        // Verify the path exists
        if (!fs.existsSync(abletonJSPath)) {
            throw new Error(`ableton-js midi-script folder not found: ${abletonJSPath}`)
        }
    } catch (resolveError) {
        // Fall back to relative path method
        log.warn(`Failed to resolve ableton-js using require.resolve: ${resolveError instanceof Error ? resolveError.message : String(resolveError)}`)
        log.warn('Falling back to relative path method')

        const currentFilePath = fileURLToPath(import.meta.url)
        abletonJSPath = path.join(path.dirname(currentFilePath), '../../node_modules/ableton-js/midi-script')

        if (!fs.existsSync(abletonJSPath)) {
            throw new Error(`ableton-js midi-script folder not found in fallback location: ${abletonJSPath}`)
        }
    }

    let userLibraryPath = process.env.ABLETON_USER_LIBRARY
    if (!userLibraryPath) {
        if (process.platform === 'win32') userLibraryPath = path.join(os.homedir(), 'Documents', 'Ableton', 'User Library')
        else if (process.platform === 'darwin') userLibraryPath = path.join(os.homedir(), 'Music', 'Ableton', 'User Library')
        else throw new Error('Set ABLETON_USER_LIBRARY to install into a custom User Library')
    }
    if (!path.isAbsolute(userLibraryPath)) throw new Error('ABLETON_USER_LIBRARY must be an absolute path')

    const target = path.join(userLibraryPath, 'Remote Scripts', 'AbletonJS')
    const backup = installRemoteScripts(abletonJSPath, target, fileURLToPath(new URL('../../remote-script/CopilotMidi.py', import.meta.url)))
    if (backup) log.debug(`Previous AbletonJS script backed up to ${backup}`)
    log.debug(`AbletonJS v5 scripts installed to ${target}. Restart Live and reselect AbletonJS in Control Surface settings.`)
}
