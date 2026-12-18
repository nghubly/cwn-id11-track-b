import { getCurrentUser } from '@/lib/auth';
import LogoutButton from './LogoutButton';

const LINKS: Record<string, [string, string][]> = {
  submitter: [['/submit', 'ส่งงาน'], ['/results', 'ผล']],
  reviewer: [['/results', 'ผล'], ['/report', 'รายงาน']],
  admin: [['/telemetry', 'สถานะระบบ']],
};

export default async function Nav() {
  const user = await getCurrentUser().catch(() => null);
  return (
    <header className="nav">
      <strong>ShopSnap</strong>
      {user && LINKS[user.role]?.map(([href, label]) => <a key={href} href={href}>{label}</a>)}
      <span className="spacer" />
      {user ? <><span>{user.username}{user.unit ? ` (${user.unit})` : ''}</span><LogoutButton /></> : <a href="/login">เข้าสู่ระบบ</a>}
    </header>
  );
}
