'use client';

export default function LogoutButton() {
  return (
    <button type="button" onClick={async () => {
      await fetch('/api/auth/logout', { method: 'POST' });
      window.location.assign('/login');
    }}>ออกจากระบบ</button>
  );
}
