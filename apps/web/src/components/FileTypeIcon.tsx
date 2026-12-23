import { createMemo, Match, Switch } from "solid-js";
import { getFileIconMeta } from "../lib/file-icons";

interface FileTypeIconProps {
  path: string;
  class?: string;
}

export function FileTypeIcon(props: FileTypeIconProps) {
  const meta = createMemo(() => getFileIconMeta(props.path));

  return (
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
        <Match when={meta().kind === "typescript"}>
          <path d="M4 7h7M7.5 7v11" />
          <path d="M19.5 9.2c-.5-1.1-1.5-1.7-2.8-1.7-1.6 0-2.7.9-2.7 2.2 0 3.2 5.6 1.9 5.6 5.2 0 1.6-1.3 2.6-3.1 2.6-1.4 0-2.5-.6-3-1.8" />
        </Match>
        <Match when={meta().kind === "react_ts" || meta().kind === "react_js"}>
          <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" />
          <ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(35 12 12)" />
          <ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(-35 12 12)" />
        </Match>
        <Match when={meta().kind === "javascript"}>
          <path d="M9.5 7v8a2.5 2.5 0 0 1-5 0" />
          <path d="M19.5 9.2c-.5-1.1-1.5-1.7-2.8-1.7-1.6 0-2.7.9-2.7 2.2 0 3.2 5.6 1.9 5.6 5.2 0 1.6-1.3 2.6-3.1 2.6-1.4 0-2.5-.6-3-1.8" />
        </Match>
        <Match when={meta().kind === "json"}>
          <path d="M8 4H6a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h2" />
          <path d="M16 4h2a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-2" />
        </Match>
        <Match when={meta().kind === "markdown"}>
          <path d="M3 17V7l4.5 5L12 7v10" />
          <path d="M18 7v10m-3-3 3 3 3-3" />
        </Match>
        <Match when={meta().kind === "rust"}>
          <circle cx="12" cy="12" r="4.5" />
          <path d="M12 2.5v3M12 18.5v3M4.2 7.5l2.6 1.5M17.2 15l2.6 1.5M4.2 16.5l2.6-1.5M17.2 9l2.6-1.5" />
        </Match>
        <Match when={meta().kind === "python"}>
          <path d="M12 3c-2.5 0-4 1-4 3v2h5v2H7c-2 0-3 1.5-3 4s1 4 3 4h1.5v-2a3 3 0 0 1 3-3H15" />
          <path d="M12 21c2.5 0 4-1 4-3v-2h-5v-2h6c2 0 3-1.5 3-4s-1-4-3-4h-1.5v2a3 3 0 0 1-3 3H9" />
          <circle cx="10.2" cy="5.8" r="0.8" fill="currentColor" stroke="none" />
          <circle cx="13.8" cy="18.2" r="0.8" fill="currentColor" stroke="none" />
        </Match>
        <Match when={meta().kind === "css"}>
          <path d="M10 3 8 21M16 3l-2 18M4 9h17M3 15h17" />
        </Match>
        <Match when={meta().kind === "html"}>
          <path d="m7 8-4 4 4 4m10-8 4 4-4 4m-3-12-4 16" />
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
        <Match when={meta().kind === "code"}>
          <path d="m8 7-5 5 5 5m8-10 5 5-5 5" />
        </Match>
      </Switch>
    </svg>
  );
}
