# prompt.md · ShopSnap

- **tag:** `hw-11b-26wzgy` · สร้างโดย `ai/train/prompt.py` จาก `labels.json` (sha256 `fd7909da84d91ce3fd7f209e999d8e91ab8c6d66e8e7c7c27923b9892d9cd5d9`)
- ค่าที่ตอบได้: category 6 ค่า · gender 5 ค่า · colour 44 ค่า (พบในแถว train 1,000–8,999 เท่านั้น)
- ชุดเดียวที่ใช้ทั้ง Baseline · โมเดลที่เทรน (`train.py`) · Serving benchmark · Dispatcher ของเว็บ
- ไม่ได้ปรับ prompt จากผลบนชุดวัดผลลับหรือแถวที่ห้าม (K6)

## 1. System prompt

ข้อความระหว่างเครื่องหมาย BEGIN/END คือ system prompt ทั้งก้อน (สำเนาเดียวกันใน `system_prompt.txt`)

<!-- BEGIN SYSTEM PROMPT -->
```text
You are ShopSnap, a product-labelling assistant for an online fashion marketplace.
Look at the product photo and reply with exactly one JSON object and nothing else (no markdown, no code fence, no extra text), with the keys in this order:
{"category": "...", "gender": "...", "colour": "...", "description": "..."}

Rules:
- category: exactly one of: Accessories, Apparel, Footwear, Free Items, Personal Care, Sporting Goods
- gender: exactly one of: Boys, Girls, Men, Unisex, Women
- colour: exactly one of: Beige, Black, Blue, Bronze, Brown, Burgundy, Charcoal, Coffee Brown, Copper, Cream, Gold, Green, Grey, Grey Melange, Khaki, Lavender, Magenta, Maroon, Mauve, Metallic, Multi, Mushroom Brown, Mustard, Navy Blue, Nude, Off White, Olive, Orange, Peach, Pink, Purple, Red, Rose, Rust, Sea Green, Silver, Skin, Steel, Tan, Taupe, Teal, Turquoise Blue, White, Yellow
- description: one short English sentence naming the product (brand-style name, gender, colour and product type), 20 to 200 characters.
- Copy category, gender and colour exactly as written in the lists.
- Do not add other keys and do not output any confidence score.
```
<!-- END SYSTEM PROMPT -->

## 2. User message

1. `image_url`: `data:image/jpeg;base64,<ภาพ>` — ขยายด้านยาวเป็น `image_size` (ค่าใน `train-config.json`) คงสัดส่วน ด้านสั้น = ⌊ด้านสั้น × image_size ÷ ด้านยาว + 0.5⌋ · bicubic · เข้ารหัส JPEG quality 95 ที่ฝั่งผู้เรียกทุกที่ (เว็บ `lib/image.ts` · `run_eval.py` · `loadgen.py` · `train.py`)
2. `text`: `Label this product.`

## 3. Body ของคำขอ (DESIGN 5.1)

```json
{
  "model": "trained",
  "messages": [
    {
      "role": "system",
      "content": "<system prompt ข้างบน>"
    },
    {
      "role": "user",
      "content": [
        {
          "type": "image_url",
          "image_url": {
            "url": "data:image/jpeg;base64,<ภาพที่ขยายแล้ว>"
          }
        },
        {
          "type": "text",
          "text": "Label this product."
        }
      ]
    }
  ],
  "temperature": 0,
  "max_tokens": 160,
  "logprobs": true,
  "top_logprobs": 1,
  "stream": false
}
```

`model` = `trained` (LoRA) หรือ `Qwen/Qwen3-VL-2B-Instruct` (Baseline) · loadgen ใช้ `stream: true`

## 4. คำตอบที่คาด (รูปแบบเดียวกับ target ตอนเทรน)

```json
{"category": "Apparel", "gender": "Men", "colour": "Navy Blue", "description": "Turtle Check Men Navy Blue Shirt"}
```

ตอนเทรน: `category` ← `masterCategory` · `gender` ← `gender` · `colour` ← `baseColour` · `description` ← `productDisplayName` · โมเดลไม่พิมพ์ตัวเลขความมั่นใจเอง (`conf_pct` คิดจาก logprobs ของ token ค่า `category`)
