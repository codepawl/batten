import { createMemo, Match, Show, Switch } from "solid-js";
import { FILE_BRAND_PATHS, type FileBrandKind } from "../lib/file-brand-paths";
import { getFileIconMeta } from "../lib/file-icons";

interface FileTypeIconProps {
  path: string;
  class?: string;
}

export function FileTypeIcon(props: FileTypeIconProps) {
  const meta = createMemo(() => getFileIconMeta(props.path));

  return (
    <Show
      when={meta().mode === "fill"}
      fallback={
        <svg
          class={`${props.class ?? "w-3.5 h-3.5 shrink-0"} ${meta().toneClass}`}
          data-file-icon={meta().kind}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <Switch
            fallback={
              <>
                <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
                <polyline points="14 2 14 8 20 8" />
              </>
            }
          >
            <Match when={meta().kind === "rust"}>
              <circle cx="12" cy="12" r="7.2" />
              <path d="M12 2v2.4M12 19.6V22M2 12h2.4M19.6 12H22M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7" />
              <path d="M9.6 15.5v-7h2.9a2 2 0 0 1 0 4H9.6m2.5 0 2.5 3" />
            </Match>
            <Match when={meta().kind === "json"}>
              <path d="M8 4H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2" />
              <path d="M16 4h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2" />
            </Match>
            <Match when={meta().kind === "shell"}>
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </Match>
            <Match when={meta().kind === "config"}>
              <line x1="4" y1="8" x2="10" y2="8" />
              <line x1="14" y1="8" x2="20" y2="8" />
              <circle cx="12" cy="8" r="2" />
              <line x1="4" y1="16" x2="13" y2="16" />
              <line x1="17" y1="16" x2="20" y2="16" />
              <circle cx="15" cy="16" r="2" />
            </Match>
            <Match when={meta().kind === "database"}>
              <ellipse cx="12" cy="5" rx="8" ry="3" />
              <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
              <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
            </Match>
            <Match when={meta().kind === "image"}>
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <circle cx="8.5" cy="9.5" r="1.5" />
              <path d="m21 16-5-5-8 8" />
            </Match>
            <Match when={meta().kind === "media"}>
              <rect x="3" y="5" width="18" height="14" rx="2.5" />
              <polygon points="10 9 16 12 10 15 10 9" />
            </Match>
            <Match when={meta().kind === "archive"}>
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M3 10h18M12 4v6M10 14h4" />
            </Match>
            <Match when={meta().kind === "lock"}>
              <rect x="5" y="11" width="14" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </Match>
            <Match when={meta().kind === "folder"}>
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
            </Match>
            <Match when={meta().kind === "text"}>
              <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="8" y1="13" x2="16" y2="13" />
              <line x1="8" y1="17" x2="13" y2="17" />
            </Match>
            <Match when={meta().kind === "code"}>
              <path d="m8 7-5 5 5 5m8-10 5 5-5 5" />
            </Match>
          </Switch>
        </svg>
      }
    >
      <svg
        class={`${props.class ?? "w-3.5 h-3.5 shrink-0"} ${meta().toneClass}`}
        data-file-icon={meta().kind}
        viewBox="-2 -2 28 28"
        fill="currentColor"
        aria-hidden="true"
      >
        <path d={FILE_BRAND_PATHS[meta().kind as FileBrandKind]} />
      </svg>
    </Show>
  );
}
