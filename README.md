# ableton-copilot-mcp

<div align="center">
  <img src="https://img.shields.io/badge/Ableton%20Live-11%2F12-9cf" alt="Ableton Live Version">
  <img src="https://img.shields.io/badge/Node.js-22.16%2B-green" alt="Node.js Version">
  <img src="https://img.shields.io/badge/TypeScript-5.8-blue" alt="TypeScript Version">
  <img src="https://img.shields.io/badge/License-MIT-yellow" alt="License">
</div>

> An MCP (Model Context Protocol) server built on [ableton-js](https://github.com/leolabs/ableton-js) for real-time interaction and control with Ableton Live, dedicated to assisting music producers in arrangement, editing, and mixing workflows.

> **Upgrade & Protocol Notice**
> - Requires **Node.js 22.16+**, **Ableton Live 11/12** (**Live 11.1+** for MIDI note editing), and the **bundled AbletonJS Remote Script** (install via `--install-scripts` or `init_ableton_js`, then restart Live). Stock upstream `ableton-js` scripts alone are rejected.
> - **Guarded MIDI edits** require `expected_rev` from `get_clip_notes` / `read_notes_from_clips` ([MIDI concurrency protocol](docs/midi-concurrency.md)).
> - **Structural project edits** (creating/duplicating/deleting tracks or clips, loading/deleting devices) require `expected_project_rev` from `get_project_state` ([project reliability & API migration](docs/project-reliability.md)).

[中文文档](./README.zh.md)

## 🎯 Background

During music production in Ableton Live, producers frequently deal with repetitive technical tasks—humanizing note properties, restructuring sections, batch-configuring tracks and sends, inspecting device chains, or bouncing stems. With large language models and MCP, AI assistants can automate these workflows safely alongside manual DAW editing.

## 🎥 Demo

A quick demonstration of AI-assisted MIDI operations:

https://github.com/user-attachments/assets/8d635c4c-a1f2-44be-93ae-062038d14c71

## 🚀 Features

### 🎵 Song & Transport Control
- Read and update song properties (tempo, time signature, root note, scale, groove amount, loop range, etc.)
- Read structural state tokens (`get_project_state`) and fault-tolerant track maps (`get_all_tracks`)
- Create, duplicate, and delete MIDI, audio, and return tracks by track ID
- Create and delete arrangement locators / cue points (`create_cue_point`, `delete_cue_point`) with duplicate protection and transport restoration

### 🎹 Track & Mixer Management
- One-call track summary (`get_track_overview`) including devices and sorted arrangement clips with note counts
- Create MIDI clips (`create_midi_clip`, `create_clips_batch`)—directly in Arrangement on Live 12.2+, or via safe Session staging on Live 11 / 12.0–12.1
- Create audio clips from local sample files (`create_audio_clip`) and duplicate clips to arrangement (`duplicate_clip_to_track`)
- Batch-modify track and mixer properties (`set_tracks_property`) and manage return sends (`get_track_sends`, `set_track_send`)

### 🎼 Conditional MIDI & Clip Operations
- Full, range-scoped, and compact incremental delta reads (`get_clip_notes` with `since_rev`, `read_notes_from_clips`)
- Optimistic-concurrency MIDI writes (`add_notes_to_clip`, `modify_clip_notes` sparse patches, `remove_clip_notes`, `remove_notes_by_ids`, `replace_clip_notes`, `write_notes_to_clips`)
- Clip transformations (`crop_clip`, `duplicate_clip_loop`, `duplicate_clip_region`), guarded clip deletion (`delete_clip`), and batch clip property updates (`set_clips_property`)

### 🔌 Browser, Devices, Racks & Drum Pads
- Paginated, folder-local browser navigation and search (`list_resources`) for instruments, effects, plugins (VST/VST3/AU), drums, sounds, and samples
- Target-verified device loading (`load_device`) and owner-verified device deletion (`delete_device`)
- Inspect and modify device parameters (`get_device_properties`, `modify_device_parameter_value`)
- Inspect and control Instrument/Effect Rack chains and Drum Rack pads (`get_chain_properties`, `set_chain_property`, `get_drum_pad_properties`, `set_drum_pad_property`)

### 🎧 Audio Recording
- Timed range recording (`record_by_time_range`) respecting count-in, manual-stop cleanup, and start-marker/loop restoration

### 📝 Native Undo, Selective Rollback & Idempotency
- **Native Live Undo/Redo** (`Cmd+Z` / `Ctrl+Z`): multi-step MIDI replacements, clip staging, and per-object parameter writes are grouped into single native Undo steps ([undo coverage & exceptions](docs/project-reliability.md#native-live-undoredo--known-api-boundaries))
- **Selective history rollback** (`rollback_by_history_id`): reverses only the notes/fields changed by a recorded MIDI operation while preserving non-conflicting user edits
- **Idempotent retries**: optional `operation_id` receipts prevent duplicate mutations after lost replies

## 📥 Installation

### Prerequisites
- **Ableton Live 11 or 12** (**Live 11.1+** required for guarded MIDI note read/write; Live 10 is not supported)
- **Node.js 22.16+** (`npx` available) — [Download Node.js](https://nodejs.org/)

### 1. Install the Bundled AbletonJS Remote Script

This server bundles upstream `ableton-js@5.0.2` together with custom Remote Script extensions (`CopilotMidi.py`, `CopilotProject.py`, `CopilotUndo.py`). **Do not install stock `ableton-js` scripts manually from upstream**—guarded MIDI and project write tools require the bundled extensions and verify capabilities on connect.

Choose **one** of the following installation methods:

- **Method 1: CLI one-line installation (Recommended)**
  ```bash
  npx -y @xiaolaa2/ableton-copilot-mcp@latest --install-scripts
  # or short flag:
  npx -y @xiaolaa2/ableton-copilot-mcp@latest -is
  ```
  *(From a local source checkout, run `npm run build && node bin/cli.js --install-scripts`.)*

- **Method 2: MCP tool-assisted installation**
  1. Configure and start `ableton-copilot-mcp` in your MCP client (see below).
  2. Ask your AI assistant (or manually invoke) the `init_ableton_js` MCP tool, then restart Ableton Live.

> **Installer notes**
> - Any existing `AbletonJS` Remote Script is automatically backed up beside the target folder as `AbletonJS.backup-<timestamp>`.
> - Existing v5 `Config.py` settings (`WEBSOCKET_PORT`, etc.) are preserved; upgrades from v4 receive WebSocket defaults.
> - If your Ableton User Library is in a non-default location, set `ABLETON_USER_LIBRARY` to its absolute path before running the installer.

### 2. Enable AbletonJS in Ableton Live

1. Launch (or **restart**) Ableton Live after installing the scripts.
2. Open `Preferences` / `Settings` → `Link, Tempo & MIDI`.
3. Under `Control Surface`, select **`AbletonJS`**.

<div align="center">
  <img src="./assets/images/setting.jpg" alt="Ableton Live MIDI Remote Scripts Configuration" width="80%" style="border-radius: 8px; box-shadow: 0 4px 8px rgba(0,0,0,0.1);">
  <p><em>Figure 1: Enabling the AbletonJS Control Surface in Ableton Live</em></p>
</div>

## 🔧 Client Configuration

Works with any MCP-compatible client (Cursor, Claude Desktop, Cherry Studio, Windsurf, etc.).

### Standard Configuration

```json
{
  "mcpServers": {
    "ableton-copilot-mcp": {
      "command": "npx",
      "args": [
        "-y",
        "@xiaolaa2/ableton-copilot-mcp@latest"
      ]
    }
  }
}
```

### Environment Variables (Optional)

| Variable | Default | Description |
| -------- | ------- | ----------- |
| `BASE_PATH` | `~/.ableton-copilot-mcp` | Directory for logs, SQLite operation history, and note snapshots |
| `ABLETON_HOST` | `127.0.0.1` | WebSocket host (must match `WEBSOCKET_HOST` in `Config.py`) |
| `ABLETON_PORT` | `39031` | WebSocket port (must match `WEBSOCKET_PORT` in `Config.py`) |
| `ABLETON_PASSWORD` | *(unset)* | Optional WebSocket password (must match `PASSWORD` in `Config.py`) |
| `ABLETON_USER_LIBRARY` | OS default User Library | Custom absolute path to Ableton `User Library` for `--install-scripts` |

Example with custom storage and connection settings:

```json
{
  "mcpServers": {
    "ableton-copilot-mcp": {
      "command": "npx",
      "args": [
        "-y",
        "@xiaolaa2/ableton-copilot-mcp@latest"
      ],
      "env": {
        "BASE_PATH": "/Users/producer/.ableton-copilot",
        "ABLETON_HOST": "127.0.0.1",
        "ABLETON_PORT": "39031"
      }
    }
  }
}
```

## 🛡️ Concurrency, Reliability & Migration Notes

- **Upgrading from 0.9.x (`ableton-js` 4.x)**: The transport moved from UDP to WebSockets (`ableton-js@5.0.2`). Reinstall scripts and restart Live. Several write schemas now use v5 string enums: monitoring (`IN` / `AUTO` / `OFF`), panning (`stereo` / `stereo_split`), clip launch mode (`trigger` / `gate` / `toggle` / `repeat`), and warp mode (`beats` / `tones` / `texture` / `repitch` / `complex` / `rex` / `complex_pro`). Rack return chains are exposed as `return_chains`.
- **Conditional MIDI protocol v2**: Every MIDI write, clip transformation, MIDI clip property edit, MIDI clip deletion, and history rollback checks a short revision token (`expected_rev`) synchronously inside Live's command tick. Stale edits fail closed with `MIDI_STATE_CONFLICT`. Delta reads (`since_rev`) and selective undo records are bounded in-memory caches (up to 30 minutes). See [docs/midi-concurrency.md](docs/midi-concurrency.md).
- **Project structure guard**: Track/device deletion uses live object IDs (`track_id`, `device_id`) rather than positional indices, `load_device` requires an explicit `track_id` and verifies newly added devices, and all structural edits require `expected_project_rev` from `get_project_state`. Partial failures in property reads and batches are reported explicitly per field/entry. See [docs/project-reliability.md](docs/project-reliability.md).
- **Native Undo exceptions**: Live's native Undo restores grouped MIDI, mixer, send, parameter, and structural edits, but Live's Python API does not undo **track names**, **track/Chain/Drum Pad `solo`**, or **arm/view** states. Tools modifying those fields return an `undo_excluded` array so clients know what must be reset explicitly. See [docs/project-reliability.md](docs/project-reliability.md#non-undoable-live-api-exceptions-undo_excluded).

## ✅ Compatibility

| Ableton Live Version | Status |
| -------------------- | ------ |
| **Live 12.x** | **Verified** on macOS (Live 12.4.6 & 12.4.16). Uses native Arrangement MIDI clip creation on 12.2+, and safe Session-slot staging on 12.0–12.1. |
| **Live 11.x** | **Supported** (`ableton-js` 5.x). Guarded MIDI note read/write requires **Live 11.1+** (`get_all_notes_extended`); Live 11.0 supports non-MIDI tools only. Hardware validation on Live 11 pending. |
| **Live 10.x** | **Not supported** (`ableton-js` 5.x dropped Python 2 support). |

## 🧪 Development

```bash
npm run build       # Compile TypeScript
npm run test:run    # Run unit tests
npm run test:smoke  # MCP stdio smoke test
npm run lint        # ESLint check
```

## 🗺️ Roadmap

- Support automation envelope reading and editing
- Support MPE per-note expression editing

## 🤝 Contributing

Issues and pull requests are welcome via [GitHub Issues](https://github.com/xiaolaa2/ableton-copilot-mcp/issues).

## 📄 License

Licensed under the [MIT License](./LICENSE).

## ⚠️ Disclaimer

This is an independent third-party integration and is not affiliated with or endorsed by Ableton.
