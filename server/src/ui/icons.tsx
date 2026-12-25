// One stroke weight and one 20-unit grid for every icon in the app.
const PATHS = {
  search:
    "M8.8 3.6a5.2 5.2 0 1 1 0 10.4 5.2 5.2 0 0 1 0-10.4zM12.7 12.7l3.9 3.9",
  close: "M5 5l10 10M15 5L5 15",
  back: "M12.2 4.5L6.7 10l5.5 5.5",
  forward: "M7.8 4.5L13.3 10l-5.5 5.5",
  down: "M5.5 8l4.5 4.5L14.5 8",
  check: "M4.5 10.5l3.7 3.7 7.3-8",
  plus: "M10 4v12M4 10h12",
  menu: "M3.5 6.5h13M3.5 13.5h13",
  download: "M10 3.5v9M6.5 9.2l3.5 3.5 3.5-3.5M4 16.5h12",
  link: "M8.3 11.7a3.2 3.2 0 0 0 4.5 0l2.5-2.5a3.2 3.2 0 0 0-4.5-4.5l-.9.9M11.7 8.3a3.2 3.2 0 0 0-4.5 0l-2.5 2.5a3.2 3.2 0 0 0 4.5 4.5l.9-.9",
  grid: "M3.5 3.5h5v5h-5zM11.5 3.5h5v5h-5zM3.5 11.5h5v5h-5zM11.5 11.5h5v5h-5z",
  list: "M3.5 5.5h13M3.5 10h13M3.5 14.5h13",
  filter: "M4 6h12M6.5 10h7M9 14h2",
  info: "M10 9.2V14M10 6.4v.1M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z",
  sun: "M13 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM10 2.5v1.6M10 15.9v1.6M17.5 10h-1.6M4.1 10H2.5M15.3 4.7l-1.1 1.1M5.8 14.2l-1.1 1.1M15.3 15.3l-1.1-1.1M5.8 5.8L4.7 4.7",
  moon: "M16 11.6A6.4 6.4 0 0 1 8.4 4a6.4 6.4 0 1 0 7.6 7.6z",
  lock: "M6.7 9V6.8a3.3 3.3 0 0 1 6.6 0V9M5.5 9h9a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1z",
  person:
    "M10 10a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 10 10zM3.8 16.5c.6-2.7 3-4.3 6.2-4.3s5.6 1.6 6.2 4.3",
  settings:
    "M3.5 6.5h7M14.5 6.5h2M3.5 13.5h2M9.5 13.5h7M12.5 4.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM7.5 11.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function MoreIcon() {
  return (
    <svg
      className="icon"
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="4.5" cy="10" r="1.6" />
      <circle cx="10" cy="10" r="1.6" />
      <circle cx="15.5" cy="10" r="1.6" />
    </svg>
  );
}

/** Two halves with an arrow each way, for pictures that can be compared. */
export function CompareIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size * 0.75}
      viewBox="0 0 16 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1v10M4.5 3.5L2 6l2.5 2.5M11.5 3.5L14 6l-2.5 2.5" />
    </svg>
  );
}

export function PlayIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M3.6 2.2v7.6a.5.5 0 0 0 .77.42l5.9-3.8a.5.5 0 0 0 0-.84l-5.9-3.8a.5.5 0 0 0-.77.42z"
        fill="currentColor"
      />
    </svg>
  );
}

/** A sheet of paper with the file's extension, for files with no picture. */
export function FileIcon({ label }: { label: string }) {
  return (
    <svg
      className="file-icon"
      viewBox="0 0 72 88"
      fill="none"
      aria-hidden="true"
    >
      <path
        className="file-icon-sheet"
        d="M10 3h34l22 22v54a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6V9a6 6 0 0 1 6-6z"
      />
      <path className="file-icon-fold" d="M44 3v16a6 6 0 0 0 6 6h16" />
      <text x="35" y="66" textAnchor="middle" className="file-icon-label">
        {label.slice(0, 5)}
      </text>
    </svg>
  );
}
