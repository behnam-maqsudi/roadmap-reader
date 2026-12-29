# چک‌پوینت پایان فاز ۱۵ — بایگانی ماندگار

سرور کامل تا پایان فاز ۱۵: Fastify + Prisma + PostgreSQL. احراز هویت، کش و صف هنوز نیستند (فازهای بعد).

## پیش‌نیاز آفلاین

- Node.js و پکیج‌ها از قبل نصب شده باشند (`npm install` در همین پوشه، وقتی اینترنت هست).
- PostgreSQL محلی روشن باشد و دیتابیس `safir_db` ساخته شده باشد.
- از روی `.env.example` فایل `.env` بساز و `DATABASE_URL` واقعی خودت را بگذار؛ `.env` را کامیت نکن.

## اجرا

```bash
npx prisma migrate dev --name init_safir_schema
npx prisma generate
npm run seed
npm run dev
```

نکته: نام فایل پیکربندی باید `prisma.config.ts` باشد تا Prisma CLI پیدایش کند.

## روت‌ها و خروجی مورد انتظار

| روت | رفتار |
|---|---|
| `GET /health` | سلامت سرور و دیتابیس؛ قطعی دیتابیس یعنی `503` |
| `POST /api/chat` | مشتری upsert و هر دو پیام ذخیره می‌شوند؛ پیام خالی/عددی `400` |
| `POST /api/orders` | ثبت سفارش `201`؛ شماره تکراری `409`؛ فیلد ناقص `400` |
| `GET /api/orders/:orderNumber` | سفارش + نام و تلفن مشتری؛ نبودن `404` |
| `PATCH /api/orders/:orderNumber` | تمرین اول: تغییر `status`/`city`؛ نبودن `404` |
| `GET /api/customers/:phone/chats` | تمرین دوم: تاریخچه چت به ترتیب زمان؛ مشتری ناموجود `404` |

آزمون زلزله: سرور را خاموش و روشن کن و `GET /api/orders/2001` را دوباره بفرست؛ داده باید سر جایش باشد.

## عیب‌یابی سریع

- `DATABASE_URL تنظیم نشده` → فایل `.env` نیست یا کنار `server.js` نیست.
- خطای اتصال در `/health` → PostgreSQL خاموش است یا رمز/پورت در `DATABASE_URL` غلط است.
- `prisma.customer is not a function` → بعد از تغییر اسکیما `npx prisma generate` نزده‌ای.
- جدول وجود ندارد → `npx prisma migrate dev` اجرا نشده یا روی دیتابیس دیگری اجرا شده است.
