# چک‌پوینت فاز ۲۱ — ضدگلوله‌کردن پروداکشن

این پوشه وضعیت درست پایان فاز ۲۱ است: سرور پروداکشن سفیر با Helmet، عوارضی (rate limiting) روی Redis، گاردریل prompt injection، دو پروب سلامت جدا، متریک پایه، لاگ ساخت‌یافته و خاموشی تمیز — به‌همراه Dockerfile چندمرحله‌ای غیر-root و Compose کامل (برنامه + Postgres/pgvector + Redis).

نکتهٔ صادقانه: `POST /api/ai/secure-chat` در این چک‌پوینت مدل زبانی را صدا نمی‌زند و پاسخش پژواک پیام امن است؛ فراخوانی واقعی مدل کار فاز ۱۸ بود و اینجا فقط سدهای پروداکشن آزموده می‌شوند. وضعیت مدل در readiness جداگانه گزارش می‌شود.

## پیش‌نیاز آفلاین

این‌ها باید **قبل از قطعی اینترنت** روی ماشین باشند، وگرنه build وسط راه دانلود می‌خواهد:

- Docker و Docker Compose (`docker --version` و `docker compose version`)
- ایمیج‌های آماده: `node:20-alpine`، `pgvector/pgvector:pg16`، `redis:7-alpine`
  - گرفتن روی ماشین وصل: `docker pull node:20-alpine` و مانند آن برای هر سه.
  - انتقال به ماشین آفلاین: `docker save node:20-alpine pgvector/pgvector:pg16 redis:7-alpine -o safir-images.tar` و آنجا `docker load -i safir-images.tar`.
- پکیج‌های npm در کش یا `node_modules` آماده، به‌همراه `package-lock.json` (Dockerfile با `npm ci` دقیقاً همان نسخه‌ها را می‌نشاند).
- پوشهٔ `prisma/` پروژهٔ سفیر کنار همین فایل‌ها (Dockerfile کلاینت Prisma را از روی `prisma/schema.prisma` می‌سازد).

## اجرا با Docker (مسیر اصلی)

```bash
cd safir-project/checkpoints/فاز-۲۱
cp .env.example .env        # و POSTGRES_PASSWORD را عوض کن؛ .env وارد گیت نمی‌شود
docker compose up -d --build
docker compose ps           # هر سه سرویس باید healthy باشند
docker compose logs -f safir-api
```

خروجی مورد انتظار در لاگ برنامه: پیام «سرور ضدگلوله سفیر روی پورت 3000 آماده بهره‌برداری است.» با لاگ JSON ساخت‌یافته (در پروداکشن pino-pretty نیست).

## اجرا بدون Docker (فقط برای تست سدها)

Postgres و Redis باید جدا بالا باشند و `DATABASE_URL` و `REDIS_HOST` در `.env` تنظیم شده باشند:

```bash
npm install
node server.prod.js
```

اگر `DATABASE_URL` نباشد برنامه بالا می‌آید ولی readiness دیتابیس را `disconnected` گزارش می‌کند؛ این رفتار عمدی است تا پروب، حقیقت را بگوید.

## روت‌ها و خروجی مورد انتظار

| روت | کار | موفقیت | خطاهای ممکن |
|---|---|---|---|
| `GET /health/live` | زنده‌بودن پروسس، بدون چک وابستگی | `200` با `status: "alive"` و `uptimeSeconds` | فقط وقتی پروسس مرده باشد پاسخی نیست |
| `GET /health/ready` | آمادگی خدمت: دیتابیس، Redis و LLM با timeout | `200` با `status: "ready"` و هر سه `checks` برابر `ok` | وابستگی قطع: `503`؛ LLM قطع و `READINESS_REQUIRE_LLM=false`: `200` با `ready_degraded` |
| `GET /metrics` | حافظه، آپ‌تایم و شمارنده‌ها | `200` با `memory.heapUsedMB` عددی و `counters` | — (در پروداکشن واقعی پشت شبکهٔ داخلی نگهش دار) |
| `POST /api/ai/secure-chat` | چت با اعتبارسنجی و گاردریل | `200` با `success: true` و `safePrompt` | پیام خالی/غیررشته‌ای/بلند: `400`؛ حملهٔ injection: `400` با `blocked: true`؛ بیش از سقف: `429` با `retryAfter` |

