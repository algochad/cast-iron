# Changelog
## [Unreleased]

### Added

- Ctrl+Tab cycles through the pdev modes; `/pdev-mode <id>` still jumps
  directly.
- Per-mode agent budgets with live enforcement: plan gets 3 search agents,
  dev and general get 2 developer agents, ops gets 3 scan agents, secops gets
  3 advanced search agents. The session chat keeps working while its
  subagents run.
- Four bundled pi-subagents agent types (`pdev-developer`, `pdev-search`,
  `pdev-scan`, `pdev-advanced`) so a budget means something specific.
- `/conf`: model roles in omp's layout — one `provider/model:effort` value
  per role (session, mode, agent role), plus the agent budgets. The effort
  picker only offers levels the chosen model supports.
- Effort levels are configurable for the current model, for every mode and for
  every agent role; a mode without an effort falls back to the session's.
- `PDEV_NEXUM_BASE_URL` points the router at another gateway or a mock.
- New playbook `mcode-to-pi-session-migration`: it migrates MiniMax Code
  conversations into native pi sessions — real session files with the original
  title, tool history and compaction boundary. The conversion is deterministic
  (same source, same files and entry ids), the import is receipt-backed and
  can be rolled back, and the source data is never written to.
- The Forge look: a new `forge` theme (white text with orange accents)
  and the FORGE wordmark over the welcome box. The bundle's chrome now says
  "Forge"; `/forge` is the bundle status command and `/pdev` still works.
- `forge` turns on `quietStartup`, so pi no longer prints its list of loaded
  skills, prompts and extensions at startup — a session opens on the banner.
- `/effort`: set the effort level of the session, a mode or an agent role.
  Unlike pi's `/thinking`, the level is bound to the role in `pdev.json`, so
  it survives a restart, and only the levels the role's model supports are
  accepted.

### Fixed

- The router's models now declare `supportsReasoningEffort` and a thinking
  level map. pi auto-detected that flag from the base URL and got it wrong for
  `dialagram.me`, so the effort level was accepted by pi and then silently
  dropped before the request went out.
- The router's offline fallback catalog matches the ids the router serves.

## [1.0.0] - 2026-12-17

### Added

- First release of the pdev bundle for pi.
- Bundled third-party plugins: `@tintinweb/pi-subagents`, `@narumitw/pi-plan-mode`,
  `pi-mcp-extension`, `@boozedog/pi-codemode`, `@dietrichgebert/ponytail`,
  `openspec-pi` and the OpenSpec CLI.
- pdev providers: `nexum` (Dialagram router with live model discovery and
  `/login nexum`). MiniMax models the router fronts are served under `nexum/`;
  pi's built-in `minimax` provider stays untouched.
- pdev look: Claude Code theme, welcome box, spinner verbs, terminal title.
- pdev playbooks: the MiniMax playbooks plugin ported to pi.
- `pdev` helper CLI: `list`, `doctor`, `install`.
