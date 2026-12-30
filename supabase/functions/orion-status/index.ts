// Read-only status for Orion Ventures (Rigel). Counts and totals only: no names, contacts or content.
// Deployed with verify_jwt = false; it checks its own secret, ORION_STATUS_TOKEN (32+ characters).
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

function sameText(a: string, b: string) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

type Metric = { key: string; label: string; value: number; unit: string };
type Issue = { key: string; severity: "warning" | "critical"; title: string; detail: string };
// deno-lint-ignore no-explicit-any
type Narrow = (q: any) => any;

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

Deno.serve(async (req: Request) => {
  if (req.method !== "GET") return json(405, { error: "method_not_allowed" });
  const token = Deno.env.get("ORION_STATUS_TOKEN") ?? "", url = Deno.env.get("SUPABASE_URL"), service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (token.length < 32 || !url || !service) return json(503, { error: "not_configured" });
  if (!sameText(req.headers.get("Authorization") ?? "", `Bearer ${token}`)) return json(401, { error: "unauthorized" });

  const db = createClient(url, service, { auth: { persistSession: false } });
  const count = async (table: string, narrow: Narrow = (q) => q) => {
    const { count: n, error } = await narrow(db.from(table).select("*", { count: "exact", head: true }));
    if (error || n === null) throw new Error(`count_failed:${table}`);
    return n as number;
  };
  // Adds a whole column in pages, so a busy month is not silently cut off at the API's row limit.
  const sum = async (table: string, column: string, narrow: Narrow, less?: string) => {
    let total = 0;
    for (let from = 0; ; from += 1000) {
      const { data, error } = await narrow(db.from(table).select(less ? `${column}, ${less}` : column)).order("id").range(from, from + 999);
      if (error || !data) throw new Error(`sum_failed:${table}`);
      for (const row of data) total += Number(row[column] ?? 0) - Number(less ? row[less] ?? 0 : 0);
      if (data.length < 1000) return total;
      if (from >= 200_000) throw new Error(`sum_too_large:${table}`);
    }
  };
  const issue = (when: number, key: string, severity: Issue["severity"], title: string, detail: string): Issue[] =>
    when ? [{ key, severity, title, detail }] : [];
  try {
    const [members, problems, reports, failedEmail, sales] = await Promise.all([
      count("profiles"),
      count("app_problem_reports", (q) => q.is("handled_at", null)),
      count("reports", (q) => q.in("status", ["submitted", "escalated"])),
      count("email_outbox", (q) => q.in("status", ["failed", "bounced"]).gt("created_at", ago(1))),
      sum("orders", "total_cents", (q) => q.in("status", ["paid", "partially_refunded"]).gt("paid_at", ago(30)), "refunded_cents"),
    ]);
    const metrics: Metric[] = [
      { key: "members", label: "Members", value: members, unit: "" },
      { key: "ticket_sales_30d", label: "Ticket sales, 30 days (gross, includes organisers' share)", value: sales / 100, unit: "ZAR" },
      { key: "problem_reports_open", label: "Problem reports not handled", value: problems, unit: "" },
      { key: "content_reports_open", label: "Content reports waiting", value: reports, unit: "" },
    ];
    const issues = [
      ...issue(problems, "problem_reports", "warning", "Members have reported problems", `${problems} reports are not handled.`),
      ...issue(reports, "content_reports", "warning", "Content reports waiting for moderation", `${reports} reports are waiting.`),
      ...issue(failedEmail, "email_failures", "warning", "Emails failed in the last day", `${failedEmail} emails failed or bounced.`),
    ];
    return json(200, { generated_at: new Date().toISOString(), metrics, issues });
  } catch (error) {
    console.error("status_failed", (error as Error).message);
    return json(502, { error: "data_unavailable" });
  }
});
