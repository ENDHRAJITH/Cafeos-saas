import { Coffee } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export function Logo({ href = "/", className, inverted }: { href?: string; className?: string; inverted?: boolean }) {
  return (
    <Link href={href} className={cn("inline-flex items-center gap-2 font-semibold tracking-tight", inverted ? "text-white" : "text-brand-800", className)}>
      <span className={cn("grid size-8 place-items-center rounded-lg", inverted ? "bg-white/15" : "bg-brand-700 text-white")}>
        <Coffee className="size-4.5" aria-hidden />
      </span>
      CafeOS
    </Link>
  );
}
