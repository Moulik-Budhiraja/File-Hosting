import type { Metadata } from "next";

import { loadConsole } from "@/server/console/load";
import { Console } from "@/ui/Console";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Storage" };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <Console data={await loadConsole("system", await searchParams)} />;
}
