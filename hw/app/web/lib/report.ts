// lib/report.ts · daily report per unit (G9 · G10 · G11) · shared by /report, /api/report, /api/report.csv
import { query } from './db';
import { alertAttr, okRateDenominator, okRateText } from './rules';

export const UNITS = ['U1', 'U2'] as const;
export const CSV_HEADER = 'date,unit,total,ok,warn,alert,invalid,error,ok_rate';

export interface ReportRow {
  date: string;
  unit: string;
  total: number;
  ok: number;
  warn: number;
  alert: number;
  invalid: number;
  error: number;
  ok_rate: string;      // '70.0' | 'NA'
  alert_attr: 'red' | 'none';
}

/** Today in Asia/Bangkok as YYYY-MM-DD. */
export function todayBangkok(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(now);
}

export function parseDate(raw: string | null | undefined): string | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw ? null : raw;
}

/** Uses the post-override status; the day of an item is its submit date in Asia/Bangkok. */
export async function buildReport(date: string): Promise<ReportRow[]> {
  const { rows } = await query<{ unit: string; status: string; n: number }>(
    `SELECT unit, status, count(*)::int AS n FROM items
      WHERE (created_at AT TIME ZONE 'Asia/Bangkok')::date = $1::date
        AND status IN ('OK','WARN','ALERT','INVALID','ERROR')
      GROUP BY unit, status`,
    [date],
  );
  const n = (u: string, s: string) => rows.find((r) => r.unit === u && r.status === s)?.n ?? 0;
  return UNITS.map((unit) => {
    const c = { ok: n(unit, 'OK'), warn: n(unit, 'WARN'), alert: n(unit, 'ALERT'), invalid: n(unit, 'INVALID'), error: n(unit, 'ERROR') };
    const d = okRateDenominator(c);
    return {
      date, unit, ...c,
      total: c.ok + c.warn + c.alert + c.invalid + c.error,
      ok_rate: okRateText(c.ok, d),
      alert_attr: alertAttr(c.ok, d),
    };
  });
}

export function toCsv(rows: ReportRow[]): string {
  const lines = rows.map((r) => [r.date, r.unit, r.total, r.ok, r.warn, r.alert, r.invalid, r.error, r.ok_rate].join(','));
  return [CSV_HEADER, ...lines].join('\r\n') + '\r\n';
}
