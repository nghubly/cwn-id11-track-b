'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';

type Item = {
  id: string;
  item_name: string;
  unit: string | null;
  urgent: boolean;
  status: string;
  original_status: string | null;
  seq: number | string | null;
  attempts: number;
  upstream: string | null;
  request_id: string | null;
  category: string | null;
  gender: string | null;
  colour: string | null;
  conf_pct: number | null;
  description: string | null;
  width: number | null;
  height: number | null;
  error?: string | null;
};

type CurrentUser = { role: string };
const STATUSES = ['OK', 'WARN', 'ALERT', 'INVALID'] as const;

export default function ResultsClient({ reviewer: initialReviewer = false }: { reviewer?: boolean }) {
  const [items, setItems] = useState<Item[]>([]);
  const [reviewer, setReviewer] = useState(initialReviewer);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState<Item | null>(null);
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('WARN');
  const [reason, setReason] = useState('');
  const [overrideError, setOverrideError] = useState('');
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/items', { cache: 'no-store' });
      if (response.status === 401) {
        window.location.assign('/login');
        return;
      }
      if (!response.ok) throw new Error('โหลดผลการตรวจไม่สำเร็จ');
      const payload = await response.json();
      const rows: Item[] = Array.isArray(payload) ? payload : payload.items;
      setItems(rows); // GET /api/items is already newest first (recv_no DESC)
      setLoadError('');
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'เกิดข้อผิดพลาด');
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    fetch('/api/auth/me', { cache: 'no-store' })
      .then(async (response) => {
        if (response.status === 401) {
          window.location.assign('/login');
          return null;
        }
        if (!response.ok) throw new Error('ตรวจสอบสิทธิ์ไม่สำเร็จ');
        return response.json();
      })
      .then((payload: { user?: CurrentUser } | CurrentUser | null) => {
        if (!payload) return;
        const user = 'user' in payload && payload.user ? payload.user : payload as CurrentUser;
        setReviewer(user.role === 'reviewer');
        void refresh();
      })
      .catch(() => setLoadError('ตรวจสอบสิทธิ์ไม่สำเร็จ'));
  }, [refresh]);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [ready, refresh]);

  function openOverride(item: Item) {
    setSelected(item);
    setStatus('WARN');
    setReason('');
    setOverrideError('');
  }

  async function submitOverride(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setSaving(true);
    setOverrideError('');
    try {
      const response = await fetch(`/api/items/${encodeURIComponent(selected.id)}/override`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, reason }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error ?? 'แก้ผลไม่สำเร็จ');
      setSelected(null);
      await refresh();
    } catch (error) {
      setOverrideError(error instanceof Error ? error.message : 'เกิดข้อผิดพลาด');
    } finally {
      setSaving(false);
    }
  }

  return (
    <main>
      <h1>ผลการตรวจ</h1>
      {loadError && <p role="alert">{loadError}</p>}
      {!ready && !loadError && <p>กำลังโหลด…</p>}
      <div>
        {items.map((item) => (
          <article
            key={item.id}
            data-testid="result-row"
            data-item={item.item_name}
            data-unit={item.unit ?? ''}
            data-urgent={String(item.urgent)}
            data-status={item.status}
            data-original-status={item.original_status ?? item.status}
            data-seq={item.seq == null ? '' : String(item.seq)}
            data-attempts={String(item.attempts)}
            data-upstream={item.upstream ?? ''}
            data-request-id={item.request_id ?? ''}
          >
            <h2>{item.item_name} · <span className={`status-${item.status}`}>{item.status}</span></h2>
            <p>หน่วย: {item.unit ?? '—'} · ด่วน: {item.urgent ? 'ใช่' : 'ไม่'} · สถานะ: {item.status}</p>
            <p>หมวดหมู่: {item.category ?? '—'} · เพศ: {item.gender ?? '—'} · สี: {item.colour ?? '—'}</p>
            <p>ความเชื่อมั่น: {item.conf_pct == null ? '—' : `${item.conf_pct}%`} · ขนาดภาพ: {item.width ?? '?'} × {item.height ?? '?'} · seq: {item.seq ?? '—'} · attempts: {item.attempts}</p>
            <p>รายละเอียด: {item.description ?? '—'}</p>
            {reviewer && <button type="button" data-testid="override-open" onClick={() => openOverride(item)}>แก้ผล</button>}
          </article>
        ))}
      </div>

      {selected && reviewer && (
        <div role="dialog" aria-modal="true" aria-labelledby="override-title">
          <form onSubmit={submitOverride}>
            <h2 id="override-title">แก้ผล: {selected.item_name}</h2>
            <label>สถานะใหม่
              <select data-testid="override-status" value={status} onChange={(event) => setStatus(event.target.value as (typeof STATUSES)[number])}>
                {STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label>เหตุผล
              <textarea data-testid="override-reason" value={reason} onChange={(event) => setReason(event.target.value)} required />
            </label>
            {overrideError && <p data-testid="override-error" role="alert">{overrideError}</p>}
            <button data-testid="override-submit" type="submit" disabled={saving}>{saving ? 'กำลังบันทึก…' : 'บันทึก'}</button>
            <button type="button" onClick={() => setSelected(null)}>ยกเลิก</button>
          </form>
        </div>
      )}
    </main>
  );
}
