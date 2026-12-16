# Chief of Staff (`cos://`)

A local-first terminal and browser cockpit for supervising parallel AI coding agents (**Claude Code** and **Antigravity**) across your repositories — without losing track of blocked decisions, ticket progress across branches, file collisions, or token burn.

![Chief of Staff Cockpit Preview](docs/assets/cockpit-preview.png)

## Features

- **Dual Progress Bars (Overall + Main mini-projects):** Reads `docs/plans/*-tickets/README.md` (with automatic fallback to `docs/TRACKER.md`, `docs/plans/*.md`, GitHub Milestones, or PR/session activity), overlays newer ticket progress from active local git worktrees and feature branches, sorts active work to the top, and shows both **Overall** and **Main mini-projects** progress when a repo separates roadmap plans from tooling/other plans.
- **Brief-first Needs Me & Active Agents:** Surfaces human-readable chat briefs (latest focus / conversation summary / cleaned first prompt) instead of raw session hashes, with deterministic + optional LLM deduplication so already-answered questions stay out of your inbox.
- **Interactive Terminal TUI (`cos watch`):** Navigate `ALERTS`, `NEEDS ME`, and `ACTIVE AGENTS` with arrow keys, dismiss stale alerts (persisted by underlying cause fingerprint so `52h → 53h` doesn't re-trigger), restore cleared alerts, filter by harness (`Claude` / `AGY`) or feature, and press `Enter` to open the exact chat (`claude --resume <id>` in a new macOS Terminal window/tab or `conversation://<id>` for Antigravity).
- **Browser Cockpit (`cos open`):** Full-parity localhost web UI (`http://127.0.0.1:4848`) with live SSE updates, docked reply pane, expandable ticket lists, PR merge with CI guard, harness/feature filters, and alert dismissal.
- **Local-only security:** Binds strictly to `127.0.0.1` with Host-header DNS-rebinding checks, constant-time Bearer token auth, and same-origin mutation guards.

## Quickstart

```bash
pnpm install
pnpm build

# Interactive terminal cockpit (default repo = current directory)
cos watch

# Scope a dedicated terminal to one harness or feature
cos watch --harness claude
cos watch --harness agy --feature "Siri capture"

# Open the browser cockpit
cos open

# One-shot terminal brief
cos brief

# Install Claude Code hooks, /cos command, and MCP server config
cos init
```

## Terminal TUI Keybindings

| Key | Action |
|---|---|
| `↑` / `↓` (or `k` / `j`) | Move selection across Alerts, Needs Me, and Active Agents |
| `Enter` | Open selected chat (Claude Code in new Terminal tab/window; Antigravity `conversation://` + clipboard) |
| `d` / `Backspace` | Dismiss selected Alert (by cause fingerprint) or Needs Me item |
| `u` | Restore all dismissed alerts for the current repo |
| `h` | Cycle harness filter (`ALL` → `CLAUDE` → `AGY`) |
| `f` | Cycle feature/plan filter |
| `p` | Switch registered repository |
| `o` | Open Browser Cockpit for the active repository |
| `r` | Refresh snapshot |
| `q` / `Ctrl+C` | Quit |

## Architecture

```mermaid
flowchart LR
    subgraph Sources["Local Sources"]
        CC["Claude Code JSONL & Hooks"]
        AGY["Antigravity Transcripts & LS"]
        GIT["Git Worktrees, Branches & gh PRs"]
        DOCS["docs/plans/*-tickets & TRACKER"]
    end

    subgraph Daemon["Local Daemon (127.0.0.1:4848)"]
        COL["Collectors"]
        AGG["CosAggregator & Rework Engine"]
        DEDUP["DedupEngine (~/.cos-dash)"]
        HTTP["HTTP API + SSE Stream"]
    end

    subgraph Clients["Cockpit Clients"]
        TUI["Terminal TUI (cos watch)"]
        WEB["Browser Cockpit (cos open)"]
        MCP["MCP Server (cos mcp)"]
    end

    CC --> COL
    AGY --> COL
    GIT --> COL
    DOCS --> COL
    COL --> AGG
    AGG <--> DEDUP
    AGG --> HTTP
    HTTP <--> TUI
    HTTP <--> WEB
    AGG --> MCP
```

## Development

```bash
# Run unit & integration tests
pnpm test

# Typecheck & build CLI + Web UI
pnpm build
```
