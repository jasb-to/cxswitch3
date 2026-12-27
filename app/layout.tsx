import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "CX Switch — Crypto Trade Scanner",
  description: "Crypto market scanner with V29 trade signals, JARVIS market commentary and an advisory forecast overlay.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
