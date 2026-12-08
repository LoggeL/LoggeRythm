import type { SVGProps } from "react";
import type { AudioQuality } from "@/types";

type IconProps = SVGProps<SVGSVGElement>;

export function PlayIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width={18} height={18} {...props}>
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M20 11a8 8 0 1 0-2.35 5.65" />
      <path d="M20 5v6h-6" />
    </svg>
  );
}

export function PauseIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width={18} height={18} {...props}>
      <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
    </svg>
  );
}

export function NextIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width={18} height={18} {...props}>
      <path d="M6 5l8.5 7L6 19zM16 5h2.5v14H16z" />
    </svg>
  );
}

export function PrevIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width={18} height={18} {...props}>
      <path d="M18 5l-8.5 7L18 19zM5.5 5H8v14H5.5z" />
    </svg>
  );
}

export function DownloadedIcon(props: IconProps) {
  // Filled disc (currentColor) with a contrasting down arrow — the common
  // "available offline" marker.
  return (
    <svg viewBox="0 0 24 24" width={14} height={14} {...props}>
      <circle cx="12" cy="12" r="11" fill="currentColor" />
      <path
        d="M12 6.5v7m0 0l-3.2-3.2M12 13.5l3.2-3.2M7.5 17h9"
        fill="none"
        stroke="#08130c"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function HeartIcon({
  filled,
  ...props
}: IconProps & { filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={2}
      {...props}
    >
      <path d="M12 21s-7.5-4.6-10-9.3C.5 8.4 2 5 5.4 5c2 0 3.3 1.1 4.1 2.3l.5.8.5-.8C11.3 6.1 12.6 5 14.6 5 18 5 19.5 8.4 18 11.7 15.5 16.4 12 21 12 21z" />
    </svg>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      {...props}
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function HomeIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M4 11.5L12 4l8 7.5" />
      <path d="M5.5 10.5V20h5v-6h3v6h5v-9.5" />
    </svg>
  );
}

export function NotesIcon(props: IconProps) {
  // Document/notes page with a folded corner — used for "Bibliothek".
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
      <path d="M9 12h6M9 16h4" />
    </svg>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      {...props}
    >
      <circle cx={11} cy={11} r={7} />
      <path d="M21 21l-4-4" strokeLinecap="round" />
    </svg>
  );
}

export function LibraryIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor" {...props}>
      <path d="M4 4h2v16H4zM8 4h2v16H8zM13 4l6 1.5-3.5 14L9.5 18z" />
    </svg>
  );
}

export function VolumeIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" {...props}>
      <path d="M3 9v6h4l5 5V4L7 9zM16 7.5a5 5 0 010 9v-2a3 3 0 000-5z" />
    </svg>
  );
}

export function VolumeMutedIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" {...props}>
      <path d="M3 9v6h4l5 5V4L7 9z" />
      <path
        d="M16 9l5 5M21 9l-5 5"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

export function ShuffleIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M16 3h5v5M4 20l16-16M21 16v5h-5M15 15l6 6M4 4l5 5" />
    </svg>
  );
}

export function RepeatIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11v-1a4 4 0 014-4h14" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v1a4 4 0 01-4 4H3" />
    </svg>
  );
}

export function RepeatOneIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11v-1a4 4 0 014-4h14" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v1a4 4 0 01-4 4H3" />
      <text x="9" y="15.5" fontSize="8" fill="currentColor" stroke="none">
        1
      </text>
    </svg>
  );
}

export function QueueIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M4 3.8v6.4l5.2-3.2z" fill="currentColor" />
      <path d="M13 7h7" />
      <path d="M4 13h16" />
      <path d="M4 18.5h16" />
    </svg>
  );
}

export function SpinnerIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" {...props}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth={2} opacity={0.25} />
      <path
        d="M21 12a9 9 0 00-9-9"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function FolderIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.4l2 2.2h8.6A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />
    </svg>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

export function MoreIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" {...props}>
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="19" cy="12" r="1.6" />
    </svg>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M5 12.5l4.5 4.5L19 7" />
    </svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
    </svg>
  );
}

export function MusicNoteIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" {...props}>
      <path d="M9 17.5a2.5 2.5 0 11-2.5-2.5c.55 0 1.06.18 1.5.47V5l9-2v9.5a2.5 2.5 0 11-2.5-2.5c.55 0 1.06.18 1.5.47V6.2L9 7.6z" />
    </svg>
  );
}

export function LyricsIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M5.5 4h13A2.5 2.5 0 0121 6.5v8a2.5 2.5 0 01-2.5 2.5H12l-4.5 3.5V17h-2A2.5 2.5 0 013 14.5v-8A2.5 2.5 0 015.5 4z" />
      <path d="M9.7 8.3l-1.1 4.2" />
      <path d="M14.7 8.3l-1.1 4.2" />
    </svg>
  );
}

