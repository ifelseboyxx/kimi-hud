# AGENTS.md

- **依赖边界**：使用 `pnpm` 与 Node 标准库；运行时保持零外部 `dependencies`（无第三方运行时依赖），HUD 热路径保持零同步网络请求，仅在启用 `quotaPolling`（默认开启，可 `--quota off` 关闭）时由后台短命子进程请求官方白名单 HTTPS `/usages` 接口；新增开发依赖前先核查 `package.json`。
- **验证门禁**：改动源码、脚本或配置后必须跑通 `pnpm verify`（零错误、零警告；快速迭代可用 `pnpm check:fast`，自动格式化并验证可用 `pnpm verify:fix`）。
- **单行与性能红线**：Kimi Code `status_line.command` 硬性限制为单行 stdout（遇 `\n` 截断）、300ms 硬超时、1000ms 节流；HUD 热路径（`dist/hud.mjs`）必须保证单行输出、严格只读宿主文件（`tui.toml` / `config.toml` / `hud-config.json` / `session_index.jsonl` / `sessions/`，仅在需要时向 `$KIMI_CODE_HOME/cache/kimi_hud_*` 写 `0o600` 自身缓存与快照）且目标执行耗时 `< 50ms`。
- **配置与归属红线**：只读 HUD 热路径静默降级且永不写回 `tui.toml` / `config.toml` / `hud-config.json`；写路径（installer、`configure`、`doctor`）遇损坏或非法 UTF-8 文件须报错并原样保留；卸载/关闭前校验 `[status_line].command` 归属并仅在写入成功后清理备份。
- **会话与凭据只读红线**：`$KIMI_CODE_HOME/sessions/` 与 `session_index.jsonl` 保持严格只读；`$KIMI_CODE_HOME/credentials/` 仅在启用 `quotaPolling` 时严格只读 `access_token` 用于官方 `api.kimi.com`/`api.kimi.ai` `/usages` 查询（绝不触发 OAuth refresh、绝不写回、绝不记日志、绝不在 `export-profile` 中读取或导出）。
- **提交授权**：未经用户明确指令不执行 `git commit` / `git push`，改动默认停留在工作区待审阅；获授权后按 `.commitlintrc.cjs` 规范提交。

## References

- 审查判断规范（阳性对照、symlink 校验边界、Windows `cmd /s` 避坑、测试粒度）：`CODING_STANDARDS.md`
- Kimi Code 宿主契约（`status_line` 载荷、单行截断、`wire.jsonl`、`kimi.plugin.json` 与上游 Issue 跟踪）：`docs/host-contracts.md`
- 架构分层、四输出面与共享采集管道：`docs/architecture.md`
- MVP 里程碑与功能规划：`docs/roadmap.md`
