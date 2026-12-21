# DATA-CARD · ShopSnap

- **tag:** `hw-11b-26wzgy` · **SEED:** `3029170927` (การแบ่งข้อมูลกำหนดด้วยเลขแถวตามโจทย์ ไม่ได้สุ่ม)
- **Dataset:** [`ashraq/fashion-product-images-small`](https://huggingface.co/datasets/ashraq/fashion-product-images-small) split `train` · revision `3859c76db2f6f3d3b9a3863345e3ccdbff75879d`
- **License (จาก dataset card):** ไม่พบใน dataset card — ตรวจหน้า Dataset ด้วยตาแล้วแก้บรรทัดนี้
- **สร้างเมื่อ (UTC):** 2026-12-21T11:57:01Z · โดย `ai/train/prepare_data.py`

## การแบ่ง

| ชุด | แถว (เริ่มที่ 0) | จำนวน |
|---|---|---:|
| train | 1,000–8,999 | 8,000 |
| validation | 9,000–9,999 | 1,000 |
| **รวม** | | **9,000** |

- โหลดด้วย `load_dataset(..., split="train[1000:10000]")` · แถว 0–999 และ ≥ 10,000 ไม่ถูกถอดรหัส ไม่ถูกเขียน และไม่ถูกใช้ในการเทรน การเลือก checkpoint หรือการปรับ prompt (NFR-07 · K6)
- ไฟล์ภาพเก็บเป็นไบต์ต้นฉบับ (ไม่เข้ารหัสใหม่) · `split.json` เก็บ sha256 ของไฟล์ภาพเหล่านี้
- ชุดวัดผลลับไม่ถูกอ่านในขั้นนี้และทุกขั้นของการเทรน

## ช่องคำตอบ ← คอลัมน์ของ Dataset

| ช่อง | คอลัมน์ | ค่าว่าง train | ค่าว่าง validation |
|---|---|---:|---:|
| `category` | `masterCategory` | 0 | 0 |
| `gender` | `gender` | 0 | 0 |
| `colour` | `baseColour` | 0 | 0 |
| `description` | `productDisplayName` | 0 | 0 |

รายการ train ที่ช่อง category/gender/colour ว่างยังอยู่ใน `split.json` (จำนวนต้องครบ 8,000) แต่ `train.py` ข้ามรายการนั้นตอนคิด loss

## การกระจาย · category (`masterCategory`)

| category | train | validation | ใน labels.json |
|---|---:|---:|:---:|
| Apparel | 3,884 | 514 | ✓ |
| Accessories | 2,048 | 241 | ✓ |
| Footwear | 1,666 | 198 | ✓ |
| Personal Care | 381 | 44 | ✓ |
| Free Items | 19 | 2 | ✓ |
| Sporting Goods | 2 | 1 | ✓ |
| **รวม** | **8,000** | **1,000** | |

## การกระจาย · gender

| gender | train | validation | ใน labels.json |
|---|---:|---:|:---:|
| Men | 3,960 | 514 | ✓ |
| Women | 3,359 | 402 | ✓ |
| Unisex | 399 | 41 | ✓ |
| Boys | 161 | 28 | ✓ |
| Girls | 121 | 15 | ✓ |
| **รวม** | **8,000** | **1,000** | |

## การกระจาย · colour (`baseColour`)

| colour | train | validation | ใน labels.json |
|---|---:|---:|:---:|
| Black | 1,744 | 231 | ✓ |
| White | 1,001 | 118 | ✓ |
| Blue | 907 | 100 | ✓ |
| Brown | 601 | 85 | ✓ |
| Grey | 501 | 48 | ✓ |
| Red | 440 | 58 | ✓ |
| Green | 391 | 51 | ✓ |
| Pink | 352 | 41 | ✓ |
| Navy Blue | 300 | 46 | ✓ |
| Purple | 294 | 43 | ✓ |
| Silver | 200 | 13 | ✓ |
| Yellow | 143 | 10 | ✓ |
| Beige | 142 | 20 | ✓ |
| Maroon | 110 | 6 | ✓ |
| Gold | 104 | 9 | ✓ |
| Orange | 104 | 19 | ✓ |
| Olive | 79 | 10 | ✓ |
| Cream | 75 | 8 | ✓ |
| Multi | 72 | 12 | ✓ |
| Charcoal | 45 | 1 | ✓ |
| Off White | 41 | 5 | ✓ |
| Steel | 39 | 10 | ✓ |
| Lavender | 35 | 1 | ✓ |
| Peach | 30 | 6 | ✓ |
| Grey Melange | 28 | 4 | ✓ |
| Skin | 28 | 7 | ✓ |
| Khaki | 27 | 4 | ✓ |
| Magenta | 19 | 3 | ✓ |
| Teal | 19 | 4 | ✓ |
| Bronze | 18 | 0 | ✓ |
| Tan | 17 | 6 | ✓ |
| Rust | 13 | 4 | ✓ |
| Copper | 12 | 4 | ✓ |
| Metallic | 11 | 3 | ✓ |
| Mustard | 11 | 0 | ✓ |
| Turquoise Blue | 8 | 2 | ✓ |
| Burgundy | 7 | 0 | ✓ |
| Coffee Brown | 6 | 1 | ✓ |
| Mauve | 6 | 2 | ✓ |
| Mushroom Brown | 6 | 0 | ✓ |
| Sea Green | 5 | 2 | ✓ |
| Rose | 4 | 2 | ✓ |
| Nude | 3 | 0 | ✓ |
| Taupe | 2 | 1 | ✓ |
| **รวม** | **8,000** | **1,000** | |

## ภาพ

| ขนาด (กว้าง×สูง) | จำนวน |
|---|---:|
| 60×80 | 8,993 |
| 53×80 | 3 |
| 60×60 | 2 |
| 60×75 | 1 |
| 54×80 | 1 |

- ชนิดไฟล์: jpg 9,000
- sha256 ซ้ำภายใน train: 58 · ภายใน validation: 2 · ซ้ำข้าม train/validation: 9
- ความยาว `productDisplayName` (train, code point): ต่ำสุด 12 · มัธยฐาน 34 · สูงสุด 82 · < 20 ตัว 104 · > 200 ตัว 0

## ไฟล์ผล

- `split.json` sha256 `9b610562179390f9df63981bd1b1ec1d92a22c286734d26c6ca4ecd49e977d38`
- `labels.json` sha256 `fd7909da84d91ce3fd7f209e999d8e91ab8c6d66e8e7c7c27923b9892d9cd5d9`
- `labels.json`: category 6 ค่า · gender 5 ค่า · colour 44 ค่า (จากแถว train เท่านั้น)
