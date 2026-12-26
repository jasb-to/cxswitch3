import type { Metadata } from "next";
import "./globals.css";
import AdaptiveLauncher from "./components/adaptive-launcher";

export const metadata: Metadata = {
  title: "CXSwitch — Personal Trading Console",
  description: "V29 trading console with an independent adaptive market research workspace.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <AdaptiveLauncher />
      </body>
    </html>
  );
}
