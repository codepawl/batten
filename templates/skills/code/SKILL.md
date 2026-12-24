---
name: code
description: Surgical read-before-edit coding workflow with 2-tier Sibling Pattern Sweep and real verification.
---

# Code Playbook

1. Read the target file and its direct callers before editing.
2. Keep diffs minimal, typed, and aligned with existing repo patterns.
3. **2-Tier Sibling Pattern Sweep** whenever changing a repeated UI control, helper, or API pattern:
   - Run `grep` to find sibling call sites across the codebase.
   - Auto-sync siblings inside the same component or module when behavior is identical.
   - If siblings span other screens or modules, list the exact matches and ask the user once before sweeping broadly.
4. Run the real build, typecheck, and targeted tests after the final edit.
5. Never weaken existing tests or silently delete failing assertions.
