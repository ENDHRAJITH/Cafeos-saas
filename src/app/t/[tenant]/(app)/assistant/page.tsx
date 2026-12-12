import { Suspense } from "react";
import { Eye, Lock, ShieldCheck, Sparkles } from "lucide-react";
import { ActionButton } from "@/components/action-button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { requireFeature, requireStaff } from "@/lib/auth/tenant";
import { assistantConfigured } from "@/lib/assistant/agent";
import { AssistantChat } from "./chat";
import { setAssistantEnabled } from "./actions";

export default function AssistantPage({ params }: PageProps<"/t/[tenant]/assistant">) {
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="AI assistant" eyebrow={<span className="inline-flex items-center gap-1"><Sparkles className="size-3.5" aria-hidden />Beta</span>}
        description="Ask questions about your sales, menu, orders, stock and customers in plain language." />
      <Suspense fallback={<PageSkeleton />}><Assistant params={params} /></Suspense>
    </div>
  );
}

async function Assistant({ params }: { params: PageProps<"/t/[tenant]/assistant">["params"] }) {
  const { tenant: slug } = await params;
  const ctx = await requireStaff(slug, "assistant.use");
  requireFeature(ctx, slug, "ai_assistant");
  const { data } = await ctx.db.from("business_profile").select("assistant_enabled").eq("tenant_id", ctx.tenant.id)
    .maybeSingle<{ assistant_enabled: boolean }>();
  const enabled = data?.assistant_enabled ?? false;
  const canManage = ctx.can("settings.manage");
  const configured = assistantConfigured();

  const suggestions = [
    ctx.can("reports.view") && "How were sales this week compared with last week?",
    ctx.can("reports.view") && "What are my top 5 items this month?",
    ctx.can("reports.view") && "Which hours are busiest on weekends?",
    ctx.can("inventory.view") && "What is running low in stock?",
    ctx.can("reports.financial") && "What was my profit last month after expenses?",
    ctx.can("orders.view") && "Show today's cancelled orders and why",
  ].filter((s): s is string => Boolean(s)).slice(0, 4);

  const privacy = (
    <ul className="grid gap-2 text-sm text-ink-600 sm:grid-cols-3">
      <li className="flex gap-2"><Eye className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />Read-only. It never changes orders, menu, stock or money.</li>
      <li className="flex gap-2"><Lock className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />Each person only sees what their role allows. Phone numbers stay masked.</li>
      <li className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden />Questions and the figures needed to answer them are sent to Anthropic&apos;s Claude AI.</li>
    </ul>
  );
  const toggle = (
    <ActionButton action={setAssistantEnabled.bind(null, slug, !enabled)} variant={enabled ? "outline" : "primary"}
      confirm={enabled ? "Turn the assistant off for everyone in this business?" : undefined}>
      {enabled ? "Turn off" : <><Sparkles />Turn on the assistant</>}
    </ActionButton>
  );

  if (!configured) {
    return <Alert tone="info" title="Not set up on this server yet">The AI assistant needs an AI key on the server. Your CafeOS provider can switch it on.</Alert>;
  }
  if (!enabled) {
    if (!canManage) {
      return <Card><EmptyState icon={Sparkles} title="The assistant is switched off" description="Ask the business owner to turn it on from this page." /></Card>;
    }
    return (
      <Card>
        <CardContent className="space-y-6 p-6 sm:p-8">
          <div className="flex items-start gap-4">
            <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-700 text-white"><Sparkles className="size-6" aria-hidden /></span>
            <div className="space-y-1">
              <h2 className="text-lg font-semibold">Ask your business anything</h2>
              <p className="text-sm text-ink-600">Plain-language answers from your own sales, menu, orders, stock and customer data. Tamil and Tanglish work too.</p>
            </div>
          </div>
          {suggestions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {suggestions.map((q) => <span key={q} className="rounded-full bg-cream-100 px-3 py-1 text-xs text-ink-700 ring-1 ring-cream-200">“{q}”</span>)}
            </div>
          )}
          {privacy}
          <div className="border-t border-ink-100 pt-5">{toggle}</div>
        </CardContent>
      </Card>
    );
  }
  return (
    <div className="space-y-4">
      <AssistantChat slug={slug} suggestions={suggestions} />
      {canManage && (
        <Card>
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2">Assistant settings <Badge tone="success">On</Badge></CardTitle>
              <CardDescription>Applies to everyone in this business.</CardDescription>
            </div>
            {toggle}
          </CardHeader>
          <CardContent>{privacy}</CardContent>
        </Card>
      )}
    </div>
  );
}
