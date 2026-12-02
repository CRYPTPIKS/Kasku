import type { Metadata, Viewport } from "next";
import "./globals.css";
import { getCurrentSession } from "@/server/auth/current";
import { parseThemePreference } from "@/lib/theme";

export const metadata: Metadata = {
  title: { default: "Kasku", template: "%s · Kasku" },
  description: "Pencatat keuangan pribadi",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#059669" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1120" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Tema per akun; sebelum login (halaman masuk) ikut setting sistem.
  const session = await getCurrentSession();
  const theme = parseThemePreference(session?.user.themePreference);
  return (
    <html lang="id" data-theme={theme} suppressHydrationWarning>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
