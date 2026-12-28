import type { JSX } from "solid-js";

interface IconProps {
  class?: string;
}

function Svg(props: IconProps & { strokeWidth?: number; children: JSX.Element }) {
  return (
    <svg
      class={props.class ?? "w-4 h-4 shrink-0"}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={props.strokeWidth ?? 1.75}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  );
}

export const SidebarIcon = (props: IconProps) => (
  <Svg class={props.class}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /></Svg>
);

export const InspectorIcon = (props: IconProps) => (
  <Svg class={props.class}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M15 4v16" /></Svg>
);

export const ChevronLeftIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="m15 18-6-6 6-6" /></Svg>
);

export const ChevronRightIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="m9 18 6-6-6-6" /></Svg>
);

export const ChevronDownIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="m6 9 6 6 6-6" /></Svg>
);

export const FolderIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" /></Svg>
);

export const TerminalIcon = (props: IconProps) => (
  <Svg class={props.class}><polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" /></Svg>
);

export const MoreIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /><circle cx="5" cy="12" r="1" /></Svg>
);

export const PlusIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="M12 5v14M5 12h14" /></Svg>
);

export const ArrowUpIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="M12 19V5M5 12l7-7 7 7" /></Svg>
);

export const ArrowDownIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="M12 5v14M19 12l-7 7-7-7" /></Svg>
);

export const ArrowLeftIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M19 12H5M12 19l-7-7 7-7" /></Svg>
);

export const CheckIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="M20 6 9 17l-5-5" /></Svg>
);

export const CheckCircleIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></Svg>
);

export const AlertTriangleIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4" /><path d="M12 17h.01" /></Svg>
);

export const ChatIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /></Svg>
);

export const SettingsIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1Z" /></Svg>
);

export const CopyIcon = (props: IconProps) => (
  <Svg class={props.class}><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></Svg>
);

export const CornerDownRightIcon = (props: IconProps) => (
  <Svg class={props.class}><polyline points="15 10 20 15 15 20" /><path d="M4 4v7a4 4 0 0 0 4 4h12" /></Svg>
);

export const EditIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /></Svg>
);

export const RetryIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></Svg>
);

export const ForkIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <path d="M4 9.5V4.5h5" />
    <path d="M20 9.5V4.5h-5" />
    <path d="M12 20v-7.5" />
    <path d="M12 12.5 4 4.5" />
    <path d="M12 12.5 20 4.5" />
  </Svg>
);

export const UndoIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" /></Svg>
);

export const FileIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" /><polyline points="14 2 14 8 20 8" /></Svg>
);

export const DiffIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M12 3v14" /><path d="M5 10h14" /><path d="M5 21h14" /></Svg>
);

export const ActivityIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" /></Svg>
);

export const CollapseAllIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="m7 15 5 5 5-5" /><path d="m7 9 5-5 5 5" /></Svg>
);

export const SearchIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></Svg>
);

export const CloseIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></Svg>
);

export const ExternalIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></Svg>
);

export const LayersIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z" />
    <path d="m3 12 9 4.5 9-4.5" />
    <path d="m3 16.5 9 4.5 9-4.5" />
  </Svg>
);

export const ModelCubeIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
    <path d="m3.3 7 8.7 5 8.7-5" />
    <path d="M12 22V12" />
  </Svg>
);

export const PlugIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M12 22v-5" /><path d="M9 8V2" /><path d="M15 8V2" /><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" /></Svg>
);

export const ShieldCheckIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="m9 12 2 2 4-4" /></Svg>
);

export const ShieldAlertIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><path d="M12 17h.01" /></Svg>
);

export const LockIcon = (props: IconProps) => (
  <Svg class={props.class}><rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></Svg>
);

export const SlidersIcon = (props: IconProps) => (
  <Svg class={props.class}><line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" /><line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" /><line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" /><line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="17" y1="16" x2="23" y2="16" /></Svg>
);

export const SunIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></Svg>
);

export const MoonIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></Svg>
);

export const MonitorIcon = (props: IconProps) => (
  <Svg class={props.class}><rect width="20" height="14" x="2" y="3" rx="2" /><line x1="8" x2="16" y1="21" y2="21" /><line x1="12" x2="12" y1="17" y2="21" /></Svg>
);

export const BellIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></Svg>
);

export const KeyboardIcon = (props: IconProps) => (
  <Svg class={props.class}><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10" /></Svg>
);

export const LinkIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></Svg>
);

export const MoreVerticalIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="5" r="1.25" /><circle cx="12" cy="12" r="1.25" /><circle cx="12" cy="19" r="1.25" /></Svg>
);

export const StopCircleIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="12" r="9" /><rect x="9" y="9" width="6" height="6" rx="1" /></Svg>
);

export const HelpCircleIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" /><path d="M12 17h.01" /></Svg>
);

export const DatabaseIcon = (props: IconProps) => (
  <Svg class={props.class}><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" /><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" /></Svg>
);

export const SparkleIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /></Svg>
);

