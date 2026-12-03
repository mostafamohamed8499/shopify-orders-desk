# Shopify Orders Desk

A desktop app (macOS and Windows) for running a Shopify store's orders day to day, built for stores that confirm orders on WhatsApp and ship cash-on-delivery through a local courier. The interface is in Arabic or English. [العربية ↓](#بالعربي)

![Orders Desk icon](assets/icon.png)

## What it does

- **Live orders.** Pulls new and changed orders from Shopify every 15 seconds and shows a desktop notification (with a sound) for each new one. It keeps running in the menu bar or tray when the window is closed.
- **Order pipeline.** Orders move from new, to confirmed (or deposit paid), to shipped, plus cancelled. Every status is stored on the order in Shopify as a tag, so several computers stay in sync.
- **Optional deposit.** Set a deposit per piece to make customers pay a deposit before shipping. Set it to 0 to skip that step.
- **WhatsApp confirmation.** One click opens the customer's chat with a ready message. You write the message yourself in Settings, using placeholders like `{name}`, `{items}`, `{total}` and `{deposit}`.
- **Shipping labels.** Prints A4 labels with your logo, a barcode, the amount to collect and your instructions to the courier.
- **Message orders.** Orders that come in by WhatsApp or Instagram are created in Shopify as real orders. They are never marked paid; payment is set to "Due on fulfillment".
- **Courier integration, either way:**
  - **API.** If your courier has an API, the app creates the shipment directly and writes the tracking number back on the Shopify order. **Bosta** is supported, and adding another courier means adding one adapter file.
  - **Excel sheet.** If your courier has no API, upload the courier's empty upload sheet. The app reads its columns and any dropdown lists (for example the courier's area list), guesses which order field goes in each column (you can change it), and fills a copy of the sheet in the courier's exact format. Without a template it exports a plain sheet.
