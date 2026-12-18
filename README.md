แบบทดสอบจบการศึกษา Teaching CWN

ชื่อ-นามสกุล: อรอุมา รุณรู้รอบ
รหัสพนักงาน: <รหัสพนักงาน>
เลขผู้สอบ: 11
repository นี้: แทร็ก B ข้อ 4 ShopSnap

แทร็ก A: ข้อ 10 CoolerCheck
github.com/nghubly/cwn-id11-track-a

แทร็ก B: ข้อ 4 ShopSnap
github.com/nghubly/cwn-id11-track-b

---

# ShopSnap · ติดป้ายสินค้าจากรูป (แทร็ก B)

nonce: `26wzgy4vof17` · ป้ายเครื่อง (tag): `hw-11b-26wzgy` · SEED: `3029170927`

อัปโหลดรูปสินค้าเป็นชุด → Qwen3-VL-2B-Instruct + LoRA ที่เทรนเองตอบหมวดหมู่ เพศ สี และคำบรรยายสั้น → เว็บแปลงเป็นสถานะ `OK` / `WARN` / `ALERT` / `INVALID` → ผู้ตรวจรายการแก้ผลได้ → รายงานรายวันต่อร้านค้า

## เปิดโหมดจำลอง (ไม่ต้องมี GPU)

```bash
cd hw/app
cp .env.example .env
docker compose up -d --build
```

แล้วเปิด `http://127.0.0.1:3430` · ตรวจสุขภาพที่ `GET /api/health`

## เอกสาร

| ระยะ | เอกสาร |
|---|---|
| โจทย์ | [hw/docs/PROBLEM.md](hw/docs/PROBLEM.md) |
| A · Requirement และ Design | [USER-STORIES](hw/docs/USER-STORIES.md) · [REQUIREMENTS](hw/docs/REQUIREMENTS.md) · [DESIGN](hw/docs/DESIGN.md) · [TEST-DATA](hw/docs/TEST-DATA.md) |
| B · Planning และ Build | [hw/plan/](hw/plan/) · [hw/agent-team/](hw/agent-team/) · [hw/app/](hw/app/) |
| M · C · ผลบน GPU | [hw/results/](hw/results/) |
| D · Verification | [hw/test/](hw/test/) |
| E · ส่งมอบ | [hw/DELIVERY.md](hw/DELIVERY.md) |
| พรอมต์ที่ใช้ | [hw/PROMPTS.md](hw/PROMPTS.md) |
