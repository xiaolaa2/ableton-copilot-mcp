import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installRemoteScripts } from '../../src/utils/install-scripts.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }) })

function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ableton-install-test-'))
    roots.push(root)
    const source = path.join(root, 'source')
    const target = path.join(root, 'Remote Scripts', 'AbletonJS')
    fs.mkdirSync(path.join(source, 'Namespaces'), { recursive: true })
    fs.mkdirSync(path.join(source, 'static'))
    fs.writeFileSync(path.join(source, 'Namespaces', 'Chain.py'), '# chain')
    fs.writeFileSync(path.join(source, 'static', 'ableton.js'), '// browser client')
    fs.writeFileSync(path.join(source, 'Config.py'), 'WEBSOCKET_PORT = 39031\nPASSWORD = None\n')
    fs.writeFileSync(path.join(source, 'Namespaces', 'Interface.py'), 'class Interface:\n    def dispatch(self, payload, connection):\n        pass\n')
    fs.mkdirSync(target, { recursive: true })
    return { source, target }
}

describe('v5 Remote Script installer', () => {
    it('installs nested Python modules and static files while preserving v5 settings and a backup', () => {
        const { source, target } = fixture()
        const config = 'WEBSOCKET_PORT = 39032\nPASSWORD = "test-password"\n'
        fs.writeFileSync(path.join(target, 'Config.py'), config)
        const backup = installRemoteScripts(source, target)!
        expect(fs.readFileSync(path.join(target, 'Config.py'), 'utf8')).toBe(config)
        expect(fs.readFileSync(path.join(backup, 'Config.py'), 'utf8')).toBe(config)
        expect(fs.existsSync(path.join(target, 'Namespaces', 'Chain.py'))).toBe(true)
        expect(fs.existsSync(path.join(target, 'static', 'ableton.js'))).toBe(true)
    })

    it('retains a legacy backup but uses new WebSocket defaults when upgrading v4', () => {
        const { source, target } = fixture()
        fs.writeFileSync(path.join(target, 'Config.py'), 'UDP_PORT = 9000\n')
        const backup = installRemoteScripts(source, target)!
        expect(fs.readFileSync(path.join(target, 'Config.py'), 'utf8')).toContain('WEBSOCKET_PORT')
        expect(fs.readFileSync(path.join(backup, 'Config.py'), 'utf8')).toContain('UDP_PORT')
    })

    it('keeps the existing script if staging fails', () => {
        const { source, target } = fixture()
        fs.writeFileSync(path.join(target, 'Config.py'), '# original')
        expect(() => installRemoteScripts(path.join(source, 'missing'), target)).toThrow()
        expect(fs.readFileSync(path.join(target, 'Config.py'), 'utf8')).toBe('# original')
    })
    it('installs the conditional MIDI extension into the staged script, leaving the source intact', () => {
        const { source, target } = fixture()
        fs.mkdirSync(path.join(source, 'Namespaces'), { recursive: true })
        const clip = path.join(source, 'Namespaces', 'Clip.py')
        fs.writeFileSync(clip, 'class Clip(Interface):\n    pass\n')
        fs.writeFileSync(path.join(source, 'Namespaces', 'Internal.py'), 'class Internal(Interface):\n    pass\n')
        const extension = path.resolve('remote-script/CopilotMidi.py')
        installRemoteScripts(source, target, extension)
        expect(fs.readFileSync(path.join(target, 'Namespaces', 'Clip.py'), 'utf8')).toContain('class Clip(CopilotMidi, Interface):')
        expect(fs.readFileSync(path.join(target, 'Namespaces', 'CopilotMidi.py'), 'utf8')).toBe(fs.readFileSync(extension, 'utf8'))
        expect(fs.readFileSync(path.join(target, 'Namespaces', 'Internal.py'), 'utf8')).toContain('class Internal(CopilotMidi, Interface):')
        expect(fs.readFileSync(path.join(target, 'Namespaces', 'Interface.py'), 'utf8')).toContain('class Interface(CopilotProject, CopilotUndo):')
        expect(fs.readFileSync(path.join(target, 'Namespaces', 'Interface.py'), 'utf8')).toContain('def _copilot_dispatch(')
        expect(fs.existsSync(path.join(target, 'Namespaces', 'CopilotUndo.py'))).toBe(true)
        expect(fs.readFileSync(clip, 'utf8')).toBe('class Clip(Interface):\n    pass\n')
    })

    it('keeps the installed script when upstream layout cannot safely load the extension', () => {
        const { source, target } = fixture()
        fs.mkdirSync(path.join(source, 'Namespaces'), { recursive: true })
        fs.writeFileSync(path.join(source, 'Namespaces', 'Clip.py'), 'class DifferentClip: pass')
        fs.writeFileSync(path.join(target, 'Config.py'), '# existing')
        expect(() => installRemoteScripts(source, target, path.resolve('remote-script/CopilotMidi.py'))).toThrow('Unsupported ableton-js')
        expect(fs.readFileSync(path.join(target, 'Config.py'), 'utf8')).toBe('# existing')
    })

})
