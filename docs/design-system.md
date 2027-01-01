# Batten UI and UX Design System

This document locks the visual and interaction standards for `batten`. It extends the local vendored CodePawl theme (`~/Documents/brand/theme/DESIGN.md`, synced into `apps/web/src/styles/brand-tokens.css` and `brand-tailwind.css` via `sync-theme.mjs`) and pairs with **Solid UI / `solidcn`** (Kobalte + corvu + Tailwind v4) for shared interactive components. Follow these rules on every UI change so screens stay consistent over time.

## 1. Visual Identity and Color Roles

- Use achromatic chrome across light (`#fafafa`) and dark (`#111114`) canvases.
- Reserve semantic colors (`ok`, `warn`, `bad`, `info`) for real runtime state, diffs, and validation messages.
- Do not add decorative pill badges, grey square icon tiles, or colored status dots on static labels.
- Do not use orange fills, orange CTAs, or orange focus rings in application chrome.
- Style primary brand actions as monochrome pills (`999px` radius, high-contrast foreground and background).
- Render brand marks bare, without tile backgrounds or drop shadows.

## 2. Shell and Spatial Hierarchy

The application uses three clear scopes from left to right.

| Pane | Scope | Contents |
| --- | --- | --- |
| Left Sidebar | Application | Projects, general conversations, and search entry points |
| Center Canvas | Active Task | New thread landing view, active chat stream, and prompt composer |
| Right Inspector | Active Session | Diffs, traces, files, and escalated interactive widgets |

- Allow users to drag the inner edge of both side panels to resize them.
- Clamp panel widths between their minimum and maximum limits so the Center Canvas remains usable.
- Hide a side panel automatically when the user drags it past the collapse threshold.
- On narrow viewports, collapse the Left Sidebar before the Right Inspector. Users keep their active session tools visible first.
- Show one side panel at a time on compact screens.
- Hide contextual Inspector tabs (`Tasks`, `Widget`, `Subagents`, `File`) when empty. Show them automatically when active or opened from `+`.
- Right Inspector supports browser-style tabs, including up to 8 open file tabs at once.
- Clicking `+` or pressing `Ctrl+T` opens a `New Tab` replaced in-place when you pick a destination.
- Middle-click or the inline `×` closes unpinned tabs. Closing the final tab collapses the Right Inspector.
- Right-click a tab for `Reload`, `Pin`/`Unpin`, `Move Left`/`Right`, file actions, and close options. Right-click empty strip space for `New Tab`, `Reopen Closed Tab`, and `Reset Default Tabs`.

## 3. Topbar Contract

Keep the topbar at `44px` height with three groups and zero vertical divider lines. Separate groups with whitespace (`ml-1.5` before desktop window controls).

| Zone | Exact Order and Alignment |
| --- | --- |
| Left cluster | App Menu, Back, Forward, Left Sidebar Toggle |
| Center | Search pill centered against the Center Canvas, not the full window width |
| Right cluster | Open Folder, Terminal, More (thread active), Right Inspector Toggle, whitespace gap, Desktop Window Controls |

- Keep the Left Sidebar Toggle immediately to the right of the Back and Forward pair.
- Keep all icon buttons inside the topbar at `28px x 28px` (`w-7 h-7`) with `16px` (`w-4 h-4`) icons.
- Disable thread-scoped controls (`Terminal`, `Inspector`) when no thread is open.
- Wire mouse back and forward buttons to the same navigation history as the topbar arrows.

## 4. Surfaces, Borders, and Concentric Radii

- Apply a single-border rule to every nested container. Do not stack bordered cards inside bordered cards.
- When the composer sits inside the bordered `NewThreadView` tray, omit the inner composer border and inner focus border.
- When the composer stands alone at the bottom of `ChatCanvas`, show one `1px` `line` border with a soft viewport shadow.
- Keep inner radii concentric with their container (`inner = outer - padding`). For example, a `12px` card with `4px` padding wraps `8px` rows.
- Reserve translucent glass (`blur` up to `14px` to `16px`, specular border, ring, shadow) for floating overlays, menus, and popovers. Do not apply glass to reading canvases or stack glass on glass.
- Do not render `<hr>` horizontal divider elements. Separate sections with spacing or subtle tinted wells.

## 5. Typography and Optical Alignment

- Use self-hosted `Pawl Sans` (vendored via `sync-theme.mjs` with fixed Vietnamese `hookAbove` and metric-matched CJK fallback stack: Sarasa UI / OS CJK / Noto Sans CJK) for UI and prose. Use `Pawl Mono` with `tabular-nums` and `calt` ligatures for paths, code, shortcuts, counts, and usage metrics.
- Use the app type scale below.

