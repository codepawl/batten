import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { buildXtermTheme, resolveMonoFontFamily } from "../lib/xterm-theme";

export interface XtermController {
  write: (chunk: string) => void;
  clear: () => void;
  focus: () => void;
  fit: () => { cols: number; rows: number } | null;
  getDimensions: () => { cols: number; rows: number };
}

interface XtermViewProps {
  onData: (data: string) => void;
  onResize: (cols: number, rows: number) => void;
  onReady: (api: XtermController) => void;
}

export function XtermView(props: XtermViewProps) {
  let hostRef: HTMLDivElement | undefined;
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);

  onMount(() => {
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    let colorSchemeQuery: MediaQueryList | null = null;
    let onColorSchemeChange: (() => void) | null = null;
    let resizeTimer: number | null = null;
    let disposeTerminal: (() => void) | null = null;

    void (async () => {
      try {
        const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
          import("@xterm/addon-web-links"),
          import("@xterm/xterm/css/xterm.css"),
        ]);

        if (disposed || !hostRef) {
          return;
        }

        const terminal = new Terminal({
          cursorBlink: true,
          fontSize: 12,
          lineHeight: 1.32,
          scrollback: 5000,
          allowProposedApi: true,
          convertEol: false,
          theme: buildXtermTheme(),
          fontFamily: resolveMonoFontFamily(),
        });

        const fitAddon = new FitAddon();
        const webLinksAddon = new WebLinksAddon((_event, uri) => {
          window.open(uri, "_blank", "noopener,noreferrer");
        });
        terminal.loadAddon(fitAddon);
        terminal.loadAddon(webLinksAddon);

        terminal.open(hostRef);

        // Try GPU WebGL renderer for crisp 60fps truecolor animations; fall back silently if unavailable.
        let webglAddon: { dispose: () => void; onContextLoss: (cb: () => void) => void } | null = null;
        try {
          const { WebglAddon } = await import("@xterm/addon-webgl");
          if (!disposed) {
            const candidate = new WebglAddon();
            candidate.onContextLoss(() => {
              try {
                candidate.dispose();
              } catch {
                // Ignore context-loss dispose error.
              }
              if (webglAddon === candidate) {
                webglAddon = null;
              }
            });
            terminal.loadAddon(candidate);
            webglAddon = candidate;
          }
        } catch {
          // Graceful fallback to xterm's default DOM/Canvas renderer.
        }

        const fitAndMeasure = (): { cols: number; rows: number } | null => {
          if (disposed || !hostRef || hostRef.clientWidth < 40 || hostRef.clientHeight < 32) {
            return null;
          }
          try {
            fitAddon.fit();
            return { cols: terminal.cols, rows: terminal.rows };
          } catch {
            return null;
          }
        };

        const applyTheme = () => {
          if (disposed) {
            return;
          }
          const nextTheme = buildXtermTheme();
          terminal.options.theme = nextTheme;
          terminal.options.fontFamily = resolveMonoFontFamily();
          if (hostRef) {
            hostRef.style.backgroundColor = nextTheme.background ?? "";
          }
        };
        applyTheme();

        // Match desktop terminal clipboard UX: Ctrl+C copies when text is selected, else sends SIGINT.
        terminal.attachCustomKeyEventHandler((event) => {
          if (event.type !== "keydown") {
            return true;
          }
          const isMod = event.ctrlKey || event.metaKey;
          if (isMod && event.key.toLowerCase() === "c" && (event.shiftKey || terminal.hasSelection())) {
            const selected = terminal.getSelection();
            if (selected) {
              void navigator.clipboard?.writeText(selected).catch(() => {});
              return false;
            }
          }
          if (isMod && event.shiftKey && event.key.toLowerCase() === "v") {
            void navigator.clipboard
              ?.readText()
              .then((text) => {
                if (text && !disposed) {
                  props.onData(text);
                }
              })
              .catch(() => {});
            return false;
          }
          return true;
        });

        const dataSub = terminal.onData((data) => {
          if (!disposed) {
            props.onData(data);
          }
        });
        const resizeSub = terminal.onResize(({ cols, rows }) => {
          if (!disposed) {
            props.onResize(cols, rows);
          }
        });

        fitAndMeasure();

        resizeObserver = new ResizeObserver(() => {
          if (resizeTimer !== null) {
            window.clearTimeout(resizeTimer);
          }
          resizeTimer = window.setTimeout(() => {
            resizeTimer = null;
            fitAndMeasure();
          }, 40);
        });
        resizeObserver.observe(hostRef);

        themeObserver = new MutationObserver(() => {
          applyTheme();
        });
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["data-theme"],
        });

        if (typeof window.matchMedia === "function") {
          colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
          onColorSchemeChange = () => applyTheme();
          colorSchemeQuery.addEventListener("change", onColorSchemeChange);
        }

        const controller: XtermController = {
          write: (chunk) => {
            if (!disposed) {
              terminal.write(chunk);
            }
          },
          clear: () => {
            if (!disposed) {
              terminal.clear();
            }
          },
          focus: () => {
            if (!disposed) {
              terminal.focus();
            }
          },
          fit: fitAndMeasure,
          getDimensions: () => ({
            cols: Math.max(20, terminal.cols || 100),
            rows: Math.max(5, terminal.rows || 24),
          }),
        };

        disposeTerminal = () => {
          dataSub.dispose();
          resizeSub.dispose();
          try {
            webglAddon?.dispose();
          } catch {
            // Ignore dispose errors.
          }
          terminal.dispose();
        };

        setLoading(false);
        props.onReady(controller);
      } catch (error) {
        if (!disposed) {
          setLoading(false);
          setLoadError(error instanceof Error ? error.message : "Failed to initialize terminal");
        }
      }
    })();

    onCleanup(() => {
      disposed = true;
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      if (colorSchemeQuery && onColorSchemeChange) {
        colorSchemeQuery.removeEventListener("change", onColorSchemeChange);
      }
      disposeTerminal?.();
    });
  });

  return (
    <div class="batten-xterm-host relative flex-1 min-h-0 w-full overflow-hidden">
      <div ref={hostRef} class="w-full h-full" />
      <Show when={loading()}>
        <div class="absolute inset-0 flex items-center justify-center text-[11.5px] font-mono text-muted pointer-events-none">
          Loading terminal...
        </div>
      </Show>
      <Show when={loadError()}>
        <div class="absolute inset-0 flex items-center justify-center p-4 text-[12px] font-mono text-bad">
          {loadError()}
        </div>
      </Show>
    </div>
  );
}
