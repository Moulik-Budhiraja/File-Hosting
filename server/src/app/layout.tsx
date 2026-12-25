import "@/styles/globals.css";
import "@/styles/library.css";
import "@/styles/settings.css";

import { type Metadata } from "next";

import { KEEP_EARLY_CLICK } from "@/lib/early-click";

export const metadata: Metadata = {
  title: "Files",
  description: "A small file hosting service for humans and agents",
  icons: [
    { rel: "icon", url: "/favicon.ico", sizes: "32x32" },
    { rel: "icon", url: "/icon.svg", type: "image/svg+xml" },
    { rel: "apple-touch-icon", url: "/apple-touch-icon.png" },
  ],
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
