"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity } from "lucide-react";

export default function AdaptiveLauncher() {
  const pathname = usePathname();
  if (pathname === "/adaptive") return null;

  return (
    <Link
      href="/adaptive"
      className="fixed bottom-4 right-4 z-50 inline-flex items-center gap-2 rounded-full border border-orange-400/25 bg-[#111]/95 px-4 py-2.5 text-[10px] font-semibold tracking-[0.12em] text-orange-200 shadow-xl shadow-black/40 backdrop-blur transition hover:border-orange-300/50 hover:bg-[#1a120d]"
      aria-label="Open Adaptive Intelligence research dashboard"
    >
      <Activity size={13} /> ADAPTIVE INTELLIGENCE
    </Link>
  );
}
