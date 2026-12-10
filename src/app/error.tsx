"use client";
import { Button } from "@/components/ui/button";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="grid min-h-[60vh] place-items-center px-4 text-center">
      <div className="space-y-4">
        <h1 className="text-xl font-semibold">Something went wrong</h1>
        <p className="text-sm text-ink-500">The error has been logged{error.digest ? ` (reference ${error.digest})` : ""}. Please try again.</p>
        <Button onClick={reset} variant="secondary">Try again</Button>
      </div>
    </main>
  );
}