export function CompassIcon(props: IconProps) {
  // Discover/explore: a ring with an angled needle.
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M15.5 8.5l-2 5-5 2 2-5z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function RadioIcon(props: IconProps) {
  // Broadcast: a centre dot flanked by signal arcs.
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
      <path d="M8.5 8.5a5 5 0 000 7M15.5 8.5a5 5 0 010 7" />
      <path d="M5.8 5.8a9 9 0 000 12.4M18.2 5.8a9 9 0 010 12.4" />
    </svg>
  );
}

export function DownloadIcon(props: IconProps) {
  // Circle with a download arrow.
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v6m0 0l-2.5-2.5M12 14l2.5-2.5" />
    </svg>
  );
}

export function VerifiedIcon(props: IconProps) {
  // Filled scalloped verified badge with a check.
  return (
    <svg viewBox="0 0 24 24" width={20} height={20} fill="none" {...props}>
      <path
        d="M12 2.2l2.3 1.7 2.9-.2 1 2.7 2.4 1.6-.8 2.8.8 2.8-2.4 1.6-1 2.7-2.9-.2L12 21.8l-2.3-1.7-2.9.2-1-2.7-2.4-1.6.8-2.8-.8-2.8 2.4-1.6 1-2.7 2.9.2z"
        fill="currentColor"
      />
      <path
        d="M8.5 12.2l2.3 2.3 4.5-4.7"
        fill="none"
        stroke="#0b0b12"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ClockIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </svg>
  );
}

export function VisualizerIcon(props: IconProps) {
  // Equalizer / spectrum bars.
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      {...props}
    >
      <path d="M5 14v4M9.5 9v9M14.5 6v12M19 11v7" />
    </svg>
  );
}

export function ImportIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
    </svg>
  );
}

export function UserIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M20 21a8 8 0 00-16 0" />
      <circle cx="12" cy="8" r="4" />
    </svg>
  );
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M15 6l-6 6 6 6" />
    </svg>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

export function BellIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 01-3.4 0" />
    </svg>
  );
}

export function ExpandIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5" />
    </svg>
  );
}

export function FilterIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      {...props}
    >
      <path d="M4 6h16M7 12h10M10 18h4" />
    </svg>
  );
}

export function StatusIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={20}
      height={20}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M3 12h4l3 8 4-16 3 8h4" />
    </svg>
  );
}

export function EditIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />
    </svg>
  );
}

const strokeIcon = {
  viewBox: "0 0 24 24",
  width: 18,
  height: 18,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** Six-dot grip: the handle for drag-and-drop reordering. */
export function GripIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" {...props}>
      <circle cx="9" cy="6" r="1.5" />
      <circle cx="15" cy="6" r="1.5" />
      <circle cx="9" cy="12" r="1.5" />
      <circle cx="15" cy="12" r="1.5" />
      <circle cx="9" cy="18" r="1.5" />
      <circle cx="15" cy="18" r="1.5" />
    </svg>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 018 0v3" />
    </svg>
  );
}

/** Key with a person: the usual passkey symbol. */
export function PasskeyIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <circle cx="9" cy="7" r="3.5" />
      <path d="M2.5 20v-1a5.5 5.5 0 015.5-5.5h2.5" />
      <circle cx="17.5" cy="11.5" r="2.5" />
      <path d="M17.5 14v6.5M17.5 17.5h2M17.5 20h1.5" />
    </svg>
  );
}

export function GlobeIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18" />
    </svg>
  );
}

export function ImageIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="M20.5 15.5l-4.6-4.6L7 19.5" />
    </svg>
  );
}

/** Spotify Connect-style multi-device glyph (screen + speaker). */
export function DevicesIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M4 6a2 2 0 012-2h9a2 2 0 012 2v2" />
      <path d="M4 6v9a2 2 0 002 2h3" />
      <path d="M2 17h7" />
      <rect x="13" y="8.5" width="8" height="12" rx="1.75" />
      <circle cx="17" cy="16" r="2" />
      <circle cx="17" cy="11.5" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function LaptopIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="4" y="5" width="16" height="11" rx="2" />
      <path d="M2 19h20" />
    </svg>
  );
}

export function PhoneIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
      <path d="M11 18h2" />
    </svg>
  );
}

export function TabletIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="4.5" y="3" width="15" height="18" rx="2" />
      <path d="M11 17.5h2" />
    </svg>
  );
}

export function TvIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="2.5" y="4.5" width="19" height="12.5" rx="2" />
      <path d="M8 20h8M12 17v3" />
    </svg>
  );
}

export function SpeakerIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="5" y="2.5" width="14" height="19" rx="2.5" />
      <circle cx="12" cy="14.5" r="3.5" />
      <circle cx="12" cy="7.5" r="1.25" />
    </svg>
  );
}

export function UsersIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <circle cx="9" cy="8" r="3.25" />
      <path d="M3 19a6 6 0 0112 0" />
      <circle cx="16.5" cy="9" r="2.5" />
      <path d="M16.5 14.5a4.5 4.5 0 014.5 4.5" />
    </svg>
  );
}

export function UserPlusIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <circle cx="9.5" cy="8" r="3.5" />
      <path d="M3 19.5a6.5 6.5 0 0113 0" />
      <path d="M19 7v6M16 10h6" />
    </svg>
  );
}

