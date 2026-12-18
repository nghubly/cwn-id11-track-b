import { requirePageRole } from '@/lib/auth';
import { MAX_BATCH, MAX_FILE_BYTES, MAX_URGENT_BATCH } from '@/lib/rules';
import SubmitForm from './SubmitForm';

export const dynamic = 'force-dynamic';

export default async function SubmitPage() {
  const user = await requirePageRole('submitter');
  return (
    <main>
      <h1>ส่งรูปสินค้า · ร้าน {user.unit}</h1>
      <p>ชุดละ 1–{MAX_BATCH} รูป · JPG/PNG ไม่เกิน {MAX_FILE_BYTES.toLocaleString()} ไบต์ · ชุดด่วนไม่เกิน {MAX_URGENT_BATCH} รูป</p>
      <SubmitForm />
    </main>
  );
}
