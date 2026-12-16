# 06: GitHub README.md with screenshot and architecture diagram

**Plan:** [Cockpit v1.1 Polish Design](../../specs/2026-12-15-cockpit-v1-1-polish-design.md) · **D-rows:** None · **Status:** To do
**Blocked by:** 04, 05
**Needs Rutvij:** No

## What to build
- Capture an up-to-date screenshot of the v1.1 cockpit (`docs/assets/cockpit-preview.png`).
- Write a clear, concise root `README.md` covering:
  - What Chief of Staff (`cos://`) does and screenshot preview
  - Quickstart (`pnpm install`, `pnpm build`, `cos`, `cos --web`, `--harness`, `--feature`)
  - Interactive TUI keybindings table
  - Basic architecture diagram in Mermaid (Collectors → Aggregator/Dedup → Local Daemon → Terminal TUI & Browser Cockpit)

## Acceptance criteria
- [ ] Root `README.md` exists with working relative screenshot link (`docs/assets/cockpit-preview.png`) and accurate CLI flags/keybindings.
- [ ] Mermaid architecture diagram renders cleanly in light and dark mode (verified via `render-check`).
