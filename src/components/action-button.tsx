"use client";
import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import type { FormState } from "@/lib/validation/tenant";
import { cn } from "@/lib/utils";

/** Calls a bound server action, shows pending + result inline. */
export function ActionButton({
  action, confirm, children, wrapperClassName, ...props
}: Omit<ButtonProps, "onClick" | "action"> & { action: () => Promise<FormState>; confirm?: string; wrapperClassName?: string }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<FormState | null>(null);
  return (
    <span className={cn("inline-flex flex-col gap-1", wrapperClassName)}>
      <Button
        {...props}
        disabled={pending || props.disabled}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return;
          start(async () => setResult(await action()));
        }}
      >
        {pending && <Loader2 className="animate-spin" aria-hidden />}
        {children}
      </Button>
      {result?.message && (
        <span role="status" className={result.ok ? "text-xs text-brand-700" : "text-xs text-danger-600"}>{result.message}</span>
      )}
    </span>
  );
}
