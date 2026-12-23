<div align="center">

# ccish

**把 Claude Code 的手感，带给你正在用的 agent CLI。**

在终端里用 Claude Code 的界面使用 Google Antigravity CLI 或 OpenAI Codex CLI：同样的对话记录，同样的 diff，同样的权限确认，同样的按键。

[![npm](https://img.shields.io/npm/v/ccish?color=d97757&label=npm)](https://www.npmjs.com/package/ccish)
[![CI](https://img.shields.io/github/actions/workflow/status/JasonWu1111/ccish/ci.yml?branch=main&label=CI)](https://github.com/JasonWu1111/ccish/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](#环境要求)

[English](README.md) · 简体中文

<img src="docs/assets/after-ccish.gif" alt="ccish 运行 Antigravity CLI：读代码、以 diff 修改 src/todo.js、运行测试" width="880">

</div>

## 为什么做这个

我喜欢 Google Antigravity CLI 背后的 agent 和模型，但一直用不惯它的终端界面：在 Claude Code 里待久了，工具调用怎么显示、diff 放在哪、哪个键做什么，处处都有点不一样。

所以 ccish 保留 agent，只换掉界面。它通过 `agy` 的结构化接口（[Agent Client Protocol](https://agentclientprotocol.com)）启动它，再按 Claude Code 的样子渲染整个会话。agent、模型、权限规则都不变，变的只是你看到的终端。Codex CLI 也是同样的方式，通过 Codex 自己的结构化接口 `codex app-server` 接入。

## 前后对比

同一个任务，同一句提示词：*"The tests fail. Find the bug in src/todo.js, fix it, and run the tests again."*

<table>
  <tr>
    <th width="50%">之前：<code>agy</code></th>
    <th width="50%">之后：<code>ccish agy</code></th>
  </tr>
  <tr>
    <td><a href="docs/assets/before-agy.gif"><img src="docs/assets/before-agy.gif" alt="Antigravity CLI 自己的界面修复这个 bug"></a></td>
    <td><a href="docs/assets/after-ccish.gif"><img src="docs/assets/after-ccish.gif" alt="同一个会话在 ccish 中"></a></td>
  </tr>
</table>

## 亮点

- **和 Claude Code 一样，精确到列。** 欢迎区、`⏺` 工具调用、折叠的读取摘要、行内 diff、折叠的命令输出、任务清单、`✻` 状态行和回合结束行，都遵循一份逐个元素实测 Claude Code 得到的[界面规范](docs/style-spec.md)。
- **熟悉的权限确认。** 修改文件时带 diff 询问，执行命令时说明要运行什么；数字键或方向键选择，Esc 拒绝。不会替你自动批准任何操作。
- **同样的按键。** `/` 打开命令菜单，`@` 引用文件，`!` 运行 shell 命令，Ctrl+R 搜索历史，Shift+Tab 切换模式，Ctrl+O 展开，Esc 中断，连按两次 Ctrl+C 退出。
- **内置命令**：`/model`、`/effort`、`/clear`、`/resume`、`/rename`、`/add-dir`、`/copy`、`/diff`、`/tasks`、`/context`、`/help`。
- **会话**：可搜索的 `--resume` 会话列表、`--continue`、在 agent 自己的记录中改名的 `/rename`，退出时提示恢复命令。
- **融入你的终端**：tab 标题像 Claude Code 一样跟随会话；iTerm2 与 Ghostty 中的桌面通知；Warp 中的状态事件；终端支持 kitty 键盘协议时，Shift/Option+Enter 换行。
- **agent 自己的命令照样能用。** 只是查看信息的命令（如 agy 的 `/usage`）原地显示结果；其余命令在备用屏幕上打开 agy 自己的界面，退出后回到同一个会话。
- **不碰你的 agent。** ccish 使用你本机已安装并登录的 agent。不需要 API key，不接触登录凭证，没有遥测。

### 带 diff 的权限确认

<img src="docs/assets/permissions.gif" alt="ccish 中修改与命令的权限确认" width="880">

### 命令菜单、@ 引用与 shell 模式

<img src="docs/assets/commands.gif" alt="斜杠命令菜单、模型选择、文件引用与 shell 模式" width="880">

## 快速上手

```sh
npm install -g ccish
ccish agy      # 或：ccish codex
```

想继续敲 `agy`？加一个别名：`alias agy='ccish agy'`。ccish 自己启动的仍是真正的 `agy`。`codex` 同理。

### 环境要求

- Node.js 22 或更高版本。用较旧的 Node.js 运行时，ccish 会改用本机已安装的新版本（PATH 中的，或 Homebrew、nvm、Volta、fnm、asdf 安装的），找不到时提示如何安装。
- [Antigravity CLI](https://antigravity.google) 1.5.18 或更高版本，已安装并登录：先单独运行一次 `agy` 完成登录。
- 或 [Codex CLI](https://github.com/openai/codex) 0.169.0 或更高版本，已用 `codex login` 登录，或在 `~/.codex/config.toml` 中配置了自己的模型 provider。

## 用法

```
ccish <agent> [prompt] [options]   开始交互会话
ccish agents                       列出支持的 agent 与本机安装情况
ccish probe <agent>                只握手，查看 agent 声明的能力与登录方式
```

<details>
<summary><b>选项</b></summary>

| 选项 | 作用 |
|---|---|
| `-c, --continue` | 继续当前目录最近的会话 |
| `--resume [id]` | 按 id 恢复会话；不带 id 时打开当前目录已保存会话的列表，可搜索、选择（非终端环境下只打印列表） |
| `--model <id>` | 选择 agent 提供的模型 |
| `--add-dir <path>` | 允许 agent 访问另一个目录（可重复） |
| `--cwd <path>` | 工作目录 |
| `--dangerously-skip-permissions` | 透传 agent 自己的全部自动批准参数 |
| `-p, --print` | 调用 agent 原生的非交互模式 |
| `-- <args>` | 其余参数原样传给 agent |

</details>

<details>
<summary><b>会话中的命令</b></summary>

- 内置：`/model`、`/effort`（打开选择面板，也可带参数直接设置）、`/clear`（开始新会话，屏幕保留之前的消息）、`/resume`（打开已保存会话的列表，选中后在当前界面载入；也可带会话 id）、`/rename`（在 agent 自己的记录中给会话改名，名称显示在输入框顶线与 tab 标题中；不带名称时用 agent 给的会话标题）、`/copy`（上一条回复复制到剪贴板）、`/diff`（查看未提交的改动）、`/tasks`（后台命令与子 agent）、`/add-dir`（把目录加入当前会话的工作区）、`/context`（上下文用量）、`/help`、`/exit`。
- agent 自己声明的命令（如 agy 的 `/goal`、`/compact`、`/plan`）原样发给 agent；用 Codex 时，`/compact` 与 `/review`（审查未提交的改动，或按其后输入的要求）通过 Codex 自己的请求执行。
- 只在 agent 自己界面中才有的命令：只是查看信息的（如 agy 的 `/usage`、`/credits`、`/skills`）在后台执行，结果直接显示在会话中，执行中可按 Esc 取消；其余（如 `/mcp`、`/permissions`、`/rewind`）先确认，再在终端的备用屏幕上打开 agent 自己的界面并接着当前会话，替你键入该命令；在那里退出（agy 用 `/exit`）后回到 ccish，会话保持不变。Codex 自己的界面（用于 `/status`、`/mcp`、`/skills` 等）启动时可能先弹出它自己的对话框，因此需要你自己在那里键入命令。
- 其余未知的 `/` 命令只在本地提示，不会发给 agent。
- 空输入时键入 `!` 进入 shell 模式：命令在本机终端执行（`cd` 对后续命令生效），输出显示后交给 agent 作为上下文。空输入时按 Backspace 或 Esc 退出。

</details>

<details>
<summary><b>按键</b></summary>

- Enter 发送；`\` + Enter、Alt+Enter 或 Ctrl+J 换行；粘贴不会触发发送，4 行以上的粘贴折叠为 `[Pasted text #n +m lines]`，发送时完整发出。
- ←/→ 移动，Alt+←/→ 按词移动，Ctrl+A / Ctrl+E 到行首 / 行尾；Ctrl+W、Alt+Backspace 删词，Ctrl+K / Ctrl+U 删到行尾 / 行首，Ctrl+Y 粘回删除的文字。
- 上下键在多行输入中移动，到第一行 / 最后一行后翻历史。输入历史按项目目录保存在 `~/.ccish/history.jsonl`，退出后仍在；Ctrl+R 搜索所有项目的历史，再按 Ctrl+R 找更早的，Esc 或 Tab 取用。
- 键入 `@` 加路径开头列出项目中的文件与目录（包括隐藏的；git 仓库中按 git 的文件列表，不含被忽略的文件），↓ 选择，Tab 或 Enter 选中；发送时引用的文件内容（目录为其文件列表）随消息发给 agent，消息下方列出 `Read 路径 (n lines)`。
- 以 `@../`、`@~/`、`@/` 或 `@./` 开头的路径列出该目录下的条目，项目之外的目录也可以；在目录上按 Tab 或 Enter 进入该目录，在文件上按则选中。
- Ctrl+V（或在 Warp 等会透传粘贴事件的终端里用 Cmd+V）粘贴剪贴板中的图片（macOS；Linux 需要 `wl-paste` 或 `xclip`），输入框中显示 `[Image #n]`；把图片文件拖进终端同样作为图片发送。agent 不支持图片时只粘贴文字。
- Esc 中断进行中的回合；有输入时连按两次 Esc 清空。Shift+Tab 切换模式（选中的模式下次启动沿用；跳过权限确认的模式除外），Ctrl+O 展开最近被折叠的输出，`/` 打开命令列表，连按两次 Ctrl+C 退出。
- 权限面板中用数字键或上下键选择，Esc 拒绝。
- agent 提问时输入框换成选择卡片：上下键或数字键选择，多选题 Enter 勾选、Tab 跳到 Submit；`Type something.` 输入自己的答案，`Chat about this` 或 Esc 关闭卡片直接对话。答案作为下一条消息发给 agent；如果 agent 的回合正在等待回答（如 Codex），答案直接回到该回合，此时按 Esc 会中断回合。
- 回合进行中发送的消息排队显示在状态行上方，回合结束后发出；Esc 中断当前回合后立即发出，↑ 取回编辑，Ctrl+X Ctrl+S 立即发送。agent 支持回合中追加消息时，排在最前的消息在正在运行的工具调用结束后并入当前回合。
- 在 iTerm2 与 Ghostty 中，权限请求等待约 6 秒、或回合结束后 60 秒没有按键时，发出桌面通知。

</details>

## 支持的 agent

| agent | 最低版本 | 结构化接口 | 支持的通用选项 | 已知限制 |
|---|---|---|---|---|
| agy（Antigravity CLI） | 1.5.18 | `agy acp` | 全部 | 命令在 agent 自己的终端中执行，ccish 只显示其输出；子 agent 只显示启动，内部步骤与结束不经过 ACP；不支持回合中追加消息，排队的消息在回合结束后发出；恢复的会话中不重放图片 |
| codex（Codex CLI） | 0.169.0 | `codex app-server` | 全部 | 模式对应 Codex 的权限预设（Read Only、Default、作为 auto mode 的 Approve for me、Plan；Full Access 仅在使用 `--dangerously-skip-permissions` 时出现）；Codex 只在计划模式下提问，且只有单选；Codex 自己界面中的命令打开该界面后不代为键入 |

欢迎接入更多 agent。ccish 使用 Agent Client Protocol，符合规范的 agent 基本只需要一份 profile，见[接入一家新 agent](CLAUDE.md#adding-an-agent)。像 Codex 这样有自己结构化协议的 agent，则为其协议写一个 driver。

## 工作原理

```
你的 agent CLI  ⇄  ACP（或 Codex 的 app-server 协议，stdio）  ⇄  ccish driver  →  归一化事件  →  会话记录  →  Claude Code 风格界面（Ink）
```

ccish 从不解析 agent 自己的屏幕。agent 以结构化事件报告它在做什么（消息、工具调用、diff、权限请求、计划），每个 agent 一份小小的 profile 抹平各自的协议差异。界面依据对 Claude Code 的实测构建，记录在 [docs/style-spec.md](docs/style-spec.md)，并由对真实 agent 的端到端验收测试检查（[agy 报告](docs/acceptance/agy.md)、[Codex 报告](docs/acceptance/codex.md)）。

## 常见问题

**这是官方工具吗？**
不是。ccish 是独立项目，与 Anthropic、Google、OpenAI 无关。

**它会改变 agent 的能力吗？**
不会。还是同一个 agent，模型、工具与权限规则都不变；ccish 只负责渲染会话、转交你的输入。

**它会把我的代码或数据发到别处吗？**
不会。ccish 在本地运行，只和它在你机器上启动的 agent 进程通信，没有遥测。

## 开发

```
pnpm install
pnpm dev agy                  用源码运行
pnpm test                     回放测试与渲染测试
pnpm typecheck && pnpm lint
pnpm accept:agy               对真实 agy 的端到端验收（消耗额度）
pnpm accept:codex             对真实 codex 的端到端验收（消耗额度）
```

想参与开发？先看 [CONTRIBUTING.md](CONTRIBUTING.md)，详细的工程约定见 [CLAUDE.md](CLAUDE.md)。上面的演示用 `npx tsx scripts/demo/record.ts` 录制（需要先 `pnpm build`、登录 agy，并安装 [agg](https://github.com/asciinema/agg)）。

## 许可证

[MIT](LICENSE)。Claude 与 Claude Code 是 Anthropic 的商标；Antigravity 与 Gemini 是 Google 的商标；OpenAI 与 Codex 是 OpenAI 的商标。本文提及它们只为说明 ccish 配合什么工作、长什么样。
