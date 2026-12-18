'use client';

import { FormEvent, useState } from 'react';

export default function LoginForm() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: f.get('username'), password: f.get('password') }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? 'เข้าสู่ระบบไม่สำเร็จ');
      window.location.assign(j.redirect ?? '/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เข้าสู่ระบบไม่สำเร็จ');
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} style={{ display: 'grid', gap: '.5rem', maxWidth: 320 }}>
      <label>ชื่อผู้ใช้ <input name="username" data-testid="login-username" autoComplete="username" required /></label>
      <label>รหัสผ่าน <input name="password" type="password" data-testid="login-password" autoComplete="current-password" required /></label>
      {error && <p data-testid="login-error" className="error" role="alert">{error}</p>}
      <button type="submit" data-testid="login-submit" disabled={busy}>{busy ? 'กำลังเข้าสู่ระบบ…' : 'เข้าสู่ระบบ'}</button>
    </form>
  );
}
