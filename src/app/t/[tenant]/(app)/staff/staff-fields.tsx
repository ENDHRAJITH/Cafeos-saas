"use client";
import { useState } from "react";
import { CheckboxGroupField, SelectField } from "@/components/form-kit";

/** Role picker + branch access. "All branches" is offered only to people who have it themselves. */
export function RoleAndBranches({ roles, branches, canGrantAll, role, branchIds }: {
  roles: { value: string; label: string }[]; branches: { value: string; label: string }[]; canGrantAll: boolean;
  role?: string; branchIds?: string[] | null;
}) {
  const [all, setAll] = useState(canGrantAll && (branchIds === undefined || branchIds === null));
  return (
    <>
      <SelectField name="roleId" label="Role" defaultValue={role ?? roles[0]?.value} options={roles} />
      <div className="space-y-3 sm:col-span-2">
        {canGrantAll && (
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="allBranches" checked={all} onChange={(e) => setAll(e.target.checked)} className="size-4 accent-brand-700" />
            All branches, including ones added later
          </label>
        )}
        {!all && <CheckboxGroupField name="branchIds" label="Branches" options={branches} defaultValues={branchIds ?? []} />}
      </div>
    </>
  );
}
