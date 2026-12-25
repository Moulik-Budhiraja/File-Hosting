import "@/styles/globals.css";
import "@/styles/library.css";
import "@/styles/settings.css";

import { type Metadata } from "next";

import { KEEP_EARLY_CLICK } from "@/lib/early-click";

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
      <body>
        <script dangerouslySetInnerHTML={{ __html: KEEP_EARLY_CLICK }} />
        {children}
      </body>
    </html>
  );
}