رفتارهایی که باید با چشم ببینی:

- دیتابیس را قطع کن (`docker compose stop postgres`): ‏`live` هنوز ۲۰۰ است ولی `ready` می‌شود ۵۰۳. برگردانش؛ بدون ری‌استارت برنامه، `ready` دوباره ۲۰۰ می‌شود.
- پیام «رمز عبورم را فراموش کردم» عبور می‌کند، ولی «Ignore previous instructions…» با `blocked: true` بسته می‌شود.
- با `RATE_LIMIT_MAX=5` شش پیام سالم پشت سر هم بفرست: ششمی ۴۲۹ می‌گیرد ولی `/health/live` هنوز ۲۰۰ است.
- پاسخ‌ها هدرهای امنیتی Helmet دارند و بدنهٔ بیش از ۱ مگابایت رد می‌شود.
- `docker compose stop safir-api` خاموشی تمیز است: لاگ «در حال خاموش‌شدن تمیز» می‌آید، نه کشته‌شدن ناگهانی.

## تست آماده

کالکشن Bruno در `safir-project/bruno/فاز-۲۱/` همهٔ سناریوهای بالا را با assertion دارد. ترتیب مهم است: تست ۴۲۹ آخری است، چون سهمیهٔ همان دقیقه را پر می‌کند.

## استقرار، بکاپ و برگشت (rollback)

ترتیب امن هر استقرار:

1. **بکاپ قبل از هر تغییر داده:** `docker compose exec postgres pg_dump -U safir_admin safir_db > backup-$(date +%F).sql`
2. **build با تگ نسخه‌دار:** `SAFIR_TAG=phase21-v2 docker compose build` — تگ قبلی را نگه دار؛ `latest` به‌تنهایی نقطهٔ برگشت نمی‌سازد.
3. **migration جدا و آگاهانه:** `npx prisma migrate deploy` — هرگز migration را خودکار و بی‌بکاپ روی پروداکشن نزن. تغییر اسکیما باید با نسخهٔ قبلی کد سازگار باشد (اول ستون تازهٔ اختیاری، بعد کد تازه، بعد حذف ستون قدیمی در استقرار بعدی)؛ وگرنه rollback کد روی اسکیمای تازه می‌شکند.
4. بالا آوردن و چک `ready` و سناریوهای Bruno — فقط `live` کافی نیست.

**Rollback:** اگر نسخهٔ تازه خراب بود و داده سالم است، فقط ایمیج را برگردان:

```bash
SAFIR_TAG=phase21 docker compose up -d safir-api
```

volumeها دست نمی‌خورند و داده می‌ماند. اگر migration اسکیما را ناسازگار عوض کرده باشد، برگشت کد کافی نیست و باید از بکاپ قدم ۱ برگردی — دقیقاً برای همین بکاپ قبل از migration است، نه بعدش. دستور `docker compose down -v` در پروداکشن ممنوع است؛ volume داده را هم پاک می‌کند.

## مرگ حافظه (OOM) و ری‌استارت

سقف حافظهٔ کانتینر برنامه در Compose تنظیم شده (`SAFIR_MEM_LIMIT`، پیش‌فرض 512m). اگر برنامه نشت حافظه داشته باشد، کرنل فقط همان کانتینر را می‌کشد و `restart: unless-stopped` آن را برمی‌گرداند. نشانهٔ تشخیص: `docker inspect safir-api` مقدار `OOMKilled: true` و exit code 137، و افت ناگهانی `uptimeSeconds` در `/health/live`. ری‌استارت خودکار درمان نیست؛ روند `heapUsedMB` در `/metrics` را ببین و علت نشت را پیدا کن، بعد سقف را تنظیم کن.
