import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { CheckboxField, FormShell, TextField } from "@/components/form-kit";
import { requireStaff } from "@/lib/auth/tenant";
import { formatMoney } from "@/domain/money";
import { pointsEarned } from "@/domain/promotions/promotions";
import { saveLoyaltySettings } from "./actions";

export default function LoyaltySettingsPage({ params }: PageProps<"/t/[tenant]/settings/loyalty">) {
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Loyalty points" description="Customers collect points (credits) on every paid bill, tracked by their mobile number, and use them at the counter." />
      <Suspense fallback={<PageSkeleton />}><Loyalty params={params} /></Suspense>
    </div>
  );
}

type Row = { is_enabled: boolean; points_per_100_minor: number; point_value_minor: number; min_redeem_points: number; max_redeem_pct_bps: number };

async function Loyalty({ params }: { params: PageProps<"/t/[tenant]/settings/loyalty">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "loyalty.manage");
  const { data, error } = await ctx.db.from("loyalty_settings")
    .select("is_enabled, points_per_100_minor, point_value_minor, min_redeem_points, max_redeem_pct_bps")
    .eq("tenant_id", ctx.tenant.id).maybeSingle<Row>();
  if (error) return <Alert tone="danger">Loyalty settings could not be loaded.</Alert>;
  const s: Row = data ?? { is_enabled: false, points_per_100_minor: 0.05, point_value_minor: 100, min_redeem_points: 50, max_redeem_pct_bps: 5000 };
  const per100 = Math.round(Number(s.points_per_100_minor) * 10000) / 100;
  const example = 50000;
  const earn = pointsEarned({ pointsPer100Minor: Number(s.points_per_100_minor) }, example);
  const back = earn * s.point_value_minor;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex-row items-center gap-2">
          <CardTitle>Rules</CardTitle>
          {s.is_enabled ? <Badge tone="success">On</Badge> : <Badge>Off</Badge>}
        </CardHeader>
        <CardContent>
          <FormShell action={saveLoyaltySettings.bind(null, slug)} className="grid gap-4 sm:grid-cols-2">
            <CheckboxField name="isEnabled" label="Give loyalty points" defaultChecked={s.is_enabled} className="sm:col-span-2"
              hint="Points are added when a bill is paid and completed, for customers who gave their mobile number." />
            <TextField name="pointsPer100" label="Points per ₹100 spent" defaultValue={String(per100)} inputMode="decimal" />
            <TextField name="pointValue" label="Value of 1 point (₹)" defaultValue={(s.point_value_minor / 100).toFixed(2)} inputMode="decimal" />
            <TextField name="minRedeemPoints" label="Minimum points to use" defaultValue={s.min_redeem_points} inputMode="numeric" />
            <TextField name="maxRedeemPct" label="Points can pay up to (% of bill)" defaultValue={String(s.max_redeem_pct_bps / 100)} inputMode="decimal" />
          </FormShell>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>How it works</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm text-ink-700">
          <p>With these rules a {formatMoney(example)} bill earns <b>{earn} points</b>, worth <b>{formatMoney(back)}</b> next time
            ({example > 0 ? ((back / example) * 100).toFixed(1) : 0}% back).</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>Points are used at the POS: the cashier enters the customer&apos;s mobile number, sees the balance and ticks &ldquo;Use points&rdquo;.</li>
            <li>QR customers see the points they earned on their order page; they use them at the counter, so nobody can spend someone else&apos;s points by typing their number.</li>
            <li>A cancelled bill gives the used points back; a refunded bill takes the earned points back.</li>
            <li>Every change is kept in the customer&apos;s points history. Owners and admins can add or remove points with a reason (Customers page).</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
