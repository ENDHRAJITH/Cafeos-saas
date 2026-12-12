import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { requireStaff } from "@/lib/auth/tenant";
import { reportScope, runReport, type StaffReport } from "@/lib/reports/server";
import { formatMoney } from "@/domain/money";
import { PAYMENT_LABEL } from "@/domain/reports/reports";
import { NotInPlan, ReportFilters, ReportsTabs, rangeText } from "../reports-ui";

export default function StaffReportPage(props: PageProps<"/t/[tenant]/reports/staff">) {
  return <Suspense fallback={<PageSkeleton />}><StaffPerf {...props} /></Suspense>;
}

async function StaffPerf({ params, searchParams }: PageProps<"/t/[tenant]/reports/staff">) {
  const [{ tenant: slug }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireStaff(slug, "reports.view");
  const scope = await reportScope(ctx, sp);
  const res = await runReport<StaffReport>(ctx, "staff", scope);
  const m = (v: number) => formatMoney(Number(v), scope.currency);
  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description={`Counter billing and payments collected per staff member. ${rangeText(scope)}`} />
      <ReportsTabs slug={slug} active="staff" scope={scope} ctx={ctx} />
      <ReportFilters slug={slug} kind="staff" scope={scope} />
      {!res.ok ? (res.notInPlan ? <NotInPlan what="The staff report" /> : <Alert tone="danger">{res.message}</Alert>) : (
        <Card>
          <CardHeader><CardTitle>Staff</CardTitle>
            <CardDescription>QR orders placed by customers: {res.data.qr_orders} ({m(res.data.qr_total_minor)}). Payments are counted for whoever recorded them.</CardDescription></CardHeader>
          <CardContent>
            {res.data.staff.length === 0 ? <p className="text-sm text-ink-500">No counter bills or recorded payments in this period.</p> : (
              <Table>
                <THead><TR><TH>Staff</TH><TH className="text-right">POS bills</TH><TH className="text-right">Billed</TH><TH className="text-right">Discounts</TH>
                  <TH className="text-right">Cancelled</TH><TH className="text-right">Collected</TH><TH>By method</TH></TR></THead>
                <TBody>{res.data.staff.map((s, i) => (
                  <TR key={`${s.name}-${i}`}>
                    <TD><span className="font-medium">{s.name}</span>{s.role && <span className="block text-xs text-ink-500">{s.role}</span>}</TD>
                    <TD className="text-right tabular-nums">{s.pos_orders}</TD><TD className="text-right tabular-nums">{m(s.pos_total_minor)}</TD>
                    <TD className="text-right tabular-nums">{m(s.discount_minor)}</TD><TD className="text-right tabular-nums">{s.cancelled}</TD>
                    <TD className="text-right tabular-nums">{m(s.collected_minor)}</TD>
                    <TD className="text-xs text-ink-500">{Object.entries(s.collected).map(([k, v]) => `${PAYMENT_LABEL[k] ?? k} ${m(v)}`).join(" · ") || "—"}</TD>
                  </TR>
                ))}</TBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