export function UserCheckIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <circle cx="9.5" cy="8" r="3.5" />
      <path d="M3 19.5a6.5 6.5 0 0113 0" />
      <path d="M16 10l2 2 4-4" />
    </svg>
  );
}

/** Paper plane: "An Freund:in senden". */
export function SendIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M21 3L10 14" />
      <path d="M21 3l-7 18-4-7-7-4 18-7z" />
    </svg>
  );
}

/** Tray: the "Gesendet an dich" inbox. */
export function InboxIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M22 12h-6l-2 3h-4l-2-3H2" />
      <path d="M5.45 5.11L2 12v6a2 2 0 002 2h16a2 2 0 002-2v-6l-3.45-6.89A2 2 0 0016.76 4H7.24a2 2 0 00-1.79 1.11z" />
    </svg>
  );
}

export function LinkIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M10 13a5 5 0 007.07 0l2.12-2.12a5 5 0 00-7.07-7.07L10.9 5" />
      <path d="M14 11a5 5 0 00-7.07 0L4.8 13.12a5 5 0 007.07 7.07L13.1 19" />
    </svg>
  );
}

export function LogOutIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" />
      <path d="M16 17l5-5-5-5M21 12H9" />
    </svg>
  );
}

export function MoonIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" />
    </svg>
  );
}

/** Half-filled disc: swaps the two inks of the fullscreen poster. */
export function InvertIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 010 18z" fill="currentColor" />
    </svg>
  );
}

export function SlidersIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
      <path d="M1 14h6M9 8h6M17 16h6" />
    </svg>
  );
}

export function PipIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="3" y="4" width="18" height="15" rx="2" />
      <rect x="11.5" y="10.5" width="7" height="5.5" rx="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function CinemaIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="2.5" y="5" width="19" height="14" rx="2" />
      <path d="M6.5 9.5h2.5M15 14.5h2.5" />
    </svg>
  );
}

export function KeyboardIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="2.5" y="5.5" width="19" height="13" rx="2" />
      <path d="M6.5 9.5h.01M10 9.5h.01M13.5 9.5h.01M17 9.5h.01M7.5 14.5h9" />
    </svg>
  );
}

export function SavePlaylistIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M4 6h12M4 11h12M4 16h7" />
      <path d="M17 13v6M14 16h6" />
    </svg>
  );
}

export function SparklesIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M12 3l1.7 4.7L18.5 9.5l-4.8 1.8L12 16l-1.7-4.7L5.5 9.5l4.8-1.8L12 3z" />
      <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z" />
    </svg>
  );
}

export function BlendIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <circle cx="9.5" cy="12" r="5.5" />
      <circle cx="14.5" cy="12" r="5.5" />
    </svg>
  );
}

export function DedupIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <rect x="4" y="5" width="11" height="11" rx="2" />
      <path d="M9 16v2a2 2 0 002 2h7a2 2 0 002-2v-7a2 2 0 00-2-2h-2" />
      <path d="M7.5 10.5h4" />
    </svg>
  );
}

export function CrownIcon(props: IconProps) {
  return (
    <svg {...strokeIcon} {...props}>
      <path d="M3.5 18h17l-1.5-10-4.5 4-2.5-6-2.5 6-4.5-4L3.5 18z" />
    </svg>
  );
}

export function QualityLosslessIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M2 12c2.2-5 4.8-5 7 0s4.8 5 7 0 3.8-5 6 0" />
      <path d="M2 12c2.2 5 4.8 5 7 0s4.8-5 7 0 3.8 5 6 0" opacity={0.55} />
    </svg>
  );
}

export function QualityHighIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M4 13v-1a8 8 0 0116 0v1" />
      <rect x="3" y="13" width="4" height="6.5" rx="1.5" />
      <rect x="17" y="13" width="4" height="6.5" rx="1.5" />
    </svg>
  );
}

export function QualitySaverIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M19 5c-6.5 0-12 3.5-13 10.5-.2 1.4.8 2.5 2.2 2.5C15 18 19 13 19 5z" />
      <path d="M5 19l6-6" />
    </svg>
  );
}

export function AudioQualityIcon({
  quality,
  ...props
}: IconProps & { quality: AudioQuality }) {
  switch (quality) {
    case "lossless":
      return <QualityLosslessIcon {...props} />;
    case "high":
      return <QualityHighIcon {...props} />;
    case "saver":
      return <QualitySaverIcon {...props} />;
  }
}

export function MicrophoneIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <rect x={9} y={3} width={6} height={11} rx={3} />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3M8.5 21h7" />
    </svg>
  );
}

export function MicrophoneOffIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M9 9v2a3 3 0 0 0 5.12 2.12" />
      <path d="M15 9.34V6a3 3 0 0 0-5.94-.6" />
      <path d="M5 11a7 7 0 0 0 11.95 4.95" />
      <path d="M19 11a7 7 0 0 1-.48 2.55" />
      <path d="M12 18v3M8.5 21h7" />
      <path d="M3 3l18 18" />
    </svg>
  );
}