| Size | Role |
| --- | --- |
| `11px` | Section captions |
| `12px` | Compact menus and metadata |
| `12.5px` | Secondary controls |
| `13.5px` | Composer and body controls |
| `15px` | Dialog titles |
| `24px` to `28px` | Landing headings |
- In the Left Sidebar, keep project folder labels lighter (`muted` or secondary weight) than conversation titles (`fg`).
- Omit decorative left icons on conversation rows.
- Never place an `<svg>` icon inside a `flex items-baseline` group, because browsers align text to the bottom of the SVG. Wrap icons and text inside an outer `flex items-center` row, and keep only text nodes inside `items-baseline`.
- Use `overflow-x: clip` (not `overflow: hidden`) on truncated text inside baseline-aligned rows so descenders and vertical rhythm stay intact.
- Give peer controls on the same row identical height, icon scale, and visual weight. For example, sort and create buttons beside section headers must share the same size.
- Vertically center the composer model and effort trigger against the `+` and send buttons (`0px` center offset). Keep its chevron subtle and always visible.

## 6. Component Density and Interaction Standards

### Floating Menus and Context Menus

All floating menus, submenus, dropdown lists, and quick-add popovers share one compact geometry.

| Property | Standard Value |
| --- | --- |
| Surface | `rounded-card` (`12px`), `bg-surface`, glass border, subtle ring, `shadow-glass` |
| Outer padding | `4px` (`p-1`) |
| Row spacing | `2px` (`gap-0.5`) |
| Row shape | `rounded-control` (`8px`), `px-2 py-1`, `min-h-[26px]` |
| Row font | `12px` (`text-[12px]`), line height `1.25` |
| Row icon | `14px x 14px` (`w-3.5 h-3.5`), `gap-2` to label |
| Submenu chevron | `12px x 12px` (`w-3 h-3`), muted color |
| Menu width | `186px` primary context menu, `164px` compact submenu, `184px` fork menu, `196px` quick-add popover |
| Destructive well | Subtle `bg-surface-2/45` group with `bad` text for delete or archive actions |

### Controls and Popovers

- Clear hover background and border highlights on a menu trigger after the user clicks it to open the menu. Show active state only when a panel stays open as a toggle.
- Render select dropdowns in a viewport portal. Flip them upward when space below is tight, and apply a thin scrollbar when the list overflows.
- When the model selector opens, scroll the active model into view immediately.
- Show account quota usage at the provider level, not duplicated on individual model rows.
- Keep `Settings` in a stable master-detail layout with providers or categories on the left and details on the right. Show only controls that apply to the selected option.
- Use custom checkboxes matching the theme tokens instead of raw browser defaults.

## 7. Chat Stream, Markdown, and 3-Tier Widgets

- Render Markdown tables, math formulas, and inline formatting live while streaming. Do not flash raw pipe or delimiter characters.
- Give tables generous vertical spacing above and below surrounding paragraphs.
- Auto-scroll to follow live output only while the user is near the bottom. Stop auto-scrolling immediately if the user scrolls upward.
- Organize chat widgets into three tiers:
  - Tier 1 native widgets render structured JSON for KPI strips, comparison tables, decision matrices, charts, and checklists.
  - Asking panels always include an `"Other"` free-text option. After submit, lock and collapse the prompt into a one-line reopenable summary chip.
  - Tier 3 sandboxed MCP apps run isolated with live light and dark theme token sync.
- Cap inline widgets at `450px` height and at most two primary actions, with no nested vertical scrollbars.
- Escalate wide tables (more than four columns or options), multi-tab views, or widgets taller than `450px` to the `Widget` tab in the Right Inspector. Leave a compact reopen card inside the chat stream.

## 8. Motion, Loading, and Feedback

- Animate only GPU-friendly properties (`transform` and `opacity`). Avoid layout thrashing transitions.
- Respect `prefers-reduced-motion` across all animations and dynamic effects.
- Show subtle loading skeletons or cached data when switching sessions or waiting for usage figures so panels do not jump.
- Place application-level notices, toasts, and reload banners in a single top-center slot right below the search bar (centered over the active Center Canvas). Place thread-level notices and queue banners above the composer.
- Keep queued or interrupted turn banners concise and clear without long instructional paragraphs.
- Reserve dynamic dither indicators for active streaming states to keep idle UI calm and efficient.

## 9. Anti-Drift Visual QA Gate

Run this checklist before shipping any UI change.

1. Confirm zero stacked borders (single-border rule) and zero `<hr>` or topbar vertical dividers.
2. Confirm floating menus match the compact `p-1`, `min-h-[26px]`, `12px`, `14px`-icon spec.
3. Confirm icons sit outside `flex items-baseline` text groups and peer buttons share equal sizing.
4. Confirm focus states stay clean after mouse clicks (`:focus-visible` only, zero stray browser outlines).
5. Confirm both light and dark themes render cleanly at desktop (`1280x720`) and mobile (`390x844`) viewports.
6. Confirm live Playwright checks report zero console errors, zero page errors, and clean `ui-probe` output.
