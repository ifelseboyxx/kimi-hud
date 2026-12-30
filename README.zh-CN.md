<div align="center">

<img src="assets/logo.png" width="84" alt="kimi-hud logo">

# kimi-hud

**常驻 Kimi Code CLI 输入框下方的实时终端 HUD——支持 5h/月度额度、上下文压缩计数、快照检视、伴随监控分屏与跨机配置迁移。**<br>
实时展示思考强度、无锁 Git 变更统计、5h/7d/1m 套餐额度、会话压缩次数、离线美元/人民币费用、首字延迟与吞吐、活跃工具、子代理、待办进度及可点击 OSC 8 快照——零构建安装，零运行时依赖。

[![CI](https://github.com/ifelseboyxx/kimi-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/ifelseboyxx/kimi-hud/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey.svg)
![Node ^22.20 || >=24](https://img.shields.io/badge/node-%5E22.20%20%7C%7C%20%3E%3D24-brightgreen.svg)
![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-22D3EE)
[![Stars](https://img.shields.io/github/stars/ifelseboyxx/kimi-hud)](https://github.com/ifelseboyxx/kimi-hud/stargazers)

[安装](#安装) · [显示效果](#显示效果) · [溢出检视与伴随分屏](#溢出检视与伴随监控分屏) · [配置与自定义](#配置与自定义) · [卸载](#卸载) · [更新日志](CHANGELOG.md) · [English](README.md)

<img src="assets/preview.svg" width="100%" alt="kimi-hud 渲染在 Kimi Code CLI 内置底栏上方的单行状态栏预览，展示模型、思考强度、权限模式、外派 Agent 进度、Git 变更统计、耗时、吞吐、缓存命中率、5h/1m 配额、费用与 snapshot 链接">
<br>
<sub>渲染在 Kimi Code CLI 内置第 2 行正上方的默认 <code>balanced</code> 单行 HUD</sub>

</div>

## 为什么做这个

Kimi Code CLI 执行任务时，内置底部栏只展示提示文案与上下文百分比——你无法在不打断对话或翻看 `wire.jsonl` 的情况下，一眼看清当前思考强度、实时 Git 增删行数、当前会话美元/人民币费用、流式吞吐与首字延迟、活跃工具、子代理/Swarm 进度及待审批项。

由于 Kimi Code CLI 的 `[status_line].command` 目前仅替换**底部第 1 行**（300 ms 硬超时、1 秒节流，第 2 行固定显示 `context: XX%`），`kimi-hud` 以一条 `< 50 ms` 的高密度单行 HUD 为主入口，配合后台异步缓存的 5h/7d/1m 套餐额度、可点击 OSC 8 Markdown 快照、单键退出 `-p` 交互弹层以及实时多行伴随监控分屏——全部由同一套共享增量 `wire.jsonl` 采集管线驱动，零运行时依赖。

## 显示效果

在 Kimi Code CLI 中，`kimi-hud` 渲染在宿主内置第 2 行正上方。由于宿主仅提供单行且从右侧硬截断（不传终端列宽），默认 `balanced` 预设按第一性原理保持克制——只把高频且正文/第 2 行未直接展示的核心状态留在第 1 行，把 `alerts` 前置（正常态占 0 列宽），所有低频与长尾明细仍完整保留在 `snapshot`、`inspect`、`watch` 与 `--preset full` 中：

```text
 [K3.1 Pro ◕ high] │ ⏵ auto │ kimi-hud git:(main ↑1) 2f +48 -12 │ ◐ 1m24s │ 86tok/s │ cache 87% │ cmp:2 │ 5h 73%(2h14m) · 1m 74%(15d) │ ~$0.185 │ snapshot
 ctrl+o expand                                                                                                                  context: 42% (110k/262k)
```

如需在侧边分屏实时观察完整多行遥测，直接运行 `kimi-hud watch`：

```text
 KIMI HUD · ses-20261128
 ----------------------------------------------------------------------------------------
 Context  [kimi-code/k3.1-pro] think:high | ctx:110.0k tok | dir:kimi-hud | auto
          cmp:2 (264k -> 40k manual)
 Git      main (dirty) | 2f (S:1 M:1 ?:0) | +48 -12 | ^1 v0
 Quota    5h: 73% left (2h14m) | 1m: 74% left (15d)
          kimi 6% · code 20%
 Cost     ~$0.185 / ¥1.34 | total:148.0k (in:18.0k cache:120.0k/87% out:10.0k)
 Perf     TTFT 410ms (avg 430ms) | 86 tok/s (avg 78) | turn:active (1m24s) | exec 18m37s
 Tools (6)
   ▸ Edit wire-collector.ts (4.2s)
   ✓ Read format-statusline.ts (180ms)
 Agents (2)
   ◐ coder [running] 24.5k tok · 1m12s
   ✓ reviewer [completed] 12.1k tok · 42s
 Todos (2/4)
   ◐ Verify status_line rollback guards
```

- **身份与模式（`mode`、`model`、`thinking`）** — 权限与运行态标记（`auto`、`yolo`、`plan`、`swarm`、`tower`）、当前模型别名与思考强度（`low` / `medium` / `high` / `xhigh` / `max`）
- **工作区与 Git（`workspace`、`git`）** — 仓库目录与带缓存的无锁 Git 状态（`git:(branch =N ↑A↓B) Nf +X -Y`，括号内展示冲突 `=N` 与远端 `↑↓`，括号外展示去重改动文件数 `Nf` 及含安全上限未跟踪文本文件的紧凑 `+N -M` 变更行数，`maxLineWidth < 100` 时自动降级为 `git:(branch) Nf`；自动中和仓库级 hooks/filters/textconv 并禁止部分克隆按需联网取对象）
- **执行耗时、吞吐、缓存、压缩计数、额度与费用（`duration`、`tps`、`perf`、`cache`、`compactions`、`quota`、`cost`）** — 实时 **执行耗时**（回合执行中青色实时计时 `◐ 1m24s`，结束后展示上轮耗时 `✓ 31s` / 异常 `! 1h09m`，并在 `inspect`、`watch` 与快照中一并展示累计执行耗时与工具/子代理耗时）、紧凑流式速度（`tps` 默认仅输出 `86tok/s`，切到 `perf` 输出 `TTFT 410ms 86tok/s` 且两者同开自动去重）、缓存命中率（`cache 87%`，命中率 `>= 50%` 绿色高亮）、**主会话上下文压缩计数**（`cmp:2`，为 `0` 时自动隐藏，在 `inspect`、`watch` 与快照中展示最近一次压缩前后 token 变化及 `manual`/`auto` 触发方式）、实时 **5h / 7d / 1m 套餐剩余额度**（`5h 73%(2h14m) · 1m 74%(15d)`，按余量自动绿/黄/红着色并支持离线过期灰显，后台异步缓存官方 `/coding/v1/usages`，并在 `inspect`、`watch` 与快照中展示月度 `kimi`/`code` 明细及可选 Extra Usage 余额），以及 100% 离线美元 / 人民币会话费用估算（估算值带 `~` 前缀）
- **前置异常告警、按需展开片段与快照（`alerts`、`activity`、`skills`、`mcps`、`rules`、`agents`、`todos`、`snapshot`）** — `alerts` 前置在模型后方（正常态 0 列宽），异常时高亮 `APPROVAL(N)`、`retry#N`，并在未显示 `mcps` / `activity` 时自动接管 `MCP!(N)` 与 `compacting` 提示；活跃工具（耗时 `>= 1s` 自动附带实时耗时）、最近激活 Skill（`skill:ask-matt`）、MCP 计数（`mcp:2` / `mcp:1/2!`）、可选 `AGENTS.md:N` 规则计数、子代理/Swarm 与待办进度均可通过 `--enable` 单项开启或 `--preset full` 一键全开，行尾同时保留可点击 OSC 8 `snapshot` 链接（打开本地 `0o600` Markdown 完整快照）
- **外派 Agent** — 当前会话通过工具派出其他编程 Agent，该工具只要写出 [Agent Progress](docs/host-contracts.md#6-agent-progress-files-v1) 进度文件，任何预设下都会在模型与告警之后显示一段，例如 `◐ Gemini Rewrite intro 03:42 +2`：显示跑得最久的一个，`+2` 是其余个数。`◌ … quiet` 表示 90 秒没有动静，`! … no activity` 表示 5 分钟没有动静。其他客户端或其他 Kimi Code 会话派出的不显示。无需配置，整次派发结束 30 秒后消失；Kimi Code 只在界面重绘时刷新状态栏，会话空闲时会停在最后一帧

### 单行展示预设

| 预设 | 默认行内片段（`segments`） | 适用场景 |
| :--- | :--- | :--- |
| `balanced` *(默认)* | `mode`、`model`、`thinking`、`alerts`、`workspace`、`git`、`duration`、`tps`、`cache`、`compactions`、`quota`、`cost`、`snapshot` | 日常克制默认（约 115–145 列）；聚焦高频核心状态，异常前置防截断 |
| `compact` | `mode`、`model`、`thinking`、`alerts`、`workspace`、`git`、`duration`、`compactions`、`quota`、`snapshot` | 较窄分屏（约 85–110 列） |
| `minimal` | `mode`、`model`、`workspace`、`git` | 极简底栏（完全跳过 `wire.jsonl` 扫描） |
| `perf` | `mode`、`model`、`thinking`、`alerts`、`workspace`、`git`、`duration`、`perf`、`cache`、`compactions`、`cost`、`quota`、`snapshot` | 延迟与吞吐调优（`TTFT` + `tok/s` + 缓存 + 压缩计数 + 费用 + 额度） |
| `full` | `mode`、`model`、`thinking`、`alerts`、`workspace`、`git`、`duration`、`tps`、`cache`、`compactions`、`quota`、`cost`、`activity`、`skills`、`mcps`、`agents`、`todos`、`snapshot` | 超宽屏终端，单行展开全部活跃工具/能力片段 |

伴随监控分屏 `kimi-hud watch` 另外支持 `full` *(默认)*、`compact`、`swarm`、`minimal` 四套多行预设，并随终端列宽自动收缩（四套布局均保留 `Cost` 缓存统计与 `Perf` 回合/累计耗时，`full`、`compact` 与 `swarm` 同时展示工具、子代理及后台任务耗时）。

## 安装

运行前需要 **Node.js `^22.20.0 || >=24.0.0`**（支持 macOS、Linux、Windows），无需本地构建（仓库已入仓构建好的 `dist/`）。

在 **Kimi Code CLI** 会话内通过官方插件管理器一键安装：

```text
/plugins install https://github.com/ifelseboyxx/kimi-hud
```

安装完成后，在 Kimi Code CLI 内直接运行插件内置命令完成体检并接入 `~/.kimi-code/tui.toml`：

```text
/kimi-hud:setup
```

也可以在终端直接执行插件自带的安装脚本，然后在 Kimi Code CLI 内热重载立即生效（无需重启）：

```bash
# 写入 ~/.kimi-code/tui.toml 的 [status_line].command 并安装 `kimi-hud` 终端命令
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs wire
```

在 Kimi Code CLI 对话框中输入：

```text
/reload-tui
```

> **说明（官方插件开关与 `tui.toml` 的边界）：** 由于 Kimi Code CLI 不把 `[status_line].command` 作为声明式插件组件托管，在 `/plugins` 中禁用或卸载 `kimi-hud` 只会更新 `~/.kimi-code/plugins/installed.json` 与 `plugins/managed/kimi-hud/`（停用 `/kimi-hud:*` 命令与 Skill），**不会**改动 `~/.kimi-code/tui.toml`。临时暂停/恢复状态栏请运行 `node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs off` / `on`；卸载时请务必先执行 `unwire`，再通过交互式 `/plugins` 菜单移除 `kimi-hud`。

<details>
<summary><strong>进阶选项：<code>--no-shim</code>、自定义 <code>--bin-dir</code>、健康诊断、Windows 避坑与源码构建</strong></summary>

```bash
# 仅写入 tui.toml，跳过安装全局 `kimi-hud` 终端命令
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs wire --no-shim

# 将终端命令安装到自定义目录（或设置环境变量 KIMI_HUD_BIN_DIR）
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs wire --bin-dir ~/.bin

# 若已配置其他第三方状态栏命令，先备份再替换为 kimi-hud
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs wire --force

# 暂停 / 恢复 [status_line].command（保留终端命令与缓存）
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs off
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs on

# 运行全量健康诊断（Node 版本、官方插件注册状态、tui.toml、hud-config、CLI shim 与 <300ms 延迟）
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs doctor
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs doctor --json

# 贡献者本地源码构建（需要 pnpm@11.1.1）
git clone https://github.com/ifelseboyxx/kimi-hud.git && cd kimi-hud
pnpm install && pnpm build
pnpm hud:wire     # 接入 tui.toml 并安装 CLI shim
pnpm hud:doctor   # 校验运行环境与延迟
```

在 Windows 上，`wire` 会自动在无空格目录（`%LOCALAPPDATA%\kimi-hud\` 或 `%USERPROFILE%\.kimi-hud\bin\`）生成 `kimi-hud-status.cmd` 启动器，绕开 Kimi Code CLI 在 `cmd.exe /d /s /c` 下剥离外层双引号的缺陷（`MoonshotAI/kimi-code#3505`）。

</details>

## 溢出检视与伴随监控分屏

想在单行状态栏之外查看完整未截断的会话遥测时，`kimi-hud` 提供三条共享同一增量采集管线的终端原生视图：

- **OSC 8 超链接直达** — 在支持的终端中 `Cmd+Click`（或快捷键打开）第 1 行末尾的 `snapshot`，直接打开当前会话的 `0o600` 本地 Markdown 快照（`~/.kimi-code/cache/`）。
- **终端检视与交互弹层（`kimi-hud` / `-p`）** — 随时查看活跃或历史会话、按分区过滤、导出 JSON/Markdown，或呼出单键退出的交互弹层。
- **实时多行伴随监控分屏（`kimi-hud watch`）** — 通过 `fs.watch` 监听 `wire.jsonl`，感知真实 TTY 列宽自动布局，并内置主流终端分屏启动模板。

```bash
# 查看当前会话完整明细，或按分区过滤（context、git、quota、cost、perf、tools、skills、mcps、agents、todos）
kimi-hud
kimi-hud inspect --section quota,tools,agents,todos
kimi-hud inspect --json
kimi-hud inspect --md
kimi-hud refresh-quota --force

# 打开单键退出交互弹层（按 q/Esc/Enter/Space 或任意键关闭）
kimi-hud -p

# 列出近期会话，或指定会话 ID / 工作目录检视
kimi-hud inspect --list
kimi-hud inspect --session <会话ID>

# 生成各终端弹窗快捷键模板（支持 tmux、kitty、wezterm、ghostty、iterm2 或 all）
kimi-hud --keybindings
kimi-hud --keybindings all

# 启动实时多行伴随监控分屏，或输出分屏一键模板
kimi-hud watch --preset compact
kimi-hud watch --pane
kimi-hud watch --once --cwd /path/to/repo
```

## 配置与自定义

在 Kimi Code CLI 对话内使用 **`/kimi-hud:status`** 或 **`kimi-hud`** Skill，或在任意终端运行 `kimi-hud`（未安装全局命令时替换为 `node ~/.kimi-code/plugins/managed/kimi-hud/dist/cli.mjs`）：

```bash
# 无需真实会话，离线预览单行 HUD 输出
kimi-hud preview
kimi-hud preview --context --no-color

# 启动交互式 TUI 配置器（带实时 ANSI 预览）
kimi-hud configure -i

# 查看当前生效配置
kimi-hud configure --show

# 切换单行预设（balanced | compact | minimal | perf | full）、watch 预设、离线费用币种与汇率
kimi-hud configure --preset full --watch-preset full
kimi-hud configure --preset perf --currency both --rate 7.25

# 单独开关指定片段（例如在默认预设基础上补充活跃工具或隐藏费用）
kimi-hud configure --enable activity --disable cost

# 控制 5h/7d/1m 套餐额度后台拉取（默认开启；设为 off 即可切回 100% 纯离线模式）与缓存周期（30..3600 秒）
kimi-hud configure --quota off
kimi-hud configure --quota on --quota-ttl 180

# 开关 OSC 8 快照超链接或限制单行最大列宽
kimi-hud configure --snapshot off --max-width 140

# 重置为默认配置（遇损坏的 JSON 会拒绝覆写并原样保留）
kimi-hud configure --reset
```

配置文件位于 `~/.kimi-code/hud-config.json`（支持 `KIMI_CODE_HOME` 环境变量覆盖）。

<details>
<summary><strong>全部配置项一览</strong></summary>

| 配置键 | 类型 / 取值 | 默认值 | 说明 |
| :--- | :--- | :---: | :--- |
| `preset` | `balanced` \| `compact` \| `minimal` \| `perf` \| `full` | `balanced` | 单行状态栏密度预设。 |
| `watchPreset` | `full` \| `compact` \| `swarm` \| `minimal` | `full` | `kimi-hud watch` 默认多行布局预设。 |
| `segments` | `mode`、`model`、`thinking`、`alerts`、`workspace`、`git`、`duration`、`tps`、`perf`、`cache`、`compactions`、`quota`、`cost`、`activity`、`skills`、`mcps`、`rules`、`agents`、`todos`、`context`、`snapshot` 的有序数组 | `balanced` 片段 | 显式启用的行内片段与顺序（因宿主第 2 行固定展示上下文，默认省略 `context`；`compactions` 展示 `cmp:N` 且为 `0` 时隐藏；同时启用 `perf` 时 `tps` 自动去重；开启 `rules` 时显示 `AGENTS.md:N`）。 |
| `disabledSegments` | 片段 ID 数组 | `[]` | 从当前预设中排除的片段列表（`--disable` / `--enable`）。 |
| `costCurrency` | `usd` \| `cny` \| `both` | `usd` | 纯离线费用显示币种。 |
| `usdToCnyRate` | 数值 `0.01..100` | `7.25` | 纯离线美元兑人民币汇率，跨单行 HUD、OSC 8 快照、检视器与 watch 分屏共享。 |
| `quotaPolling` | `boolean` | `true` | 是否开启官方 5h/7d/1m `/coding/v1/usages` 后台异步拉取（设为 `false` 即纯离线模式）。 |
| `quotaCacheTtlMs` | 整数 `30000..3600000` | `120000` | 后台额度刷新最小间隔（毫秒，对应 `--quota-ttl <秒>`）。 |
| `showSnapshotLink` | `boolean` | `true` | 是否在行尾输出可点击 OSC 8 `snapshot` 链接（`NO_COLOR` 或 `TERM=dumb` 下自动关闭）。 |
| `gitCacheTtlMs` | 整数 `250..60000` | `3000` | 无锁 Git 状态与差异缓存有效期（毫秒）。 |
| `maxLineWidth` | 整数 `40..1000` | *(省略)* | 可选单行最大列宽，按优先级自动收起低优静态片段，优先保护告警与 OSC 8 `snapshot` 链接。 |

</details>

## 跨机配置迁移

在多台机器间安全迁移 Kimi Code CLI 配置（`config.toml`、`tui.toml`、`mcp.json`、`hud-config.json` 与 `plugins/installed.json`），自动剥离本地密钥与可执行状态栏命令：

```bash
# 导出脱敏配置包（绝不读取 credentials/、oauth/、sessions/、session_index.jsonl）
kimi-hud export-profile --out ./kimi-profile.json

# 导入前先做干跑预览
kimi-hud import-profile ./kimi-profile.json --dry-run

# 导入配置并保留目标机原有本地密钥与 [status_line].command
kimi-hud import-profile ./kimi-profile.json
```

- **自动脱敏** — 自动将 API Key、Token、PEM 私钥、自定义请求头、URL 鉴权与查询参数密钥，以及 MCP `env`/`headers`/`args` 中的机密值（支持 TOML 转义键、嵌套内联表与跨行数组）替换为 `__KIMI_HUD_REDACTED__`，并从导出的 `tui.toml` 中剥离 `[status_line].command`。
- **无损安全导入** — 写入前全量校验配置包与目标路径层级（拒绝 symlink 与受保护的 Kimi Code 目录/文件含大小写不敏感别名），将覆盖前的本地配置备份到 `~/.kimi-code/cache/`（自动保留最近 5 份），按表实例与字段精准回填本地密钥，并始终保留目标机自身的 `[status_line].command`。

## 卸载

卸载前请务必**先解绑 `~/.kimi-code/tui.toml`，再在 Kimi Code CLI 中卸载插件**，避免宿主继续调用已被删除的 `hud.mjs`。也可以在 Kimi Code CLI 内直接运行 **`/kimi-hud:uninstall`**。

### 推荐两步干净卸载

```bash
# 1. 恢复原有 [status_line].command、移除归属本安装的 `kimi-hud` 命令并清理临时缓存（默认保留 hud-config.json）
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs unwire
```

然后在 Kimi Code CLI 会话内执行：

```text
# 2. 立即重载底部栏，再打开交互式 /plugins 菜单移除 kimi-hud
/reload-tui
/plugins
```

如需**零残留彻底清理**（额外移除 `hud-config.json` 与孤立的状态栏备份，并打印清理回执）：

```bash
node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs unwire --purge
```

### 文件清理范围

| 路径 / 项目 | 默认卸载（`unwire` + 在 `/plugins` 中移除） | 零残留（`unwire --purge` + 在 `/plugins` 中移除） |
| :--- | :---: | :---: |
| `~/.kimi-code/plugins/managed/kimi-hud/` 及 `installed.json` 注册项 | 清理 | 清理 |
| `~/.kimi-code/tui.toml` 中归属本安装的 `[status_line].command` | 恢复 / 移除 | 恢复 / 移除 |
| 归属本安装的 `kimi-hud` 命令（`~/.local/bin/kimi-hud` 或 `%LOCALAPPDATA%\kimi-hud\*.cmd`） | 清理 | 清理 |
| 临时缓存（`~/.kimi-code/cache/kimi_hud_{wire,git,quota,snapshot,session_index}*`） | 清理 | 清理 |
| `~/.kimi-code/hud-config.json` | 保留 | 清理 |
| 孤立的 `~/.kimi-code/cache/kimi_hud_tui_backup.json` | 恢复时清理 | 清理（若有其他活跃 `kimi-hud` 接入则跳过） |

<details>
<summary><strong>乱序卸载恢复与保留终端命令</strong></summary>

- **未先 `unwire` 就在 `/plugins` 中移除了 `kimi-hud`**：手动编辑 `~/.kimi-code/tui.toml` 删除 `[status_line]` 中的 `command` 配置，然后在 Kimi Code CLI 中运行 `/reload-tui`。若 `~/.local/bin/kimi-hud`（或 `%LOCALAPPDATA%\kimi-hud\kimi-hud*.cmd`）仍有残留启动器，手动删除即可。
- **仅关闭底部状态栏但保留 `kimi-hud` CLI 命令**：运行 `node ~/.kimi-code/plugins/managed/kimi-hud/scripts/install.mjs off` 或 `unwire --keep-shim`。

</details>

## 工作原理

`kimi-hud` 将 Kimi Code CLI 传入的 10 字段 `status_line` stdin JSON 与严格只读的增量 `wire.jsonl` WAL 扫描器及无锁 Git 缓存结合，用同一套共享聚合管线驱动全部四个端面，保证跨视图指标与费用完全一致：

```text
 Kimi Code CLI (stdin, 300ms 限制) ──┐
 session_index.jsonl + wire.jsonl  ──┼──> 共享增量采集与聚合管线 ──> 单行 HUD / OSC 8 / 检视器 / Watch 分屏
 带缓存的无锁 Git 状态             ──┘                           （对宿主会话目录严格只读）
```

| 端面 | 读取来源 | 呈现方式 |
| :--- | :--- | :--- |
| **单行终端 HUD**（`dist/hud.mjs`） | `status_line` stdin、`hud-config.json`、增量 `wire.jsonl`、缓存 Git | 常驻宿主内置第 2 行上方的 ANSI 第 1 行（热路径 `< 50 ms`） |
| **OSC 8 快照** | 同一次实时采集结果（按内容摘要门控） | 写入 `$KIMI_CODE_HOME/cache/` 的 `0o600` Markdown 文件 |
| **终端检视与弹层**（`kimi-hud` / `-p`） | `session_index.jsonl`、`state.json`、`agents/*/wire.jsonl`、`tasks/*.json` | 结构化终端快照、单键弹层、JSON 或 Markdown |
| **伴随监控分屏**（`kimi-hud watch`） | `fs.watch` 监听活跃 `wire.jsonl` + `session_index.jsonl` + Git | 随终端列宽自适应的实时多行分屏 HUD |

更详细的分层约束与宿主协议见 [docs/architecture.md](docs/architecture.md) 与 [docs/host-contracts.md](docs/host-contracts.md)。

## 安全与可靠性

- **HUD 热路径零同步联网 + 官方白名单异步刷新** — `dist/hud.mjs` 绝不发起同步网络请求（热路径 `< 50 ms`）。5h/7d/1m 套餐额度拉取（默认开启，可 `configure --quota off` 切回纯离线模式）由带文件锁的独立短命后台进程执行，硬编码仅允许访问官方 HTTPS 域名 `api.kimi.com` / `api.kimi.ai` 的 `/coding/v1/usages`，禁用重定向，遇 `401`/`429`/`5xx` 自动指数退避；美元/人民币换算与本地 Git 采集（`--no-optional-locks`、`GIT_NO_LAZY_FETCH=1`，动态中和 hooks/filters/textconv）均 100% 离线。
- **零运行时依赖** — 构建为 5 个固定无哈希独立 ESM/类型文件（`dist/hud.mjs`、`dist/cli.mjs`、`dist/index.mjs`、`dist/index.d.mts`、`dist/types.d.mts`），仅依赖 Node.js 标准库。
- **只读会话与凭据红线** — 绝不写回、绝不触发 OAuth refresh、绝不记日志、绝不导出 `$KIMI_CODE_HOME/credentials/`、`oauth/` 或 `server.token`（启用 `quotaPolling` 时仅在内存只读未过期的 `access_token`）；对 `$KIMI_CODE_HOME/sessions/` 根目录与逐段路径均做 symlink 校验并采用单文件描述符 `O_NOFOLLOW` 读取 WAL；所有缓存与快照统一收口在 `$KIMI_CODE_HOME/cache/kimi_hud_*`（`0o600`）。
- **归属校验与损坏配置零覆写** — `tui.toml` 与 `hud-config.json` 遇非法 UTF-8 或语法损坏时直接报错并原样保留；覆盖第三方 `[status_line].command` 必须显式 `--force`（先校验并备份，写入成功后才清理备份）；受管启动器均携带归属标识。

## 开发与验证

```bash
pnpm install
pnpm check:fast  # oxlint（--type-aware --deny-warnings）、格式校验与类型检查
pnpm build       # 构建独立的 dist/{hud,cli,index}.mjs 与 .d.mts
pnpm verify      # 全量检查、格式、类型、构建与隔离测试（零警告）
pnpm verify:fix  # 自动格式化并执行全量验证
```

如需在不影响本机 Kimi Code 配置的前提下隔离测试，可设置 `KIMI_CODE_HOME=<临时目录>/.kimi-code`、`HOME=<临时目录>` 与 `KIMI_HUD_BIN_DIR=<临时目录>/bin`。

## 许可证

[MIT](LICENSE)。

## Star 历史

<a href="https://star-history.com/#ifelseboyxx/kimi-hud&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/kimi-hud&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/kimi-hud&type=Date&theme=light" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ifelseboyxx/kimi-hud&type=Date" />
  </picture>
</a>
