// /report · daily report per unit (G9 · G10 · G11) · reviewer only · uses post-override status
import { requirePageRole } from '@/lib/auth';
import { buildReport, parseDate, todayBangkok } from '@/lib/report';
import ReportDate from './ReportDate';

export const dynamic = 'force-dynamic';

export default async function ReportPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string | string[] }>;
}) {
  await requirePageRole('reviewer');
  const sp = await searchParams;
  const raw = Array.isArray(sp.date) ? sp.date[0] : sp.date;
  const date = parseDate(raw) ?? todayBangkok();
  const rows = await buildReport(date);

  return (
    <main>
      <h1>รายงานรายวัน</h1>
      <form method="get" action="/report">
        <ReportDate value={date} />
        <button type="submit">แสดง</button>{' '}
        <a href={`/api/report.csv?date=${date}`} data-testid="report-export-csv" download={`report-${date}.csv`}>
          ส่งออก CSV
        </a>
      </form>
      <table>
        <thead>
          <tr>
            <th>ร้าน</th><th>total</th><th>OK</th><th>WARN</th><th>ALERT</th>
            <th>INVALID</th><th>ERROR</th><th>ok_rate</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.unit}
              data-testid="report-row"
              data-unit={r.unit}
              data-ok-rate={r.ok_rate}
              data-alert={r.alert_attr}
              data-total={r.total}
              data-n-ok={r.ok}
              data-n-warn={r.warn}
              data-n-alert={r.alert}
              data-n-invalid={r.invalid}
              data-n-error={r.error}
            >
              <td>{r.unit}</td><td>{r.total}</td><td>{r.ok}</td><td>{r.warn}</td><td>{r.alert}</td>
              <td>{r.invalid}</td><td>{r.error}</td><td>{r.ok_rate}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
