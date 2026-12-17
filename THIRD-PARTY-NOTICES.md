# Third-party notices

pdev bundles the plugins below as npm dependencies. Each keeps its own license
and copyright.

| Package | Upstream | License |
|---|---|---|
| @tintinweb/pi-subagents | https://github.com/tintinweb/pi-subagents | MIT |
| @narumitw/pi-plan-mode | https://github.com/narumiruna/pi-extensions | MIT |
| pi-mcp-extension | https://github.com/irahardianto/pi-mcp-extension | MIT |
| @boozedog/pi-codemode | https://github.com/boozedog/pi-codemode | MIT |
| @dietrichgebert/ponytail | https://github.com/DietrichGebert/ponytail | MIT |
| openspec-pi | https://github.com/tobias-weiss-ai-xr/pi-openspec | MIT |
| @fission-ai/openspec | https://github.com/Fission-AI/OpenSpec | MIT |

The playbooks plugin (skills `playbook-reader` and `playbook-author`, plus the
`ado-review-time-log` and `agent-session-migration` playbooks) is a port of the
MiniMax Code `playbooks` plugin, authored by jhonburn-villamor and reused here with
permission.

The native MiniMax API provider (`extensions/minimax.ts`,
`extensions/lib/minimax.ts`) and mcode runtime features (`extensions/mcode.ts`,
`extensions/lib/runaway-guard.ts`) are reimplementations of ideas and logic
from [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) (`@minimax-ai/code`),
licensed under the MIT License. MiniMax Code is copyright MiniMax AI.

This package is a fork of [pdev](https://github.com/jhonburn-villamor/pdev),
licensed under the MIT License, and includes a git submodule pointing at the
[`algochad/pi`](https://github.com/algochad/pi) fork of
[`earendil-works/pi`](https://github.com/earendil-works/pi), licensed under
the MIT License.
