Implement Chief of Staff Dashboard v1 (Approach 1 + Variant C Terminal Cockpit) from the approved spec and 8-task plan. Branch: create build/cos-v1 from main.

Read first:
- python3 -I scripts/docs.py TRACKER 1 3 5 6
- python3 -I scripts/docs.py D1-D12
- docs/plans/2026-12-12-chief-of-staff-dashboard.md
- docs/specs/2026-12-12-chief-of-staff-dashboard-design.md

State: last commit bd7ceb6 on main, next decision D13, next idea F6. Winning UI reference: prototype/cos-dashboard-prototype.html?variant=C (throwaway).

Do, in order:
1. Create branch build/cos-v1 from main.
2. Confirm Native (executing-plans, recommended) vs Subagent-driven, or turn the plan into thin tickets with to-tickets if desired, then execute Tasks 1-8 TDD-first.
3. Visually verify the production Variant C cockpit in the browser (Task 7).
4. Run security-reviewer and adversarial-reviewer before wrapping up (covers 127.0.0.1 auth, gh pr merge, and ~/.claude/settings.json hooks).

Skills/Agents: executing-plans (or subagent-driven-development), to-tickets, security-reviewer, adversarial-reviewer, browser.
End by running the handoff skill.
