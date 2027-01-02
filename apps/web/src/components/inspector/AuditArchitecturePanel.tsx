import { createMemo, For, Show } from "solid-js";
import type { AuditSnapshot } from "../../lib/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui";

function levelClass(level: "high" | "medium" | "low"): string {
  if (level === "high") return "text-bad";
  if (level === "medium") return "text-warn";
  return "text-muted";
}

function formatPruneAction(action: "delete" | "merge" | "offload" | "lazy_load"): string {
  switch (action) {
    case "delete":
      return "Delete";
    case "merge":
      return "Merge";
    case "offload":
      return "Offload";
    case "lazy_load":
      return "Lazy-load";
  }
}

export function AuditArchitecturePanel(props: {
  snapshot: AuditSnapshot | null | undefined;
  onOpenFile: (file: string, line?: number) => void;
}) {
  const graph = createMemo(() => props.snapshot?.repoGraph ?? null);
  const report = createMemo(() => props.snapshot?.architectureReport ?? null);

  const graphIssueTotal = createMemo(() => {
    const g = graph();
    if (!g) return 0;
    return (
      g.orphanFiles.length +
      g.unusedExports.length +
      g.unusedDependencies.length +
      g.wiringGaps.length
    );
  });

  const defaultReportTab = createMemo(() => {
    const r = report();
    if (!r) return "wiring";
    if (r.wiringGaps.length > 0) return "wiring";
    if (r.pruneAndOffload.length > 0) return "prune";
    if (r.systemOptimizations.length > 0) return "optimize";
    return "features";
  });

  return (
    <Show when={graph() || report()}>
      <div class="flex flex-col gap-2.5">
        <Show when={graph()}>
          {(g) => (
            <div class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <span class="text-[12px] font-semibold text-fg">Repo Graph</span>
                <span class="font-mono text-[11px] text-muted tabular-nums">
                  {g().scannedFiles} files, {Math.round(g().durationMs)}ms
                </span>
              </div>

              <div class="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px]">
                <span class={g().orphanFiles.length > 0 ? "text-warn" : "text-muted"}>
                  Orphans{" "}
                  <span class="font-mono font-medium tabular-nums">
                    {g().orphanFiles.length}
                  </span>
                </span>
                <span class="text-muted">
                  Unused exports{" "}
                  <span class="font-mono font-medium text-fg tabular-nums">
                    {g().unusedExports.length}
                  </span>
                </span>
                <span class={g().unusedDependencies.length > 0 ? "text-warn" : "text-muted"}>
                  Unused deps{" "}
                  <span class="font-mono font-medium tabular-nums">
                    {g().unusedDependencies.length}
                  </span>
                </span>
                <span class={g().wiringGaps.length > 0 ? "text-warn" : "text-muted"}>
                  Wiring gaps{" "}
                  <span class="font-mono font-medium tabular-nums">
                    {g().wiringGaps.length}
                  </span>
                </span>
              </div>

              <Show when={graphIssueTotal() > 0}>
                <details class="group">
                  <summary class="list-none [&::-webkit-details-marker]:hidden inline-flex items-center gap-1.5 cursor-pointer select-none text-[11.5px] font-medium text-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-control py-0.5 pr-1">
                    <svg
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.6"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      class="w-3.5 h-3.5 shrink-0 transition-transform duration-150 group-open:rotate-90"
                      aria-hidden="true"
                    >
                      <path d="M6 4l4 4-4 4" />
                    </svg>
                    <span>Inspect static graph signals</span>
                  </summary>

                  <div class="mt-2 flex flex-col gap-2 text-[11.5px]">
                    <Show when={g().orphanFiles.length > 0}>
                      <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1">
                        <span class="font-medium text-fg">
                          Orphan files ({g().orphanFiles.length})
                        </span>
                        <div class="flex flex-col gap-0.5">
                          <For each={g().orphanFiles.slice(0, 10)}>
                            {(item) => (
                              <button
                                type="button"
                                onClick={() => props.onOpenFile(item.path, 1)}
                                class="w-fit max-w-full truncate text-left font-mono text-[11px] text-muted hover:text-fg hover:underline underline-offset-2 tabular-nums"
                                title={item.reason}
                              >
                                {item.path} ({item.loc} LOC)
                              </button>
                            )}
                          </For>
                        </div>
                      </div>
                    </Show>

                    <Show when={g().wiringGaps.length > 0}>
                      <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1">
                        <span class="font-medium text-fg">
                          Static wiring gaps ({g().wiringGaps.length})
                        </span>
                        <div class="flex flex-col gap-1">
                          <For each={g().wiringGaps.slice(0, 12)}>
                            {(gap) => (
                              <div class="flex flex-col gap-0.5">
                                <div class="flex items-center gap-2 flex-wrap">
                                  <span class="font-mono text-[11px] font-medium text-warn">
                                    {gap.target}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => props.onOpenFile(gap.definedIn, 1)}
                                    class="font-mono text-[10.5px] text-muted hover:text-fg hover:underline underline-offset-2 truncate"
                                  >
                                    {gap.definedIn}
                                  </button>
                                </div>
                                <span class="text-[11px] text-muted leading-snug">
                                  {gap.detail}
                                </span>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>
                    </Show>

                    <Show when={g().unusedDependencies.length > 0}>
                      <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1">
                        <span class="font-medium text-fg">
                          Unused dependencies ({g().unusedDependencies.length})
                        </span>
                        <div class="flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-muted">
                          <For each={g().unusedDependencies.slice(0, 12)}>
                            {(dep) => (
                              <span>
                                {dep.name} ({dep.manifest})
                              </span>
                            )}
                          </For>
                        </div>
                      </div>
                    </Show>

                    <Show when={g().unusedExports.length > 0}>
                      <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1">
                        <span class="font-medium text-fg">
                          Unused exports ({g().unusedExports.length})
                        </span>
                        <div class="flex flex-col gap-0.5">
                          <For each={g().unusedExports.slice(0, 10)}>
                            {(exp) => (
                              <button
                                type="button"
                                onClick={() => props.onOpenFile(exp.file, exp.line)}
                                class="w-fit max-w-full truncate text-left font-mono text-[11px] text-muted hover:text-fg hover:underline underline-offset-2 tabular-nums"
                              >
                                {exp.symbol} ({exp.file}:{exp.line})
                              </button>
                            )}
                          </For>
                          <Show when={g().unusedExports.length > 10}>
                            <span class="text-[10.5px] text-subtle">
                              +{g().unusedExports.length - 10} more unused exports
                            </span>
                          </Show>
                        </div>
                      </div>
                    </Show>
                  </div>
                </details>
              </Show>
            </div>
          )}
        </Show>

        <Show when={report()}>
          {(r) => (
            <div class="rounded-card border border-line bg-surface p-3 flex flex-col gap-2.5">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <span class="text-[12px] font-semibold text-fg">Architect Review</span>
                <span class="font-mono text-[11px] text-muted truncate max-w-[200px]">
                  {r().model}
                </span>
              </div>

              <Show when={r().summary}>
                <p class="text-[12px] text-fg/90 leading-relaxed">{r().summary}</p>
              </Show>

              <Tabs defaultValue={defaultReportTab()} class="w-full">
                <TabsList class="w-full flex flex-wrap gap-1 h-auto bg-surface-2/80 p-0.5 rounded-control">
                  <TabsTrigger
                    value="wiring"
                    class="flex-1 min-w-[70px] text-[11px] px-2 py-1 rounded-[6px] tabular-nums"
                  >
                    Wiring ({r().wiringGaps.length})
                  </TabsTrigger>
                  <TabsTrigger
                    value="prune"
                    class="flex-1 min-w-[70px] text-[11px] px-2 py-1 rounded-[6px] tabular-nums"
                  >
                    Prune ({r().pruneAndOffload.length})
                  </TabsTrigger>
                  <TabsTrigger
                    value="optimize"
                    class="flex-1 min-w-[74px] text-[11px] px-2 py-1 rounded-[6px] tabular-nums"
                  >
                    Optimize ({r().systemOptimizations.length})
                  </TabsTrigger>
                  <TabsTrigger
                    value="features"
                    class="flex-1 min-w-[74px] text-[11px] px-2 py-1 rounded-[6px] tabular-nums"
                  >
                    Features ({r().featureProposals.length})
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="wiring" class="mt-2 flex flex-col gap-1.5">
                  <Show
                    when={r().wiringGaps.length > 0}
                    fallback={
                      <span class="text-[11.5px] text-subtle py-1">
                        No cross-layer wiring gaps flagged.
                      </span>
                    }
                  >
                    <For each={r().wiringGaps}>
                      {(item) => (
                        <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1 text-[11.5px]">
                          <div class="flex items-start justify-between gap-2">
                            <span class="font-medium text-fg leading-snug">{item.title}</span>
                            <span
                              class={`font-mono text-[10.5px] font-semibold shrink-0 ${levelClass(item.severity)}`}
                            >
                              {item.severity}
                            </span>
                          </div>
                          <span class="text-[11px] text-muted leading-snug">{item.evidence}</span>
                          <span class="text-[11px] text-fg/85 leading-snug">
                            Next: {item.recommendation}
                          </span>
                          <Show when={item.modules.length > 0}>
                            <div class="flex flex-wrap gap-x-2 gap-y-0.5 pt-0.5">
                              <For each={item.modules.slice(0, 4)}>
                                {(mod) => (
                                  <button
                                    type="button"
                                    onClick={() => props.onOpenFile(mod, 1)}
                                    class="font-mono text-[10.5px] text-muted hover:text-fg hover:underline underline-offset-2 truncate max-w-full"
                                  >
                                    {mod}
                                  </button>
                                )}
                              </For>
                            </div>
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </TabsContent>

                <TabsContent value="prune" class="mt-2 flex flex-col gap-1.5">
                  <Show
                    when={r().pruneAndOffload.length > 0}
                    fallback={
                      <span class="text-[11.5px] text-subtle py-1">
                        No dead code or offload targets flagged.
                      </span>
                    }
                  >
                    <For each={r().pruneAndOffload}>
                      {(item) => (
                        <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1 text-[11.5px]">
                          <div class="flex items-start justify-between gap-2">
                            <span class="font-medium text-fg leading-snug">{item.title}</span>
                            <span class="font-mono text-[10.5px] shrink-0 flex items-center gap-1.5">
                              <span class="text-muted">{formatPruneAction(item.action)}</span>
                              <span class={`font-semibold ${levelClass(item.impact)}`}>
                                {item.impact}
                              </span>
                            </span>
                          </div>
                          <span class="text-[11px] text-muted leading-snug">{item.evidence}</span>
                          <Show when={item.targets.length > 0}>
                            <div class="flex flex-wrap gap-x-2 gap-y-0.5 pt-0.5">
                              <For each={item.targets.slice(0, 4)}>
                                {(target) => (
                                  <button
                                    type="button"
                                    onClick={() => props.onOpenFile(target, 1)}
                                    class="font-mono text-[10.5px] text-muted hover:text-fg hover:underline underline-offset-2 truncate max-w-full"
                                  >
                                    {target}
                                  </button>
                                )}
                              </For>
                            </div>
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </TabsContent>

                <TabsContent value="optimize" class="mt-2 flex flex-col gap-1.5">
                  <Show
                    when={r().systemOptimizations.length > 0}
                    fallback={
                      <span class="text-[11.5px] text-subtle py-1">
                        No system-level optimizations flagged.
                      </span>
                    }
                  >
                    <For each={r().systemOptimizations}>
                      {(item) => (
                        <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1 text-[11.5px]">
                          <div class="flex items-start justify-between gap-2">
                            <span class="font-medium text-fg leading-snug">{item.title}</span>
                            <span
                              class={`font-mono text-[10.5px] font-semibold shrink-0 ${levelClass(item.impact)}`}
                            >
                              {item.impact}
                            </span>
                          </div>
                          <span class="text-[11px] text-muted leading-snug">{item.evidence}</span>
                          <span class="text-[11px] text-fg/85 leading-snug">
                            Fix: {item.recommendation}
                          </span>
                          <Show when={item.modules.length > 0}>
                            <div class="flex flex-wrap gap-x-2 gap-y-0.5 pt-0.5">
                              <For each={item.modules.slice(0, 4)}>
                                {(mod) => (
                                  <button
                                    type="button"
                                    onClick={() => props.onOpenFile(mod, 1)}
                                    class="font-mono text-[10.5px] text-muted hover:text-fg hover:underline underline-offset-2 truncate max-w-full"
                                  >
                                    {mod}
                                  </button>
                                )}
                              </For>
                            </div>
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </TabsContent>

                <TabsContent value="features" class="mt-2 flex flex-col gap-1.5">
                  <Show
                    when={r().featureProposals.length > 0}
                    fallback={
                      <span class="text-[11.5px] text-subtle py-1">
                        No feature proposals generated.
                      </span>
                    }
                  >
                    <For each={r().featureProposals}>
                      {(item) => (
                        <div class="rounded-control bg-surface-2/55 px-2.5 py-2 flex flex-col gap-1 text-[11.5px]">
                          <div class="flex items-start justify-between gap-2">
                            <span class="font-medium text-fg leading-snug">{item.title}</span>
                            <span
                              class={`font-mono text-[10.5px] font-semibold shrink-0 ${levelClass(item.leverage)}`}
                            >
                              {item.leverage}
                            </span>
                          </div>
                          <span class="text-[11px] text-muted leading-snug">{item.userPain}</span>
                          <span class="text-[11px] text-fg/85 leading-snug">
                            Scope: {item.minimalScope}
                          </span>
                          <Show when={item.connectsModules.length > 0}>
                            <div class="flex flex-wrap gap-x-2 gap-y-0.5 pt-0.5">
                              <For each={item.connectsModules.slice(0, 4)}>
                                {(mod) => (
                                  <span class="font-mono text-[10.5px] text-muted truncate max-w-full">
                                    {mod}
                                  </span>
                                )}
                              </For>
                            </div>
                          </Show>
                        </div>
                      )}
                    </For>
                  </Show>
                </TabsContent>
              </Tabs>
            </div>
          )}
        </Show>
      </div>
    </Show>
  );
}
