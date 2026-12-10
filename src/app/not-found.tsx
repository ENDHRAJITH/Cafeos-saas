import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-cream-50 px-4 text-center">
      <div className="space-y-4">
        <p className="text-sm font-medium text-brand-700">404</p>
        <h1 className="text-2xl font-semibold">We couldn&apos;t find that page</h1>
        <Link href="/" className={buttonVariants({ variant: "secondary" })}>Go home</Link>
      </div>
    </main>
  );
}
