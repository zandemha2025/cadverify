import type { Metadata } from "next";
import Link from "next/link";
import { Box } from "lucide-react";
import type { SharedAnalysis, Issue, ProcessScore } from "@/lib/api";
import { UI_V4 } from "@/lib/ui-v4-flag";
import { SharedCheck } from "@/components/v4/home/shared-check";
import { SharedOff } from "@/components/v4/home/shared-frame";
import { linkOffWords } from "@/components/v4/home/states";
import { readPublicShare } from "@/components/v4/datacontrol/public-share";
import { day } from "@/components/v4/datacontrol/words";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import IssueList from "@/components/IssueList";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/components/ui/table";
import { procLabel, verdictTone, verdictLabel } from "@/lib/status";

/* ------------------------------------------------------------------ */
/*  OG Meta Tags for link previews (Slack, email, social)             */
/* ------------------------------------------------------------------ */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ shortId: string }>;
}): Promise<Metadata> {
  const { shortId } = await params;
  // The same signed read as the page (the visitor's IP, not this server's).
  const res = await readPublicShare<SharedAnalysis>(`/s/${shortId}`);
  if (res.ok) {
    const data = res.data;
    const processCount = data.process_scores?.length ?? 0;
    return {
      title: `${data.filename} - DFM Analysis`,
      openGraph: {
        title: `${data.filename} - DFM Analysis`,
        description: `Verdict: ${data.verdict} | ${processCount} processes evaluated | ${data.face_count} mesh triangles`,
        type: "article",
        siteName: "ScaleCAD",
      },
      twitter: { card: "summary" },
      robots: { index: false, follow: false },
    };
  }
  return { title: "Shared Analysis - ScaleCAD", robots: { index: false, follow: false } };
}

/* ------------------------------------------------------------------ */
/*  Public shell (no app nav — read-only, but same design language)   */
/* ------------------------------------------------------------------ */

function PublicShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-canvas">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-2 px-4">
          <Box className="size-5 text-primary" />
          <span className="font-semibold text-foreground">ScaleCAD</span>
          <span className="ml-2 text-xs text-muted-foreground">
            Shared analysis · read-only
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-8">{children}</main>
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
      {children}
    </h2>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <Card className="p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </p>
      <p className="num mt-0.5 text-sm font-semibold text-foreground">{value}</p>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/*  Server Component — read-only public share page                     */
/* ------------------------------------------------------------------ */

