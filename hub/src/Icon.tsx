const paths = {
  star: "M12 1.5l2.4 7.1 7.1 2.4-7.1 2.4L12 20.5l-2.4-7.1L2.5 11l7.1-2.4z",
  home: "M4 11l8-7 8 7v9H4z M10 20v-5h4v5",
  memory: "M12 4c-3 0-5 2-5 4.5 0 1 .3 1.8.8 2.5C6.7 11.6 6 12.7 6 14c0 2.2 1.8 4 4 4h.5L12 20l1.5-2h.5c2.2 0 4-1.8 4-4 0-1.3-.7-2.4-1.8-3 .5-.7.8-1.5.8-2.5C17 6 15 4 12 4z M12 8v6",
  planner: "M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z M4 10h16M9 3v4M15 3v4",
  plugins: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M17 14v6M14 17h6",
  manage: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
  settings: "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8",
  search: "M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0 M20 20l-4.5-4.5",
  approvals: "M9 11l3 3 8-8 M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9",
  voice: "M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0M12 18v3",
  panel: "M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z M15 4v16",
  add: "M12 5v14M5 12h14",
  expand: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7",
  shrink: "M20 10h-6V4M4 14h6v6M20 4l-6 6M4 20l6-6",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  close: "M5 5l14 14M5 19L19 5",
  send: "M12 19V5M5 12l7-7 7 7",
  general: "M4 6h16M4 12h16M4 18h10",
  appearance: "M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16 M12 4v16",
  providers: "M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z",
  chat: "M4 5h16v11H9l-5 4z",
  note: "M7 3h8l4 4v14H7z M10 11h6M10 15h6",
  privacy: "M5 10h14v10H5z M8 10V7a4 4 0 0 1 8 0v3",
  updates: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5",
  code: "M8 9l-4 3 4 3M16 9l4 3-4 3",
  check: "M4 12l5 5L20 6",
};

export type IconName = keyof typeof paths;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={"icon-" + name}>
      <path d={paths[name]} />
      {name === "appearance" && <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" />}
    </svg>
  );
}