- **Area matching.** When the courier has an area list (from the API or from the sheet's dropdown), the app guesses each order's area from its address, and you can correct it.
- **Your brand.** Upload your logo and choose the app color and light, dark or system mode.
- **Arabic or English.** Switch the whole interface from the sidebar or Settings; English uses a left-to-right layout. The WhatsApp message and the printed label stay as you write them.
- **After shipping.** Mark orders delivered, returned (with a reason), returned parcel received back, and cash settled by the courier. States only move in order, and cancelled orders are skipped.
- **Returns.** Returns on the way back and received, days since each return (red after the number of days set in Settings), the return rate for the last 30 or 90 days, the governorates with the most returns and the top reasons. When a return is received back, the app can put its pieces back in stock at your primary location (never twice for the same order).
- **Settlement.** What the courier owes you: delivered orders not settled yet, the total and the oldest one. Mark them settled with a date and transfer reference, or import the courier's statement (Excel or CSV): the app matches each line by order number or phone and shows what matches, what differs and what it can't find before you confirm.
- **Update statuses (API mode).** One click asks the courier where each shipment is and suggests which orders to mark delivered or returned. Nothing is written until you confirm.
- **Repeat refusers.** An order whose phone number already has a refused or unreachable return gets a red warning in the list and in the order.
- **Excel reports** of returns and settlements for a date range.
- **Shipping prices** per governorate (and per area, when the courier has an area list) fill in automatically on message orders.

Egypt is the supported country for now: phone numbers, governorates and Bosta.

## Setup

### 1. Create a Shopify app (Dev Dashboard)

1. Open [dev.shopify.com/dashboard](https://dev.shopify.com/dashboard) with the account that owns the store.
2. Go to **Apps → Create app → Start from Dev Dashboard** and give it a name.
3. Under **Versions → Create version**:
   - **App URL**: any URL; the app doesn't use it. Turn off **Embed app in Shopify admin**.
   - **Scopes**:
     ```
     read_orders,write_orders,read_draft_orders,write_draft_orders,read_products,read_payment_terms,write_payment_terms,read_inventory,write_inventory,read_locations
     ```
     `read_inventory`, `write_inventory` and `read_locations` are only used to put returned pieces back in stock; everything else works without them.
   - **Release** the version.
4. Under **API access requests → Protected customer data**, request **Name**, **Phone**, **Address** and **Email**. Without them Shopify returns empty customer details.
5. **Install** the app on your store, then copy the **Client ID** and **Client secret** from **Settings**.

The app uses the *client credentials grant*, which only works when the app and the store are in the same Dev Dashboard organization. If you see `shop_not_permitted`, the store is in another organization. As an alternative, you can use an Admin API token (`shpat_…`) from a custom app.

### 2. Run it

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm start
```

In **Settings (الإعدادات)**, fill in:

- **Shopify**: your store domain (`your-store.myshopify.com`) plus the Client ID and secret. Press Save, then Test.
- **Store**: store name, phone, deposit per piece (0 = none), how customers pay the deposit, and courier instructions for the label.
- **Look**: logo, light/dark mode and the app color.
- **WhatsApp message**: edit the text. The placeholders are listed under the box.
- **Courier**: choose a connection method.
  - **API**: pick the courier, paste the API key, press **Test**, then **Update areas**. For Bosta, create an API key with Read/Write access in your Bosta dashboard ([Bosta's guide](https://docs.bosta.co/docs/how-to/get-your-api-key)).
  - **Excel**: upload the courier's empty upload sheet, check which order field fills each column, and press **Save columns**.

Secrets (Shopify secret, tokens, courier API key) are encrypted on the computer with Electron `safeStorage`: Keychain on macOS, DPAPI on Windows.

### 3. Build installers

```bash
npm run dist:mac   # dmg for Apple silicon and Intel
npm run dist:win   # NSIS installer (best built on Windows)
```

The builds are not code-signed. On macOS, right-click the app and choose **Open** the first time. On Windows, choose **More info → Run anyway**. There is also a GitHub Actions workflow (`.github/workflows/build.yml`) that runs the tests on every push and builds both installers when you push a tag like `v1.0.0`.

## What is stored on the Shopify order

| Where | Meaning |
|---|---|
| tag `deposit-<amount>` | deposit received (the largest one counts) |
| tag `confirmed` | order confirmed (when there is no deposit step) |
| tag `shipped` | handed to the courier |
| tag `courier-exported` | already sent to the courier, so it is never sent twice |
| tag `courier-<id>` | sent through that courier's API (e.g. `courier-bosta`) |
| tag `whatsapp-order` | created in the app as a message order |
| metafield `orders_desk.courier_area` | the courier area chosen for the order |
| metafield `orders_desk.tracking_number` | the courier's tracking number (API mode) |
| tag `delivered` + `orders_desk.delivered_at` | delivered and paid |
| tag `returned` + `orders_desk.return_reason`, `orders_desk.returned_at` | returned; reason is `refused`, `unreachable`, `wrong_address`, `exchange` or `other` |
| tag `return-received` + `orders_desk.return_received_at` | the returned parcel is back with you; `orders_desk.restocked = true` once its pieces are back in stock |
| tag `cod-settled` + `orders_desk.settled_at`, `orders_desk.settlement_ref` | the courier transferred the money |

Tags are only ever added, never removed.

## Translations

Arabic is the source text. English lives in `src/shared/strings-en.js`, keyed by the Arabic string; `npm test` fails if a string passed to `t()` has no English entry. Text the app renders without `t()` is swapped automatically when it matches an entry exactly.

## Adding a courier API

Create `src/main/couriers/<name>.js` exporting `id`, `name`, `nameAr`, `needsArea`, `test(cfg)`, `areas(cfg)` and `createShipment(cfg, shipment)` (see `bosta.js`), then add it to `src/main/couriers/index.js`. Optionally export `trackStates(cfg, trackingNumbers)` to enable **Update statuses**: return `{ tracking, suggest }` per shipment, where `suggest` is `'delivered'`, `'returned'` or `null`. Area labels written as ` ( governorate ) area` work with the area matcher out of the box.

## Development

```bash
npm test          # logic tests: orders, WhatsApp text, labels, area matching, Excel templates, Bosta (mocked), sync, Shopify client
npm run preview   # builds test/out/ui-preview.html: the UI with sample data, in a normal browser
npm run icons     # regenerates the icons (needs Playwright)
```

If LibreOffice is installed, `npm test` also opens the generated courier sheet in it to check that a spreadsheet app reads it correctly.

## License

MIT. The bundled IBM Plex Sans Arabic fonts are under the [SIL Open Font License 1.1](https://github.com/IBM/plex/blob/master/LICENSE.txt).

---

<div dir="rtl">

## بالعربي

**Shopify Orders Desk** برنامج ديسكتوب (ماك وويندوز) لإدارة أوردرات أي متجر على Shopify، معمول للمتاجر اللي بتأكد الأوردرات على واتساب وبتشحن بالدفع عند الاستلام.

### بيعمل إيه

- **الأوردرات أول بأول:** بيسحب الأوردرات الجديدة كل 15 ثانية، مع إشعار وصوت لكل أوردر جديد. بيفضل شغال في الخلفية لما تقفل النافذة.
- **مراحل الأوردر:** جديد ← مؤكد (أو دفع العربون) ← اتشحن، وملغي. الحالة بتتسجل على الأوردر في Shopify كتاج، فكذا جهاز بيشوفوا نفس الحاجة.
- **العربون اختياري:** حط العربون لكل قطعة، أو 0 لو مش بتاخد عربون.
- **رسالة التأكيد على واتساب:** بتكتب نص الرسالة بنفسك من الإعدادات، والكلمات اللي بين `{}` بتتبدّل لوحدها: `{name}` و `{items}` و `{total}` و `{deposit}`.
- **البوليصة:** طباعة A4 فيها اللوجو بتاعك، وباركود، والمبلغ المطلوب تحصيله، وتعليماتك للمندوب.
- **أوردرات الرسايل:** أوردرات واتساب وإنستجرام بتتسجل في Shopify كأوردرات حقيقية، من غير ما تتسجل مدفوعة.
- **الربط مع شركة الشحن، بطريقتين:**
  - **API:** لو شركة الشحن عندها API، البرنامج بيعمل الشحنة عندهم على طول ويكتب رقم التتبع على الأوردر في Shopify. **بوسطة** مدعومة دلوقتي.
  - **شيت Excel:** لو مالهاش API، ارفع شيت الرفع الفاضي بتاع الشركة. البرنامج بيقرا الأعمدة وقايمة المناطق منه، وبيخمّن كل عمود بيتملي بإيه (وتقدر تغيّره)، وبيطلع الشيت بنفس شكل الشركة بالظبط.
- **الشكل:** اللوجو، ولون البرنامج، وفاتح أو غامق أو زي الجهاز.
- **بعد الشحن:** «اتسلّم»، «مرتجع» بالسبب، «اتستلم المرتجع»، و«اتحصّل» لما شركة الشحن تحوّل الفلوس. الحالات بتمشي بالترتيب، والأوردر الملغي مبيتعلّمش.
- **المرتجعات:** اللي في الطريق واللي رجع، وعدد الأيام من ساعة ما رجع (بالأحمر بعد المدة اللي في الإعدادات)، ونسبة المرتجع في آخر 30 أو 90 يوم، وأكتر المحافظات والأسباب. ولما المرتجع يوصلك تقدر ترجّع القطع للمخزون في Shopify.
- **التحصيل:** الفلوس اللي على شركة الشحن، وتعلّم الأوردرات «اتحصّل» بالتاريخ ورقم التحويل، أو تستورد كشف حساب الشركة (Excel أو CSV) والبرنامج يطابقه برقم الأوردر أو الموبايل قبل ما تأكد.
- **تحديث الحالات (لو الربط بالـ API):** زرار بيسأل شركة الشحن عن كل شحنة، ويقترح الأوردرات اللي تتعلّم «اتسلّم» أو «مرتجع»، ومفيش حاجة بتتكتب غير لما تأكد.
- **تنبيه العميل اللي رجّع قبل كده:** لو نفس الموبايل عليه مرتجع «رفض الاستلام» أو «مش بيرد»، بيظهر تنبيه أحمر.
- **عربي أو إنجليزي:** تغيّر لغة البرنامج كله من زرار في الجنب أو من الإعدادات.

### التشغيل

1. اعمل App من [Dev Dashboard](https://dev.shopify.com/dashboard) بالصلاحيات اللي فوق، واطلب **Protected customer data** (الاسم، الموبايل، العنوان، الإيميل)، ونزّله على متجرك، وخد الـ Client ID والـ Client secret.
2. نزّل [Node.js](https://nodejs.org) نسخة 20 أو أحدث، وبعدين شغّل:

   ```bash
   npm install
   npm start
   ```

3. من **الإعدادات** حط دومين المتجر والـ Client ID والـ Secret، وبيانات المتجر، وشركة الشحن.

نسخة التسطيب: `npm run dist:mac` للماك، و `npm run dist:win` للويندوز.

</div>
