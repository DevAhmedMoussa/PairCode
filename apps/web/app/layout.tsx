import type { Metadata } from "next";
import { Bricolage_Grotesque, Instrument_Sans, JetBrains_Mono } from "next/font/google";
import { cookies } from "next/headers";
import type { CSSProperties, ReactNode } from "react";
import { ACCENT_COOKIE, THEME_COOKIE, accentVars, parseAccent, parseTheme } from "@/lib/theme";
import "./globals.css";

const display = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-bricolage" });
const sans = Instrument_Sans({ subsets: ["latin"], variable: "--font-instrument" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });

export const metadata: Metadata = {
  title: "PairCode",
  description: "Two cursors, one file: a real-time collaborative code editor.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Rendered on the server from the cookie Settings writes, so no page flashes.
  const jar = await cookies();
  const theme = parseTheme(jar.get(THEME_COOKIE)?.value);
  const accent = parseAccent(jar.get(ACCENT_COOKIE)?.value);
  return (
    <html
      lang="en"
      data-theme={theme}
      data-accent={accent}
      style={accentVars(accent) as CSSProperties}
      className={`${display.variable} ${sans.variable} ${mono.variable}`}
    >
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
