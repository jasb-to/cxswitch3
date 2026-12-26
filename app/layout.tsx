import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CXSwitch — Personal Trading Console",
  description: "V29 trading console with an independent adaptive market research workspace.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}
