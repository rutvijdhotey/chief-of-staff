# Chief of Staff Dashboard: Project Tracker

## 1. Current phase

**Phase:** v1 + D13 Live & Dogfooded on `main` (Post-Dogfood Polish)
**Next free IDs:** Decision `D14`, Idea `F6`

## 2. Documents

- `docs/ARCHITECTURE.md` — architecture decisions (`D1`–`D13`) and system overview
- `docs/REQUIREMENTS.md` — functional (`FR-*`) and non-functional (`NFR-*`) requirements
- `docs/FUTURE-IDEAS.md` — parked out-of-scope ideas (`F1`–`F5`)
- `docs/specs/2026-12-12-chief-of-staff-dashboard-design.md` — approved full design spec
- `docs/plans/2026-12-12-chief-of-staff-dashboard.md` — 8-task TDD implementation plan
- `prototype/cos-dashboard-prototype.html` — throwaway 3-variant UI prototype (Variant C won; primary source reference only)
- `docs/handoffs/` — session handoff prompts

## 3. Open decisions

None.

## 4. Decided

Decided: D1, D2, D3, D4, D5, D6, D7, D8, D9, D10, D11, D12, D13. See `docs/ARCHITECTURE.md` §1 for full details.

## 5. Plans

| Plan | Branch | Status | Tickets |
|---|---|---|---|
| `docs/plans/2026-12-12-chief-of-staff-dashboard.md` | `main` (merged from `build/cos-v1`) | Done (Tasks 1–8, browser verified, security + adversarial reviews fixed) | Executed inline (`executing-plans`) |
| `docs/plans/d13-and-minors-tickets/README.md` | `main` (merged from `feat/d13-and-minors`) | Done (Tickets 01–04, 37/37 tests passing, security + adversarial reviews passed) | 4/4 Done |

## 6. Next actions

- [ ] Post-dogfood UX/collector polish on a feature branch (handoff: `docs/handoffs/2026-12-12-dogfood-polish-and-remote.md`): sync `?repo=` via `history.replaceState` on project switch (`web/main.ts`), enrich Antigravity session titles/work-type (`src/collectors/antigravity.ts`), and compact empty docked reply pane (`web/styles.css`).
- [ ] Optional: configure private GitHub remote (`gh repo create`) to test live 24h PR Command & `ghMilestones` end-to-end.

## Changelog

| Date | Summary |
|---|---|
| 2026-12-12 | Initialized project docs, recorded D1–D12, copied winning Variant C prototype, approved design spec, and 8-task implementation plan; saved handoff for implementation chat. |
| 2026-12-12 | Implemented Chief of Staff v1 (Tasks 1–8) on `build/cos-v1`, visually verified Variant C cockpit in browser, ran `security-reviewer` and `adversarial-reviewer`, fixed all Critical/High/Important/Medium findings via TDD (29/29 tests passing, `tsc` + `vite build` clean). |
| 2026-12-12 | D13: multi-repo registration via authenticated `POST /api/projects` + `~/.cos-dash/projects.json`. |
| 2026-12-12 | Merged `build/cos-v1` and `feat/d13-and-minors` (Tickets 01–04: D13 registry + `/api/projects`, `ghMilestones` + Antigravity brain watcher, shared collector helpers, `/cos` Claude Code slash command) into `main` (37/37 tests, security + adversarial reviews passed); linked `/opt/homebrew/bin/cos`, ran `cos init`, and browser-dogfooded multi-repo switching (`Harness` ↔ `chief-of-staff`). |
