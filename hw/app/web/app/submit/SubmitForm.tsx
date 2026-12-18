'use client';

import { FormEvent, useState } from 'react';

export default function SubmitForm() {
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const input = form.elements.namedItem('files') as HTMLInputElement;
    const urgent = (form.elements.namedItem('urgent') as HTMLInputElement).checked;
    const fd = new FormData();
    for (const f of Array.from(input.files ?? [])) fd.append('files[]', f, f.name);
    fd.append('urgent', urgent ? 'true' : 'false');
    setBusy(true);
    setError('');
    setDone('');
    try {
      const r = await fetch('/api/batches', { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { window.location.assign('/login'); return; }
      if (!r.ok) {
        const ra = r.headers.get('Retry-After');
        throw new Error((j.error ?? `ส่งไม่สำเร็จ (HTTP ${r.status})`) + (ra ? ` · ลองใหม่ใน ${ra} วินาที` : ''));
      }
      setDone(`รับแล้ว ${j.count} รูป${j.urgent ? ' (ด่วน)' : ''}`);
      form.reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ส่งไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} style={{ display: 'grid', gap: '.5rem', maxWidth: 480 }}>
      <input type="file" name="files" multiple accept=".jpg,.jpeg,.png" data-testid="submit-files" />
      <label><input type="checkbox" name="urgent" data-testid="submit-urgent" /> งานด่วน</label>
      {error && <p data-testid="submit-error" className="error" role="alert">{error}</p>}
      {done && <p className="ok" role="status">{done} · <a href="/results">ดูผล</a></p>}
      <button type="submit" data-testid="submit-send" disabled={busy}>{busy ? 'กำลังส่ง…' : 'ส่ง'}</button>
    </form>
  );
}
