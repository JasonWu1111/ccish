# ccish

[English](README.md) | 简体中文

在终端里以 Claude Code 的排版风格使用其他 agent CLI（例如 Google Antigravity CLI，即 agy）。ccish 启动 agent 自带的结构化接口（ACP），把会话渲染成 Claude Code 的样子，用法保持命令行形态。

非官方工具，与 Anthropic、Google 无关；不调用模型 API，不接触 agent 的登录凭证，使用你本机已安装并登录的 agent。

## 安装

需要 Node.js 22 或更高版本。用较旧的 Node.js 运行 `ccish` 时，它会改用本机已安装的新版本（PATH 中的，或 Homebrew、nvm、Volta、fnm、asdf 安装的），找不到时提示如何安装。

```
npm install -g ccish
```

从源码安装：

```
pnpm install
pnpm build
npm link        # 提供 ccish 命令
```

## 用法

```
ccish <agent> [prompt] [options]   开始交互会话
ccish agents                       列出支持的 agent 与本机安装情况
ccish probe <agent>                只握手，查看 agent 声明的能力与登录方式
```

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

会话中的命令：

- 内置：`/model`、`/effort`（打开选择面板，也可带参数直接设置）、`/clear`（开始新会话，屏幕保留之前的消息）、`/resume`（打开已保存会话的列表，选中后在当前界面载入；也可带会话 id）、`/rename`（在 agent 自己的记录中给会话改名，名称显示在输入框顶线与 tab 标题中；不带名称时用 agent 给的会话标题）、`/copy`（上一条回复复制到剪贴板）、`/diff`（查看未提交的改动）、`/tasks`（后台命令与子 agent）、`/add-dir`（把目录加入当前会话的工作区）、`/context`（上下文用量）、`/help`、`/exit`。
- agent 自己声明的命令（如 agy 的 `/goal`、`/compact`、`/plan`）原样发给 agent。
- 只在 agent 自己界面中才有的命令：只是查看信息的（如 agy 的 `/usage`、`/credits`、`/skills`）在后台执行，结果直接显示在会话中，执行中可按 Esc 取消；其余（如 `/mcp`、`/permissions`、`/rewind`）先确认，再在终端的备用屏幕上打开 agent 自己的界面并接着当前会话，替你键入该命令；在那里退出（agy 用 `/exit`）后回到 ccish，会话保持不变。
- 其余未知的 `/` 命令只在本地提示，不会发给 agent。

- 终端的 tab（窗口）标题与 Claude Code 一样：`✳ {会话标题}`，回合进行中前缀转动；会话标题来自 agent（agy 第一轮后自动生成）或 `/rename`，退出时清空。

- 空输入时键入 `!` 进入 shell 模式：命令在本机终端执行（`cd` 对后续命令生效），输出显示后交给 agent 作为上下文。空输入时按 Backspace 或 Esc 退出。

会话中的按键：

- Enter 发送；`\` + Enter、Alt+Enter 或 Ctrl+J 换行；粘贴不会触发发送，4 行以上的粘贴折叠为 `[Pasted text #n +m lines]`，发送时完整发出。
- ←/→ 移动，Alt+←/→ 按词移动，Ctrl+A / Ctrl+E 到行首 / 行尾；Ctrl+W、Alt+Backspace 删词，Ctrl+K / Ctrl+U 删到行尾 / 行首，Ctrl+Y 粘回删除的文字。
- 上下键在多行输入中移动，到第一行 / 最后一行后翻历史。输入历史按项目目录保存在 `~/.ccish/history.jsonl`，退出后仍在；Ctrl+R 搜索所有项目的历史，再按 Ctrl+R 找更早的，Esc 或 Tab 取用。
- 键入 `@` 加路径开头列出项目中的文件与目录（git 仓库中按 git 的文件列表，不含被忽略的文件），↓ 选择，Tab 或 Enter 选中；发送时引用的文件内容（目录为其文件列表）随消息发给 agent，消息下方列出 `Read 路径 (n lines)`。
- Ctrl+V 粘贴剪贴板中的图片（macOS；Linux 需要 `wl-paste` 或 `xclip`），输入框中显示 `[Image #n]`；把图片文件拖进终端同样作为图片发送。agent 不支持图片时只粘贴文字。
- Esc 中断进行中的回合；有输入时连按两次 Esc 清空。Shift+Tab 切换模式（选中的模式下次启动沿用；跳过权限确认的模式除外），Ctrl+O 展开最近被折叠的输出，`/` 打开命令列表，连按两次 Ctrl+C 退出。
- 权限面板中用数字键或上下键选择，Esc 拒绝。
- agent 提问时输入框换成选择卡片：上下键或数字键选择，多选题 Enter 勾选、Tab 跳到 Submit；`Type something.` 输入自己的答案，`Chat about this` 或 Esc 关闭卡片直接对话。答案作为下一条消息发给 agent。
- 回合进行中发送的消息排队显示在状态行上方，回合结束后发出；Esc 中断当前回合后立即发出，↑ 取回编辑，Ctrl+X Ctrl+S 立即发送。agent 支持回合中追加消息时，排在最前的消息在正在运行的工具调用结束后并入当前回合。
- 在 iTerm2 与 Ghostty 中，权限请求等待约 6 秒、或回合结束后 60 秒没有按键时，发出桌面通知。

## 支持矩阵

| agent | 最低版本 | 结构化接口 | 支持的通用选项 | 已知限制 |
|---|---|---|---|---|
| agy（Antigravity CLI） | 1.5.18 | `agy acp` | 全部 | 命令在 agent 自己的终端中执行，ccish 只显示其输出；子 agent 只显示启动，内部步骤与结束不经过 ACP；不支持回合中追加消息，排队的消息在回合结束后发出；恢复的会话中不重放图片 |

## 开发

```
pnpm dev <command> [args]   用 tsx 运行源码
pnpm test                   回放测试与渲染测试
pnpm typecheck
pnpm lint
pnpm accept:agy             端到端验收（真实运行 agy，消耗额度）
```

工程约定见 `CLAUDE.md`，界面规范见 `docs/style-spec.md`，验收报告见 `docs/acceptance/agy.md`。

## 许可证

[MIT](LICENSE)
