// /telemetry · FR-09 · admin only · pending normal items + one upstream-row per upstream (DESIGN 6.5)
import { requirePageRole } from '@/lib/auth';
import { getTelemetry } from '@/lib/telemetry';
import AutoRefresh from './AutoRefresh';

export const dynamic = 'force-dynamic';

export default async function TelemetryPage() {
  await requirePageRole('admin');
  const t = await getTelemetry();
  return (
    <main>
      <h1>สถานะระบบ</h1>
      <p>งานปกติที่รอ (QUEUED + PROCESSING): <strong data-testid="telemetry-pending">{t.pending}</strong></p>
      <table>
        <thead><tr><th>upstream</th><th>state</th><th>คำตอบ (ตั้งแต่ reset)</th><th>ตอบล่าสุด</th></tr></thead>
        <tbody>
          {t.upstreams.map((u) => (
            <tr key={u.upstream} data-testid="upstream-row" data-upstream={u.upstream} data-state={u.state} data-count={u.count}>
              <td>{u.upstream}</td><td>{u.state}</td><td>{u.count}</td><td>{u.last_at ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <AutoRefresh ms={5000} />
    </main>
  );
}
