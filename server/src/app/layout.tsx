import "@/styles/globals.css";
import "@/styles/library.css";
import "@/styles/settings.css";

import { type Metadata } from "next";

export const metadata: Metadata = {
  title: "File hosting",
  description: "A small file hosting service for humans and agents",
  icons: [{ rel: "icon", url: "/favicon.ico" }],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
