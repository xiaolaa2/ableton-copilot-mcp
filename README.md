# ableton-copilot-mcp

<div align="center">
  <img src="https://img.shields.io/badge/Ableton%20Live-11%2F12-9cf" alt="Ableton Live Version">
  <img src="https://img.shields.io/badge/Node.js-22.16%2B-green" alt="Node.js Version">
  <img src="https://img.shields.io/badge/TypeScript-5.8.2-blue" alt="TypeScript Version">
  <img src="https://img.shields.io/badge/License-MIT-yellow" alt="License">
</div>

> An MCP (Model Context Protocol) server built on [ableton-js](https://github.com/leolabs/ableton-js) for real-time interaction and control with Ableton Live's Arrangement View, dedicated to assisting music producers in their music production.

## 🎯 Note

As a music producer, I have some understanding of using Ableton for music creation. During the creative process, we often need to handle various tedious operations, such as humanizing note properties, merging notes, recording one track to another audio track, etc. Previously, we could only rely on the functions provided by the host DAW for these operations. However, with the emergence of large language models and MCP, we now have the possibility to let AI help us with automation. Although it's still not realistic for AI to directly generate notes or create a complete song (it can't generate a good-sounding song), having AI assist us with auxiliary operations presents a new possibility.

## 🎥 Demo
This is a simple demonstration video of MIDI operations.

https://github.com/user-attachments/assets/8d635c4c-a1f2-44be-93ae-062038d14c71

## 🚀 Features

### 🎵 Song Control
- Get basic song information (root note, scale name, tempo, song length, etc.)
- Get a list of all tracks
- Create MIDI, audio, and return tracks
- Delete and duplicate tracks

### 🎹 Track Management
- Get all clips in a track
- Create empty MIDI clips in the arrangement view tracks
- Create audio clips in tracks based on provided sample file paths
- Set track properties (mute, color, name, arm, solo, etc.)
- Duplicate MIDI clips to specified tracks

### 🎼 Clip Operations
- Get clips in the piano roll view
- Get and manage all notes in a clip
- Add, delete, and replace notes in clips
- Set clip properties (name, color, looping, loop_start, loop_end, etc.)

### 🎧 Audio Operations
- Supports recording track content based on time range

### 🔌 Device Management
- Load audio effects, instruments and plugins
- Modify device parameters
- Browse available devices in the library

### 📝 State Management
- Operation history tracking and detailed logging
- Support for operation rollback (currently only supports note operations)
- Browse and restore previous states

## 📝 To-Do List
- Support automatic envelope adjustment
- Support more snapshot types (track properties, device parameters, etc.)

## ⚠️ Warning
- Direct manipulation of MIDI clips by AI may result in the loss of original notes and cannot be undone with Ctrl + Z. Please operate with caution. If needed, you can ask the AI to help you roll back note operations.
## 📥 Installation

