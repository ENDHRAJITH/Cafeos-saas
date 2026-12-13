import type { InputHTMLAttributes, LabelHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const field =
  "w-full rounded-lg border border-ink-100 bg-surface px-3 text-sm text-ink-900 placeholder:text-ink-300 shadow-xs transition-colors focus:border-brand-600 focus:outline-none focus:ring-2 focus:ring-brand-100 aria-invalid:border-danger-600 aria-invalid:ring-danger-50 disabled:bg-ink-50";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(field, "h-10", className)} {...props} />;
}
export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(field, "min-h-24 py-2", className)} {...props} />;
}
export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(field, "h-10 pr-8", className)} {...props} />;
}
export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-sm font-medium text-ink-700", className)} {...props} />;
}

/** Label + control + hint/error, wired for screen readers. */
export function Field({
  id, label, hint, error, children, className,
}: { id: string; label: string; hint?: ReactNode; error?: string[] | string; children: ReactNode; className?: string }) {
  const errors = Array.isArray(error) ? error : error ? [error] : [];
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && !errors.length && <p id={`${id}-hint`} className="text-xs text-ink-500">{hint}</p>}
      {errors.map((e) => (
        <p key={e} id={`${id}-error`} className="text-xs text-danger-600" role="alert">{e}</p>
      ))}
    </div>
  );
}