export const BoltIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></Svg>
);

export const EyeIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></Svg>
);

export const PinIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M12 17v5" /><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" /></Svg>
);

export const ArchiveIcon = (props: IconProps) => (
  <Svg class={props.class}><rect width="20" height="5" x="2" y="3" rx="1" /><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" /><path d="M10 12h4" /></Svg>
);

export const TrashIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></Svg>
);

export const CodeIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="m18 16 4-4-4-4" /><path d="m6 8-4 4 4 4" /><path d="m14.5 4-5 16" /></Svg>
);

export const ChecklistIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}><path d="M9 11l3 3L22 4" /><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></Svg>
);

export const MoveFolderIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1" /><path d="M2 13h10" /><path d="m9 16 3-3-3-3" /></Svg>
);

export const GaugeIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" /></Svg>
);

export const FolderOpenIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2" /></Svg>
);

export const ChatOpenIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /><path d="M8 10h8" /><path d="M8 14h5" /></Svg>
);

export const FileOpenIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" /><polyline points="14 2 14 8 20 8" /><line x1="8" y1="13" x2="16" y2="13" /><line x1="8" y1="17" x2="13" y2="17" /></Svg>
);

export const FolderPlusIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M12 10v6" /><path d="M9 13h6" /><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></Svg>
);

export const ChatPlusIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" /><path d="M8 12h8" /><path d="M12 8v8" /></Svg>
);

export const FolderOffIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="M2 2l20 20" /><path d="M4 20h14" /><path d="M2 6v12a2 2 0 0 0 2 2" /><path d="M6 6h1.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H20a2 2 0 0 1 2 2v6" /></Svg>
);

export const GitBranchIcon = (props: IconProps) => (
  <Svg class={props.class}><line x1="6" x2="6" y1="3" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></Svg>
);

export const WorktreeIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="18" r="2.5" /><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="6" r="2.5" /><path d="M12 15.5V12a2 2 0 0 0-2-2H8a2 2 0 0 1-2-2V8.5" /><path d="M12 15.5V12a2 2 0 0 1 2-2h2a2 2 0 0 0 2-2V8.5" /></Svg>
);

export const PaperclipIcon = (props: IconProps) => (
  <Svg class={props.class}><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" /></Svg>
);

export const AtSignIcon = (props: IconProps) => (
  <Svg class={props.class}><circle cx="12" cy="12" r="4" /><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8" /></Svg>
);

export const SlashSquareIcon = (props: IconProps) => (
  <Svg class={props.class}><rect x="3" y="3" width="18" height="18" rx="4" /><path d="m15 9-6 6" /></Svg>
);

export const BookmarkIcon = (props: IconProps & { filled?: boolean }) => (
  <svg
    class={props.class ?? "w-4 h-4 shrink-0"}
    viewBox="0 0 24 24"
    fill={props.filled ? "currentColor" : "none"}
    stroke="currentColor"
    stroke-width={1.75}
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
  </svg>
);

export const BattenMarkIcon = (props: IconProps) => (
  <svg
    class={props.class ?? "w-4 h-4 shrink-0"}
    viewBox="0 0 64 64"
    fill="currentColor"
    aria-hidden="true"
  >
    <path d="M 14.00 10.60 A 3.40 3.40 0 0 1 19.30 7.80 C 27.04 10.41 34.35 14.79 39.99 20.46 L 14.00 25.04 Z" />
    <path d="M 14.00 29.51 L 43.41 24.32 C 45.71 27.26 47.58 30.47 48.89 33.89 L 14.00 40.04 Z" />
    <path d="M 14.00 44.51 L 50.19 38.13 C 50.72 40.41 51.00 42.77 51.00 45.20 C 51.00 51.60 46.20 56.50 39.40 56.50 L 17.60 56.50 A 3.60 3.60 0 0 1 14.00 52.90 Z" />
  </svg>
);

export const BattenWaveMark = (props: IconProps) => (
  <svg
    class={`batten-sail-wave ${props.class ?? "w-4 h-4 shrink-0"}`}
    viewBox="0 0 64 64"
    fill="currentColor"
    aria-hidden="true"
  >
    <path d="M 14.00 10.60 A 3.40 3.40 0 0 1 19.30 7.80 C 27.04 10.41 34.35 14.79 39.99 20.46 L 14.00 25.04 Z" />
    <path d="M 14.00 29.51 L 43.41 24.32 C 45.71 27.26 47.58 30.47 48.89 33.89 L 14.00 40.04 Z" />
    <path d="M 14.00 44.51 L 50.19 38.13 C 50.72 40.41 51.00 42.77 51.00 45.20 C 51.00 51.60 46.20 56.50 39.40 56.50 L 17.60 56.50 A 3.60 3.60 0 0 1 14.00 52.90 Z" />
  </svg>
);

