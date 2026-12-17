import type { Metadata } from "next";
import { Bricolage_Grotesque, Instrument_Sans, JetBrains_Mono } from "next/font/google";
import { cookies } from "next/headers";
import type { CSSProperties, ReactNode } from "react";
import { ACCENT_COOKIE, THEME_COOKIE, accentVars, parseAccent, parseTheme } from "@/lib/theme";
import "./globals.css";

const display = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-bricolage" });
const sans = Instrument_Sans({ subsets: ["latin"], variable: "--font-instrument" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });

const description =
  "Code together in real time: a shared editor where beginners pair program, run code and push to GitHub.";

// The name and icon search engines and browsers show (icons: app/icon.svg, icon1.png,
// apple-icon.png).
export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_ORIGIN ?? process.env.AUTH_URL ?? "http://localhost:3000"),
  title: { default: "PairCode", template: "%s · PairCode" },
  applicationName: "PairCode",
  description,
  openGraph: { type: "website", siteName: "PairCode", title: "PairCode", description, url: "/" },
  twitter: { card: "summary", title: "PairCode", description },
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
