import type { MeResponse } from "@/lib/types";

/** What the server already knows when it sends a signed-in page. */
export interface ConsoleData {
  /** Path and query this was rendered for. */
  href: string;
  me: MeResponse | null;
  /** The server is certain there is no session, so nothing needs to be asked. */
  signedOut: boolean;
  /** API answers by request path, as the browser would have received them. */
  responses: Record<string, unknown>;
  /** Clock and time zone behind every date in the first render. */
  now: number;
  timeZone: string;
  /** How the library was last shown in this browser. */
  layout: "grid" | "list";
  /** How much room it had for pictures, so they arrive where they stay. */
  width: number;
  /** Where links to files start, such as https://files.example.com. */
  origin: string;
}

export const TIME_ZONE_COOKIE = "fs_tz";
export const LAYOUT_COOKIE = "fs_view";
export const WIDTH_COOKIE = "fs_width";