export const CodePawlMarkIcon = (props: IconProps) => (
  <svg
    class={props.class ?? "w-4 h-4 shrink-0"}
    viewBox="0 0 64 64"
    fill="currentColor"
    aria-hidden="true"
  >
    <path d="M 13.08 15.66 A 25.00 25.00 0 0 1 50.92 15.66 A 1.55 1.55 0 0 1 50.52 18.02 L 41.77 23.07 A 1.55 1.55 0 0 1 39.97 22.90 A 12.10 12.10 0 0 0 24.03 22.90 A 1.55 1.55 0 0 1 22.23 23.07 L 13.48 18.02 A 1.55 1.55 0 0 1 13.08 15.66 Z" />
    <path d="M 55.61 23.78 A 25.00 25.00 0 0 1 36.69 56.56 A 1.55 1.55 0 0 1 34.85 55.03 L 34.85 44.92 A 1.55 1.55 0 0 1 35.90 43.45 A 12.10 12.10 0 0 0 43.87 29.65 A 1.55 1.55 0 0 1 44.62 28.01 L 53.37 22.95 A 1.55 1.55 0 0 1 55.61 23.78 Z" />
    <path d="M 27.31 56.56 A 25.00 25.00 0 0 1 8.39 23.78 A 1.55 1.55 0 0 1 10.63 22.95 L 19.38 28.01 A 1.55 1.55 0 0 1 20.13 29.65 A 12.10 12.10 0 0 0 28.10 43.45 A 1.55 1.55 0 0 1 29.15 44.92 L 29.15 55.03 A 1.55 1.55 0 0 1 27.31 56.56 Z" />
  </svg>
);

export const SquareIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}>
    <rect x="4" y="4" width="16" height="16" rx="3" />
  </Svg>
);

export const ShieldIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
  </Svg>
);

export const QuestionMarkIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={2}>
    <path d="M8.5 8.5a3.75 3.75 0 0 1 7.25 1.25c0 2.5-3.75 3.25-3.75 5.25" />
    <path d="M12 19.5h.01" />
  </Svg>
);

export const CompactIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <path d="M4 12h16" />
    <path d="M9 5 12 8l3-3" />
    <path d="M9 19l3-3 3 3" />
  </Svg>
);

export const SubagentIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <rect x="4" y="4" width="6.5" height="6.5" rx="2" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="2" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="2" />
    <circle cx="16.75" cy="16.75" r="3.25" />
  </Svg>
);

export const GlobeIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18" />
    <path d="M12 3a14 14 0 0 1 0 18" />
    <path d="M12 3a14 14 0 0 0 0 18" />
  </Svg>
);

export const ExportIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <path d="M12 3v12" />
    <path d="m7 10 5 5 5-5" />
    <path d="M5 19h14" />
  </Svg>
);

export const WindowMinimizeIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={1.6}>
    <line x1="5" y1="12" x2="19" y2="12" />
  </Svg>
);

export const WindowMaximizeIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={1.6}>
    <rect x="5" y="5" width="14" height="14" rx="1.5" />
  </Svg>
);

export const WindowRestoreIcon = (props: IconProps) => (
  <Svg class={props.class} strokeWidth={1.6}>
    <rect x="5" y="8" width="11" height="11" rx="1.5" />
    <path d="M8 8V6.5A1.5 1.5 0 0 1 9.5 5H17.5A1.5 1.5 0 0 1 19 6.5V14.5A1.5 1.5 0 0 1 17.5 16H16" />
  </Svg>
);

export const CommentIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </Svg>
);

export const GridIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
  </Svg>
);

export const HandIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <path d="M18 11V6a2 2 0 0 0-4 0v4" />
    <path d="M14 10V4a2 2 0 0 0-4 0v6" />
    <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
    <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
  </Svg>
);

export const ImageIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="9" cy="9" r="2" />
    <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
  </Svg>
);

export const PlayIcon = (props: IconProps) => (
  <svg
    class={props.class ?? "w-4 h-4 shrink-0"}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
  >
    <path d="M8 5.5v13l10-6.5-10-6.5z" />
  </svg>
);

export const PauseIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <rect x="6" y="4" width="4" height="16" rx="1" />
    <rect x="14" y="4" width="4" height="16" rx="1" />
  </Svg>
);

export const ServerIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <rect width="20" height="8" x="2" y="2" rx="2" ry="2" />
    <rect width="20" height="8" x="2" y="14" rx="2" ry="2" />
    <line x1="6" x2="6.01" y1="6" y2="6" />
    <line x1="6" x2="6.01" y1="18" y2="18" />
  </Svg>
);

export const UnifiedDiffIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M7 9.5h10" />
    <path d="M7 14.5h7" />
  </Svg>
);

export const SplitColumnsIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M12 4v16" />
  </Svg>
);

export const WrapTextIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <line x1="3" y1="6" x2="21" y2="6" />
    <path d="M3 12h15a3 3 0 0 1 0 6h-4" />
    <polyline points="16 16 14 18 16 20" />
    <line x1="3" y1="18" x2="10" y2="18" />
  </Svg>
);

export const ClockIcon = (props: IconProps) => (
  <Svg class={props.class}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Svg>
);
