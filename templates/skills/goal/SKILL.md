---
name: goal
description: Verified goal-driven execution with strict test integrity and contradiction escape hatch.
---

# Goal Playbook

1. Reproduce the failure or verify the baseline command output before editing.
2. Work in focused rounds (`<= 3` rounds) using deterministic verification after every edit.
3. Never modify pre-existing test assertions or oracle files to make a failing check pass.
4. If requirements are contradictory, underspecified, or conflict with existing tests, STOP and report the exact contradiction.
5. Report completion only after the final edit has a fresh passing verification command output.