export default async function SharedAnalysisPage({
  params,
}: {
  params: Promise<{ shortId: string }>;
}) {
  const { shortId } = await params;

  // 410 when the link ended or was switched off (no record data), 404 when unknown.
  const res = await readPublicShare<SharedAnalysis>(`/s/${shortId}`);
  const data: SharedAnalysis | null = res.ok ? res.data : null;
  const off = res.ok ? null : { reason: res.reason, endedOn: day(res.endedAt) };

  // v4 ("object first") look behind NEXT_PUBLIC_UI_V4; today's page below is unchanged when it's off.
  if (UI_V4) return data ? <SharedCheck data={data} /> : <SharedOff reason={off?.reason} endedOn={off?.endedOn} />;

  if (!data) {
    return (
      <PublicShell>
        <Card>
          <CardContent className="py-12 text-center">
            <h1 className="text-xl font-semibold text-foreground">
              {linkOffWords(off?.reason ?? "missing", off?.endedOn ?? "").title}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {linkOffWords(off?.reason ?? "missing", off?.endedOn ?? "").body}
            </p>
            <Button asChild className="mt-6">
              <Link href="/">Go to ScaleCAD</Link>
            </Button>
          </CardContent>
        </Card>
      </PublicShell>
    );
  }

  const sortedIssues = [...(data.universal_issues || [])].sort((a, b) => {
    const order: Record<string, number> = { error: 0, warning: 1, info: 2 };
    return (order[a.severity] ?? 3) - (order[b.severity] ?? 3);
  });

  const sortedProcesses = [...(data.process_scores || [])].sort(
    (a, b) => b.score - a.score,
  );

  const geo = data.geometry || ({} as Record<string, unknown>);

  return (
    <PublicShell>
      {/* Header */}
      <Card tone={verdictTone(data.verdict)}>
        <CardContent className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold text-foreground">
              {data.filename}
            </h1>
            <p className="num mt-1 text-sm text-muted-foreground">
              {data.file_type.toUpperCase()} ·{" "}
              {new Date(data.created_at).toLocaleDateString()} ·{" "}
              {data.duration_ms}ms
            </p>
            {data.best_process && (
              <p className="mt-2 text-sm text-foreground">
                Recommended route: {procLabel(data.best_process)}
              </p>
            )}
          </div>
          <StatusBadge
            verdict={data.verdict}
            label={verdictLabel(data.verdict, true)}
          />
        </CardContent>
      </Card>

      {/* Geometry Overview */}
      {"faces" in geo && (
        <section>
          <SectionHeading>Geometry</SectionHeading>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard label="Faces" value={String(data.face_count)} />
            {geo.volume_mm3 != null && (
              <StatCard
                label="Volume"
                value={`${(Number(geo.volume_mm3) / 1000).toFixed(1)} cm3`}
              />
            )}
            {geo.bounding_box_mm && (
              <StatCard
                label="Dimensions"
                value={`${(geo.bounding_box_mm as number[])
                  .map((d: number) => d.toFixed(1))
                  .join(" x ")} mm`}
              />
            )}
            {geo.is_watertight != null && (
              <StatCard
                label="Watertight"
                value={geo.is_watertight ? "Yes" : "No"}
              />
            )}
          </div>
        </section>
      )}

      {/* Issues */}
      {sortedIssues.length > 0 && (
        <section>
          <SectionHeading>Part-level issues ({sortedIssues.length})</SectionHeading>
          <div className="space-y-2">
            {sortedIssues.map((issue: Issue, i: number) => (
              <Card key={i} className="p-3">
                <div className="flex items-center gap-2">
                  <StatusBadge severity={issue.severity} size="sm" />
                  <span className="num text-xs text-muted-foreground">
                    {issue.code}
                  </span>
                </div>
                <p className="mt-1 text-sm text-foreground">{issue.message}</p>
                {issue.fix_suggestion && (
                  <p className="mt-1 text-sm text-primary">
                    {issue.fix_suggestion}
                  </p>
                )}
              </Card>
            ))}
          </div>
        </section>
      )}

      {/* Process Ranking */}
      {sortedProcesses.length > 0 && (
        <section>
          <SectionHeading>Process ranking</SectionHeading>
          <p className="mb-3 text-sm text-muted-foreground">
            Findings below apply to each named process. A failure on another
            candidate process does not mean the recommended route fails.
          </p>
          <Card className="overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Process</TableHead>
                  <TableHead numeric>Suitability</TableHead>
                  <TableHead>Verdict</TableHead>
                  <TableHead>Material</TableHead>
                  <TableHead>Machine</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedProcesses.map((ps: ProcessScore) => (
                  <TableRow key={ps.process} className="h-11">
                    <TableCell className="font-medium text-foreground">
                      {procLabel(ps.process)}
                      {ps.issues.length > 0 && (
                        <details className="mt-2 min-w-48 max-w-md font-normal">
                          <summary className="cursor-pointer text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            {procLabel(ps.process)} issues ({ps.issues.length})
                          </summary>
                          <div className="mt-2 whitespace-normal">
                            <IssueList items={ps.issues.map((issue, i) => ({
                              key: `${ps.process}#${i}`,
                              issue,
                              faces: [],
                            }))} />
                          </div>
                        </details>
                      )}
                    </TableCell>
                    <TableCell numeric>{Math.round(ps.score * 100)}%</TableCell>
                    <TableCell>
                      <StatusBadge verdict={ps.verdict} size="sm" />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {ps.recommended_material ?? "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {ps.recommended_machine ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </section>
      )}

      {/* CTA Footer */}
      <Card>
        <CardContent className="text-center">
          <p className="text-sm text-muted-foreground">
            This is a shared analysis from ScaleCAD.
          </p>
          <Button asChild className="mt-3">
            <Link href="/">View on ScaleCAD</Link>
          </Button>
        </CardContent>
      </Card>
    </PublicShell>
  );
}
