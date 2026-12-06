# ableton-copilot-mcp

<div align="center">
  <img src="https://img.shields.io/badge/Ableton%20Live-11%2F12-9cf" alt="Ableton Live 版本">
  <img src="https://img.shields.io/badge/Node.js-22.16%2B-green" alt="Node.js 版本">
  <img src="https://img.shields.io/badge/TypeScript-5.8-blue" alt="TypeScript 版本">
  <img src="https://img.shields.io/badge/License-MIT-yellow" alt="许可证">
</div>

> 一个基于 [ableton-js](https://github.com/leolabs/ableton-js) 构建的 MCP（Model Context Protocol）服务器，用于与 Ableton Live 进行实时交互与编排控制，辅助音乐制作人高效完成编曲、编辑与混音工作流。

> **升级与协议重要说明**
> - 运行要求 **Node.js 22.16+**、**Ableton Live 11/12**（MIDI 音符读写需 **Live 11.1+**），以及**本项目附带的 AbletonJS Remote Script 扩展**（请通过 `--install-scripts` 或 `init_ableton_js` 安装并重启 Live；仅安装上游原版 `ableton-js` 脚本将被拒绝执行写操作）。
> - **受保护的 MIDI 编辑**必须传入从 `get_clip_notes` / `read_notes_from_clips` 获取的 `expected_rev`（详见 [MIDI 并发协议](docs/midi-concurrency.md)）。
> - **工程结构变更**（创建/复制/删除轨道或片段、加载/删除设备）必须传入从 `get_project_state` 获取的 `expected_project_rev`（详见 [工程可靠性与 API 迁移说明](docs/project-reliability.md)）。

[English Documentation](./README.md)

## 🎯 项目背景

在使用 Ableton Live 创作音乐时，制作人经常需要处理大量繁琐的技术性操作：例如音符人性化微调、段落结构整理、批量设置轨道与返送电平、排查嵌套机架设备链，或是按区间内录音频轨道。借助大语言模型与 MCP 协议，AI 可以在不破坏你手动编辑状态的前提下安全地协助完成这些自动化工作。

## 🎥 功能演示

AI 辅助 MIDI 操作演示视频：

https://github.com/user-attachments/assets/0c83be0b-7dac-4519-b617-04bb28c9927e

## 🚀 功能特性

### 🎵 歌曲与走带控制（Song）
- 读取与修改歌曲全局属性（速度、拍号、根音、音阶、Groove 强度、循环区间等）
- 获取工程结构版本令牌（`get_project_state`）与容错轨道映射列表（`get_all_tracks`）
- 创建 MIDI、音频与返送轨道，并按轨道 ID 安全复制或删除轨道
- 创建与删除编排视图定位点（`create_cue_point`、`delete_cue_point`），自带重复定位点保护与播放头状态恢复

### 🎹 音轨与混音台管理（Track）
- 单次调用获取轨道全景概览（`get_track_overview`），包含挂载设备与按时间排序的片段及音符数
- 在编排视图创建空白 MIDI 片段（`create_midi_clip`、`create_clips_batch`）：Live 12.2+ 直接调用原生 API，Live 11 / 12.0–12.1 自动通过空闲 Session 槽位安全暂存并清理
- 根据本地采样路径创建音频片段（`create_audio_clip`），以及跨位置复制片段（`duplicate_clip_to_track`）
- 批量设置轨道及混音台属性（`set_tracks_property`），读写返送轨发送量（`get_track_sends`、`set_track_send`）

### 🎼 条件式 MIDI 与片段操作（Clip）
- 支持全量读取、区间读取以及紧凑增量差异读取（`get_clip_notes` 配合 `since_rev`、`read_notes_from_clips`）
- 基于乐观锁并发保护的音符写入（`add_notes_to_clip`、`modify_clip_notes` 稀疏字段补丁、`remove_clip_notes`、`remove_notes_by_ids`、`replace_clip_notes`、`write_notes_to_clips`）
- 片段裁剪与循环复制（`crop_clip`、`duplicate_clip_loop`、`duplicate_clip_region`）、受版本保护的片段删除（`delete_clip`）及批量片段属性更新（`set_clips_property`）

### 🔌 资源浏览器、设备、机架与鼓垫（Browser & Device）
- 支持分页与单层目录过滤的资源浏览与搜索（`list_resources`），涵盖音频效果器、乐器、第三方插件（VST/VST3/AU）、鼓组、音色与采样
- 显式指定目标轨道并校验加载结果的设备加载（`load_device`），以及校验归属关系的设备删除（`delete_device`）
- 读取与修改设备参数（`get_device_properties`、`modify_device_parameter_value`）
- 读写乐器/效果器机架链（Rack Chain）与鼓机架鼓垫（Drum Rack Pad）属性及混音状态（`get_chain_properties`、`set_chain_property`、`get_drum_pad_properties`、`set_drum_pad_property`）

### 🎧 音频录制（Audio）
- 按时间区间自动开启并停止录音（`record_by_time_range`），支持预备拍等待、手动停止收尾以及起始标记/循环状态恢复

### 📝 原生撤销、局部回滚与幂等保护（Undo & State）
- **Live 原生 Undo/Redo 集成**（`Cmd+Z` / `Ctrl+Z`）：多步音符替换、旧版片段暂存复制、单对象多参数修改自动合并为单步原生撤销（详见 [原生撤销范围与例外](docs/project-reliability.md#native-live-undoredo--known-api-boundaries)）
- **选择性历史回滚**（`rollback_by_history_id`）：仅逆向撤销指定历史记录增删改的音符与字段，保留用户后续无冲突的编辑
- **幂等重试回执**：支持可选 `operation_id`，在回复丢失重试时返回历史回执而不会重复写入

## 📥 安装指南

### 必备条件
- **Ableton Live 11 或 12**（受保护的 MIDI 音符读写需 **Live 11.1+**；不再支持 Live 10）
- **Node.js 22.16+**（确保 `npx` 命令可用）— [前往 Node.js 官网下载](https://nodejs.org/)

### 1. 安装附带的 AbletonJS Remote Script

本项目基于 `ableton-js@5.0.2` 并内置了自定义 Python 扩展（`CopilotMidi.py`、`CopilotProject.py`、`CopilotUndo.py`）。**请勿直接从上游 `ableton-js` 仓库手动下载原版脚本**——连接时会自动校验协议能力，缺少扩展时受保护的 MIDI 与工程编辑工具将拒绝执行。

请选择以下**任一方式**完成脚本安装：

- **方式一：命令行一键安装（推荐）**
  ```bash
  npx -y @xiaolaa2/ableton-copilot-mcp@latest --install-scripts
  # 或使用简写参数：
  npx -y @xiaolaa2/ableton-copilot-mcp@latest -is
  ```
  *（若使用本地源码仓库，请执行 `npm run build && node bin/cli.js --install-scripts`。）*

- **方式二：MCP 工具辅助安装**
  1. 先在 MCP 客户端中配置并启动 `ableton-copilot-mcp`（见下方配置说明）。
  2. 让 AI 助手或手动调用 MCP 工具 `init_ableton_js` 完成安装，随后重启 Ableton Live。

> **安装器说明**
> - 若已存在旧版 `AbletonJS` 脚本，安装器会自动在同级目录备份为 `AbletonJS.backup-<时间戳>`。
> - 从已有 v5 脚本升级时会保留原 `Config.py` 配置；从 v4 升级时会切换为新版 WebSocket 默认配置。
> - 若 Ableton `User Library` 不在系统默认位置，可在安装前设置绝对路径环境变量 `ABLETON_USER_LIBRARY`。

### 2. 在 Ableton Live 中启用控制界面

1. 安装或升级脚本后，启动（或**重启**）Ableton Live。
2. 打开设置：`Preferences` / `Settings` → `Link, Tempo & MIDI`。
3. 在 `Control Surface` 下拉菜单中选择 **`AbletonJS`**。

<div align="center">
  <img src="./assets/images/setting.jpg" alt="Ableton Live MIDI Remote Scripts 配置" width="80%" style="border-radius: 8px; box-shadow: 0 4px 8px rgba(0,0,0,0.1);">
  <p><em>图 1：在 Ableton Live 中启用 AbletonJS 控制界面</em></p>
</div>

## 🔧 客户端配置

支持接入 Cursor、Claude Desktop、Cherry Studio、Windsurf 等任意兼容 MCP 的客户端。

### 标准配置示例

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

### 可选环境变量

| 变量名 | 默认值 | 说明 |
| ------ | ------ | ---- |
| `BASE_PATH` | `~/.ableton-copilot-mcp` | 日志文件、SQLite 操作历史与音符快照存储目录 |
| `ABLETON_HOST` | `127.0.0.1` | WebSocket 主机地址（需与脚本 `Config.py` 中 `WEBSOCKET_HOST` 一致） |
| `ABLETON_PORT` | `39031` | WebSocket 端口（需与脚本 `Config.py` 中 `WEBSOCKET_PORT` 一致） |
| `ABLETON_PASSWORD` | *（未设置）* | WebSocket 连接密码（需与脚本 `Config.py` 中 `PASSWORD` 一致） |
| `ABLETON_USER_LIBRARY` | 系统默认用户库路径 | 自定义 Ableton `User Library` 绝对路径（供 `--install-scripts` 使用） |

自定义存储路径与连接配置示例：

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

## 🛡️ 并发安全、可靠性与升级迁移说明

- **从 0.9.x（`ableton-js` 4.x）升级**：底层传输已由 UDP 升级为 WebSocket（`ableton-js@5.0.2`），升级后必须重装脚本并重启 Live。部分写入参数现采用字符串枚举：监听状态 `IN` / `AUTO` / `OFF`、声像模式 `stereo` / `stereo_split`、触发模式 `trigger` / `gate` / `toggle` / `repeat`、Warp 模式 `beats` / `tones` / `texture` / `repitch` / `complex` / `rex` / `complex_pro`；机架返送链字段为 `return_chains`（数组）。
- **条件式 MIDI 协议 v2**：所有 MIDI 写入、变换、MIDI 片段属性修改、片段删除与历史回滚都会在 Live 单次命令 tick 内校验版本令牌 `expected_rev`；发生外部修改时拒绝覆盖并返回 `MIDI_STATE_CONFLICT`。增量读取（`since_rev`）与选择性撤销记录采用最多保留 30 分钟的有界内存缓存，重启后需重新读取。详见 [MIDI 并发协议](docs/midi-concurrency.md)。
- **工程结构乐观锁**：删除/复制轨道与删除设备均改用对象 ID（`track_id`、`device_id`）替代易漂移的序号，`load_device` 强制显式传入 `track_id` 并校验新挂载设备，所有结构变更均需传入 `expected_project_rev`。属性读取与批量写入会按字段/条目明确返回 `partial` 部分失败详情。详见 [工程可靠性与 API 迁移说明](docs/project-reliability.md)。
- **Live 原生撤销例外**：MIDI 编辑、混音器、发送量、设备参数及结构变更均已接入原生 Undo，但 Live Python API 修改**轨道名称**、**轨道/Chain/Drum Pad 的 `solo`** 以及**录音预备/视图折叠状态**无法被原生 Undo 恢复；相关工具会在返回结果中附带 `undo_excluded` 提示。详见 [原生撤销说明](docs/project-reliability.md#non-undoable-live-api-exceptions-undo_excluded)。

## ✅ 兼容性状态

| Ableton Live 版本 | 支持与测试状态 |
| ----------------- | -------------- |
| **Live 12.x** | **已真机验证**（macOS Live 12.4.6 / 12.4.16）。Live 12.2+ 使用原生编排 MIDI 创建 API；12.0–12.1 使用安全的 Session 槽位暂存机制。 |
| **Live 11.x** | **协议支持**（基于 `ableton-js` 5.x）。受保护的 MIDI 音符读写需要 **Live 11.1+**（依赖 `get_all_notes_extended`），Live 11.0 仅可使用非 MIDI 工具；Live 11 硬件实测待补充。 |
| **Live 10.x** | **不再支持**（`ableton-js` 5.x 已移除 Python 2 支持）。 |

## 🧪 本地开发

```bash
npm run build       # 编译 TypeScript
npm run test:run    # 运行单元测试
npm run test:smoke  # MCP stdio 冒烟测试
npm run lint        # ESLint 代码检查
```

## 🗺️ 后续规划

- 支持自动化包络（Automation Envelope）的读取与调整
- 支持 MPE 单音符表情曲线编辑

## 🤝 贡献

欢迎通过 [GitHub Issues](https://github.com/xiaolaa2/ableton-copilot-mcp/issues) 提交问题反馈、改进建议或 Pull Request。

## 📄 许可证

本项目采用 [MIT 许可证](./LICENSE)。

## ⚠️ 免责声明

本项目为独立第三方集成工具，与 Ableton 官方无隶属或背书关系。
