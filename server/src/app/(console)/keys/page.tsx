import type { Metadata } from "next";

import { loadConsole } from "@/server/console/load";
import { Console } from "@/ui/Console";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "API keys" };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <Console data={await loadConsole("keys", await searchParams)} />;
}
