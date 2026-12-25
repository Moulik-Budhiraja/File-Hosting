import type { Metadata } from "next";

import { loadConsole, titleOf } from "@/server/console/load";
import { Console } from "@/ui/Console";

export const dynamic = "force-dynamic";

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({
  searchParams,
}: Props): Promise<Metadata> {
  return { title: titleOf(await loadConsole("files", await searchParams)) };
}

export default async function Page({ searchParams }: Props) {
  return <Console data={await loadConsole("files", await searchParams)} />;
}
