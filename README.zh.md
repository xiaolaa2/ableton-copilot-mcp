# ableton-copilot-mcp

<div align="center">
  <img src="https://img.shields.io/badge/Ableton%20Live-11%2F12-9cf" alt="Ableton Live 版本">
  <img src="https://img.shields.io/badge/Node.js-22.16%2B-green" alt="Node.js 版本">
  <img src="https://img.shields.io/badge/TypeScript-5.8.2-blue" alt="TypeScript 版本">
  <img src="https://img.shields.io/badge/License-MIT-yellow" alt="许可证">
</div>

> 一个基于 [ableton-js](https://github.com/leolabs/ableton-js) 搭建的 MCP（Model Context Protocol）服务器，用于与 Ableton Live 的编排视图（Arrangement View）进行实时交互和控制，致力于辅助音乐制作人进行音乐制作。

## 🎯 注意

作为一名音乐制作人，我对使用Ableton来创作音乐有一些理解。其实在创作音乐的时候我们经常会需要解决一些比较繁琐的操作，比如音符属性人性化、合并音符、把一个轨道录制到另外一个音频轨道等，以前我们只能依赖于宿主DAW自己提供的一些功能来进行这些操作，但是现在大模型和MCP出现之后我们有了可以让AI帮我们进行自动化操作的可能性，尽管目前让AI直接生成音符、创作一首完整歌曲仍不太现实，它不能够生成出一个好听的歌曲，但让AI来帮我们进行辅助操作也是一种新的可能。

## 🎥 功能演示
这是一个对midi操作的简单演示视频

https://github.com/user-attachments/assets/0c83be0b-7dac-4519-b617-04bb28c9927e

## 🚀 功能特性

### 🎵 歌曲控制（Song）
- 获取歌曲基本信息（根音、音阶名称、速度、歌曲长度等）
- 获取所有音轨列表
- 创建 MIDI、音频和返送音轨
- 删除、复制音轨

### 🎹 音轨管理（Track）
- 获取音轨中的所有片段
- 在编排视图的轨道中创建空白 MIDI 片段
- 在轨道中根据给出的采样文件路径创建音频片段
- 设置音轨属性（静音、颜色、名称等）
- 复制 MIDI 片段到指定音轨

### 🎼 片段操作（Clip）
- 获取钢琴卷帘视图中的片段
- 获取、添加、删除和替换片段中的音符
- 设置片段属性（名称、颜色等）

### 🎧 音频操作（Audio）
- 支持对轨道内容进行录制

### 📝 状态管理（State）
- 操作历史记录追踪与详细日志
- 支持操作回滚（目前只支持音符操作）
- 浏览和恢复先前状态

### 🔌 设备管理（Device）
- 加载音频效果器、乐器和插件
- 修改设备参数
- 浏览库中可用设备

## 📝 待办事项
- 支持自动化包络的调整
- 支持更多快照类型（轨道属性、设备参数等）

## ⚠️ 注意
- 当AI直接对midi片段操作时可能会导致原有的音符丢失，无法使用ctrl + z 撤销，请谨慎操作，如有需要可以尝试让AI帮您回滚音符操作

## 📥 安装

### 必备条件 
- **Node.js** 环境：确保已安装 Node.js（要求 v22.16+），并可正常使用 `npx` 命令
  > 🔗 下载链接：[Node.js 官网](https://nodejs.org/)

### 安装步骤

#### 1. 安装 AbletonJS MIDI Remote Scripts

选择以下**三种方式之一**安装 MIDI Remote Scripts：

- **方式一：命令行一键安装（推荐）**  
  ```bash
  npx @xiaolaa2/ableton-copilot-mcp --install-scripts
  # 或使用简短形式
  npx @xiaolaa2/ableton-copilot-mcp -is
  ```

- **方式二：工具辅助安装**  
  1. 先启动 ableton-copilot-mcp（见下方使用方法）
  2. 让 AI 助手或手动调用 MCP 工具 `init_ableton_js` 完成自动安装
   
- **方式三：手动安装**  
  1. 在 Ableton 用户库中创建 "Remote Scripts" 文件夹：
     - Windows: `C:\Users\[用户名]\Documents\Ableton\User Library\Remote Scripts`
     - Mac: `/Users/[用户名]/Music/Ableton/User Library/Remote Scripts`
  2. 从 [ableton-js](https://github.com/leolabs/ableton-js) 项目下载 MIDI Remote Scripts
  3. 将下载的 `midi-script` 文件夹复制到上述位置
  4. 将文件夹重命名为 `AbletonJS`

## 🔧 使用方法

### 快速开始

1. **启动 Ableton Live**

2. **启用 AbletonJS 控制界面**
   - 打开 Ableton Live 设置：`Preferences` → `Link/MIDI`
   - 在 `MIDI` 标签页，找到 `Control Surface` 区域
   - 从下拉菜单中选择 `AbletonJS`

   <div align="center">
     <img src="./assets/images/setting.jpg" alt="Ableton Live MIDI Remote Scripts 配置" width="80%" style="border-radius: 8px; box-shadow: 0 4px 8px rgba(0,0,0,0.1);">
     <p><em>图1：Ableton Live 中启用 AbletonJS 控制界面</em></p>
   </div>

3. **连接 MCP 客户端**
   
   以下客户端均可作为 MCP 接入点：
   - [Cursor](https://www.cursor.com)
   - [Cherry Studio](https://github.com/CherryHQ/cherry-studio)
   - Claude Desktop
   - 其它MCP客户端


### 客户端配置

#### Cursor 配置示例

在 Cursor 设置中添加以下配置：

```json
"ableton-js-mcp": {
    "command": "npx",
    "args": [
        "-y",
        "@xiaolaa2/ableton-copilot-mcp"
    ]
}
```

如需使用最新版本：

```json
"ableton-js-mcp": {
    "command": "npx",
    "args": [
        "-y",
        "@xiaolaa2/ableton-copilot-mcp@latest"
    ]
}
```

#### 自定义数据存储路径（可选）

您可以通过环境变量 `BASE_PATH` 指定自定义数据存储位置：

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

> 💡 **提示**：存储路径用于保存日志文件、操作历史和状态快照等数据


## ✅ 兼容性测试

兼容性主要取决于 ableton-js 库的版本支持情况

| Ableton Live 版本 | 测试状态 |
| ----------------- | ------- |
| 12.x              | 上游支持；本轮本机实测待完成 |
| 11.x              | 上游支持；本轮本机实测待完成 |
| 10.x              | ableton-js 5.x 不再支持 |

## 🤝 贡献

欢迎提交问题和贡献代码，请通过 [GitHub Issues](https://github.com/xiaolaa2/ableton-copilot-mcp/issues) 提交问题或建议。

## 📄 许可证

本项目采用 [MIT 许可证](./LICENSE)。

## ⚠️ 免责声明
这是一个第三方集成项目，并非由 Ableton 官方开发。


## 升级到 ableton-js 5.x

当前开发分支使用 `ableton-js@5.0.2`，要求 **Node.js 22.16+** 和 **Ableton Live 11/12**，不再支持 Live 10。必须重新安装本版本附带的 AbletonJS Remote Script：旧版 UDP 脚本无法与新版 WebSocket 客户端通信。源码安装时先执行 `yarn build`、`node bin/cli.js --install-scripts`，再重启 Live 并在 Control Surface 设置中选择 AbletonJS。

安装器会在安装目录旁备份旧脚本。升级已有 v5 脚本时保留 `Config.py` 配置；从 v4 升级时使用新版 WebSocket 默认配置。若 User Library 不在默认位置，可设置绝对路径环境变量 `ABLETON_USER_LIBRARY`。

默认连接地址为 `127.0.0.1:39031`。可在 MCP 客户端中设置 `ABLETON_HOST`、`ABLETON_PORT`、`ABLETON_PASSWORD`；它们必须与 Remote Script 的 `Config.py` 中 `WEBSOCKET_HOST`、`WEBSOCKET_PORT`、`PASSWORD` 对应。

新增轨道列表、定位点创建/删除、Rack Chain 和 Drum Pad 属性读写工具。设备返送链字段为 `return_chains`（数组）。部分写入参数改用字符串枚举：监听状态 `IN/AUTO/OFF`、声像模式 `stereo/stereo_split`、触发模式 `trigger/gate/toggle/repeat`、Warp 模式 `beats/tones/texture/repitch/complex/rex/complex_pro`。完整取值以工具参数 Schema 为准。

Live 12.2+ 通过原生 API 直接创建编排 MIDI 片段，不需要空的 Session 槽位。Live 11 和 Live 12.0–12.1 仍使用空 Session 槽位暂存，不会删除已有片段，临时片段会在复制后清理；这些旧版本全部槽位占用时请先添加空场景。定位点编辑会拒绝重复位置和录音中的操作，并在异常后尝试恢复播放状态。批量音符写入仍不创建撤销快照。

## 开发验证

- `yarn build`：TypeScript 构建。
- `yarn test:run`：单元测试，不依赖运行中的 Live。
- `yarn test:smoke`：构建并验证真实 MCP stdio 启动及未连接 Live 的错误处理。
- `yarn lint`：检查源码和测试。
- `yarn test:integration`：显式连接 Live，运行只读集成测试。
- `ABLETON_EMPTY_SET_TEST=1 yarn test:live`：在空白临时工程中运行写入验收（需要 Core Library 的 505 Core Kit）。
- `yarn test:reconnect`：保持 MCP 运行，手动重启 Live，检查自动恢复连接。

已通过 Live 12.4.6 真机验收；Live 11 尚未实测。录制验收覆盖传输与停止逻辑，不包含实际音频采集。上游部分枚举读取会返回数字字符串，写入仍使用名称，详见验证清单。

本机 Live 验收和发布步骤见 [v5 验证清单](docs/upgrade-v5.md)。
