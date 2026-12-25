import type { Metadata } from "next";

import { SignIn } from "@/ui/LoginForm";

export const metadata: Metadata = { title: "Sign in" };

function first(value: string | string[] | undefined): string | null {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return (
    <SignIn
      next={first(params.next)}
      expired={first(params.expired) === "1"}
      unsaved={first(params.unsaved) === "1"}
    />
  );
}