### Prerequisites
- **Node.js** environment: Ensure Node.js is installed (v22.16+ required) and the `npx` command is available
  > 🔗 Download: [Node.js official website](https://nodejs.org/)

### Installation Steps

#### 1. Install AbletonJS MIDI Remote Scripts

Choose **ONE** of the following three methods to install MIDI Remote Scripts:

- **Method 1: One-line installation (Recommended)**  
  ```bash
  npx @xiaolaa2/ableton-copilot-mcp --install-scripts
  # or use the short form
  npx @xiaolaa2/ableton-copilot-mcp -is
  ```

- **Method 2: Tool-assisted installation**  
  1. First, start ableton-copilot-mcp (see Usage section below)
  2. Let AI assistant or manually call the MCP tool `init_ableton_js` to complete the installation automatically
   
- **Method 3: Manual installation**  
  1. Create a folder named "Remote Scripts" in your Ableton User Library:
     - Windows: `C:\Users\[username]\Documents\Ableton\User Library\Remote Scripts`
     - Mac: `/Users/[username]/Music/Ableton/User Library/Remote Scripts`
  2. Download MIDI Remote Scripts from the [ableton-js](https://github.com/leolabs/ableton-js) project
  3. Copy the downloaded `midi-script` folder to the location above
  4. Rename it to `AbletonJS`

## 🔧 Usage

### Quick Start

1. **Launch Ableton Live**

2. **Enable AbletonJS Control Surface**
   - Open Ableton Live Preferences: `Preferences` → `Link/MIDI`
   - In the `MIDI` tab, locate the `Control Surface` section
   - Select `AbletonJS` from the dropdown menu

   <div align="center">
     <img src="./assets/images/setting.jpg" alt="Ableton Live MIDI Remote Scripts Configuration" width="80%" style="border-radius: 8px; box-shadow: 0 4px 8px rgba(0,0,0,0.1);">
     <p><em>Figure 1: Enabling AbletonJS Control Surface in Ableton Live Configuration</em></p>
   </div>

3. **Connect using an MCP client**
   
   The following clients can be used as MCP endpoints:
   - [Cursor](https://www.cursor.com)
   - [Cherry Studio](https://github.com/CherryHQ/cherry-studio)
   - Claude Desktop
   - Other MCP clients

### Client Configuration

#### Cursor Configuration Example

Add the following configuration to your Cursor settings:

```json
"ableton-js-mcp": {
    "command": "npx",
    "args": [
        "-y",
        "@xiaolaa2/ableton-copilot-mcp"
    ]
}
```

For the latest version:

```json
"ableton-js-mcp": {
    "command": "npx",
    "args": [
        "-y",
        "@xiaolaa2/ableton-copilot-mcp@latest"
    ]
}
```

#### Custom Storage Path (Optional)

You can specify a custom data storage location using the `BASE_PATH` environment variable:

```json
"ableton-js-mcp": {
    "command": "npx",
    "args": [
        "-y",
        "@xiaolaa2/ableton-copilot-mcp"
    ],
    "env": {
        "BASE_PATH": "D:\\ableton_copilot_mcp"
    }
}
```

> 💡 **Tip**: The storage path is used to save log files, operation history, and state snapshots

## ✅ Compatibility Testing

Compatibility primarily depends on the version support of the [ableton-js](https://github.com/leolabs/ableton-js) library.

| Ableton Live Version | Test Status |
| -------------------- | ----------- |
| 12.x                 | Supported by upstream; local Live validation pending |
| 11.x                 | Supported by upstream; local Live validation pending |
| 10.x                 | Not supported with ableton-js 5.x |

## 🤝 Contributing

Issues and contributions are welcome. Please submit issues or suggestions through [GitHub Issues](https://github.com/xiaolaa2/ableton-copilot-mcp/issues).

## 📄 License

This project is licensed under the [MIT License](./LICENSE).

## ⚠️ Disclaimer
This is a third-party integration and not made by Ableton.


## Upgrading to ableton-js 5.x

This development branch uses `ableton-js@5.0.2`, Node.js **22.16+**, and Ableton Live **11/12**. Live 10 is no longer supported. Reinstall the bundled AbletonJS Remote Script: the old UDP script cannot communicate with the new WebSocket client. From a source checkout, run `yarn build` and `node bin/cli.js --install-scripts`, then restart Live and select AbletonJS in Control Surface settings.

The installer backs up the existing script beside its installation directory. Existing v5 `Config.py` settings are preserved; v4 installs receive the new WebSocket defaults. Set `ABLETON_USER_LIBRARY` to an absolute path when your User Library is in a custom location.

Connection defaults are `127.0.0.1:39031`. Optional MCP environment variables `ABLETON_HOST`, `ABLETON_PORT`, and `ABLETON_PASSWORD` must match `WEBSOCKET_HOST`, `WEBSOCKET_PORT`, and `PASSWORD` in the Remote Script's `Config.py`.

New tools include `get_all_tracks`, cue point creation/deletion, and Rack Chain / Drum Pad property reads and writes. Rack returns use `return_chains` (an array). Some write parameters now use string enums: monitoring `IN/AUTO/OFF`, panning `stereo/stereo_split`, launch mode `trigger/gate/toggle/repeat`, and warp mode `beats/tones/texture/repitch/complex/rex/complex_pro`. See the advertised tool schemas for valid values.

On Live 12.2+, arrangement MIDI clips are created directly with the native API, without requiring an empty Session slot. Live 11 and Live 12.0–12.1 use an empty Session slot temporarily, preserve existing clips, and clean up the staging clip. On these older versions, add an empty scene if all slots are occupied. Cue edits reject duplicate positions and recording sessions, and restore playback after errors. Batch note writes still do not create undo snapshots.

## Development checks

- `yarn build`: compile TypeScript.
- `yarn test:run`: unit tests; no running Live required.
- `yarn test:smoke`: build and test real MCP stdio startup with Live disconnected.
- `yarn lint`: lint source and tests.
- `yarn test:integration`: explicitly connect to Live for the read-only integration tests.
- `ABLETON_EMPTY_SET_TEST=1 yarn test:live`: run write acceptance in an empty disposable Set (Core Library 505 Core Kit required).
- `yarn test:reconnect`: check recovery while you restart Live.

Live 12.4.6 acceptance passed; Live 11 remains unverified on hardware. See the [validation record](docs/upgrade-v5.md) for scope and upstream enum-read differences.

See [v5 validation and release checklist](docs/upgrade-v5.md) for remaining Live testing and release steps.
