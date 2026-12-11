"use client";
import { useActionState, useState } from "react";
import { ImageOff } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormAction } from "@/components/form-kit";

export function ImageUpload({ action, currentUrl, disabled }: { action: FormAction; currentUrl: string | null; disabled?: boolean }) {
  const [state, formAction] = useActionState(action, { ok: false });
  const [preview, setPreview] = useState<string | null>(null);
  const shown = preview ?? currentUrl;
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-4">
      {shown
        // eslint-disable-next-line @next/next/no-img-element -- local preview / tenant storage URL
        ? <img src={shown} alt="Item photo" className="size-28 rounded-lg object-cover ring-1 ring-ink-100" />
        : <div className="grid size-28 place-items-center rounded-lg bg-ink-50 text-ink-300"><ImageOff /></div>}
      {!disabled && (
        <div className="space-y-2">
          <input type="file" name="image" accept="image/jpeg,image/png,image/webp" className="block text-sm file:mr-3 file:rounded-md file:border-0 file:bg-cream-100 file:px-3 file:py-1.5 file:text-sm file:font-medium"
            onChange={(e) => {
              const f = e.target.files?.[0];
              setPreview(f ? URL.createObjectURL(f) : null);
            }} />
          <p className="text-xs text-ink-500">JPEG, PNG or WebP, up to 5 MB. Square photos look best.</p>
          <SubmitButton size="sm" pendingLabel="Uploading…">Upload photo</SubmitButton>
          {state.message && <Alert tone={state.ok ? "success" : "danger"}>{state.message}</Alert>}
        </div>
      )}
    </form>
  );
}
