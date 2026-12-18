// lib/telemetry.ts · FR-09 · DESIGN 6.5 · everything comes from the attempts table (reset clears it)
import { query } from './db';

export interface UpstreamRow { upstream: string; state: 'up' | 'down'; count: number; last_at: string | null }
export interface Telemetry { pending: number; upstreams: UpstreamRow[] }

export const DOWN_SILENCE_S = 30;

export async function getTelemetry(): Promise<Telemetry> {
  const pending = (await query<{ p: number }>(
    `SELECT count(*)::int AS p FROM items WHERE NOT urgent AND status IN ('QUEUED','PROCESSING')`,
  )).rows[0]?.p ?? 0;

  const { rows } = await query<{
    upstream: string; count: number; last_status: number | null; last_resp: Date | null;
  }>(
    `SELECT a.upstream,
            count(*) FILTER (WHERE a.http_status IS NOT NULL)::int AS count,
            (SELECT b.http_status FROM attempts b WHERE b.upstream = a.upstream
              ORDER BY b.started_at DESC, b.id DESC LIMIT 1) AS last_status,
            max(a.started_at) FILTER (WHERE a.http_status IS NOT NULL) AS last_resp
       FROM attempts a
      WHERE a.upstream IS NOT NULL AND a.upstream <> ''
      GROUP BY a.upstream
      ORDER BY a.upstream`,
  );
  const now = Date.now();
  const fresh = (r: (typeof rows)[number]) => r.last_resp !== null && now - new Date(r.last_resp).getTime() <= DOWN_SILENCE_S * 1000;
  const anyFresh = rows.some(fresh);
  const upstreams = rows.map((r) => {
    // (a) latest row has no response · (b) silent for 30 s while another upstream answered
    const down = r.last_status === null || (!fresh(r) && anyFresh);
    return { upstream: r.upstream, count: r.count, state: down ? 'down' as const : 'up' as const,
      last_at: r.last_resp ? new Date(r.last_resp).toISOString() : null };
  });
  return { pending, upstreams };
}
