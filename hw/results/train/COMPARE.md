# COMPARE · ShopSnap (M4)

> โครงร่างเตรียมไว้ก่อนเช่าเครื่อง · ตัวเลขทุกช่องเติมหลังรันจริงด้วย `python3 hw/app/ai/eval/metrics.py hw/results/train/val_predictions.jsonl` (ห้ามพิมพ์ตัวเลขเอง) · สูตรตาม PROBLEM ส่วน 6 (ทศนิยม 1 ตำแหน่ง · `acc_mean` เฉลี่ยจากค่าที่ยังไม่ปัด)

## 1 · ตัวชี้วัดบน Validation (1,000 ชิ้น · แถว 9,000–9,999 · คำนวณซ้ำจาก `val_predictions.jsonl`)

| โมเดล | M | error | `acc_category` | `acc_gender` | `acc_colour` | **`acc_mean`** |
|---|---|---|---|---|---|---|
| Baseline (`Qwen/Qwen3-VL-2B-Instruct` ไม่ใส่ adapter) | | | | | | |
| โมเดลที่เทรน (`trained` · LoRA) | | | | | | |
| ส่วนต่าง (เป้า ≥ 3.0) | | | | | | |

ค่าที่ใช้ร่วมกันทั้ง 2 โมเดล: prompt [`prompt.md`](prompt.md) · `image_size` ___ · `temperature` 0 · `max_tokens` 160 · ผ่าน NGINX `127.0.0.1:8080` ระบบแบบที่ 3 · `selected_checkpoint` ___ (เลือกจาก validation เท่านั้น · `train-config.json`)

## 2 · รายการของชุดวัดผลลับที่ดูด้วยตาแล้วโมเดลที่เทรนตอบผิด (3–10 `id` · ≥ 80% ต้องผิดจริง)

ดูภาพจาก `hidden_eval/` บนเครื่องที่เช่าหรือเครื่องเรา (ห้าม commit ภาพ) · ลงเฉพาะรายการที่ดูเองแล้วมั่นใจว่าผิด

| `id` | `answer` ของโมเดล (category · gender · colour) | ที่เห็นด้วยตา | สาเหตุ |
|---|---|---|---|
| | | | |

**จัดกลุ่มสาเหตุ:** (เช่น ภาพ 60 × 80 เล็กจนแยกสีใกล้กันไม่ได้ · เพศ Unisex กับ Men/Women · สีหลายสีบนชิ้นเดียว · Accessories กับ Apparel ที่คล้ายกัน)

## 3 · Overfitting (อ้าง `train-log.csv` · `val-log.csv` ≥ 2 epoch)

| epoch | step | train_loss (เฉลี่ยท้าย epoch) | val_loss | val_metric (`acc_mean`) |
|---|---|---|---|---|
| | | | | |

ข้อสรุป: ___ · สิ่งที่ควรทำต่อ: ___
