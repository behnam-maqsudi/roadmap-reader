// seed.js — چک‌پوینت فاز ۱۹ سفیر
// آماده‌سازی دانشنامه در سه قدم: فعال‌کردن pgvector، ساختن جدول (اگر نیست)،
// و ایندکس‌کردن قوانین نمونهٔ لجستیکی سفیر با امبدینگ مدل محلی.
//
// اجرا:  node --env-file=.env seed.js
// اجرای دوباره امن است: سندی که عنوانش از قبل هست، دوباره ثبت نمی‌شود.
// اگر متن قانونی عوض شد، رکورد قدیمی را حذف کن و دوباره seed بزن؛
// وگرنه بردار قدیمی می‌ماند و جستجو قانون کهنه را پیدا می‌کند.

const { Pool } = require('pg');
const { EMBED_DIM, getEmbedding } = require('./embeddings');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL تنظیم نشده است. فایل .env.example را به .env کپی و پر کن.');
  process.exit(1);
}

if (EMBED_DIM !== 384) {
  console.error(
    `EMBED_DIM برابر ${EMBED_DIM} است، ولی جدول این چک‌پوینت vector(384) دارد. ` +
      'یا EMBED_DIM را ۳۸۴ کن، یا بُعد ستون در prisma/schema.prisma و این فایل را با مدل تازه یکی کن.'
  );
  process.exit(1);
}

const DOCUMENTS = [
  {
    title: 'قانون تعویض و مرجوعی کالا',
    category: 'RULES',
    content:
      'مشتریان گرامی می‌توانند تا ۷ روز پس از دریافت بسته، در صورتی که پلمب بسته باز نشده باشد، درخواست عودت وجه یا تعویض ثبت نمایند. هزینه پیک بازگشت بر عهده شرکت سفیر است.',
  },
  {
    title: 'هزینه ارسال و ارسال رایگان',
    category: 'RULES',
    content:
      'هزینه ارسال برای سفارش‌های زیر ۵۰۰ هزار تومان، ۴۹ هزار تومان است. ارسال سفارش‌های ۵۰۰ هزار تومان و بیشتر در سراسر کشور رایگان انجام می‌شود.',
  },
  {
    title: 'زمان تحویل سفارش',
    category: 'RULES',
    content:
      'سفارش‌های تهران بین ۱ تا ۲ روز کاری و سفارش‌های شهرستان بین ۳ تا ۵ روز کاری تحویل داده می‌شوند. روزهای جمعه و تعطیلات رسمی جزو روزهای کاری حساب نمی‌شوند.',
  },
  {
    title: 'پیگیری وضعیت سفارش',
    category: 'RULES',
    content:
      'پس از ثبت سفارش، کد پیگیری با پیامک برای مشتری ارسال می‌شود. مشتری می‌تواند با همان کد، وضعیت بسته را در صفحه پیگیری سفارش سایت سفیر مشاهده کند.',
  },
  {
    title: 'بسته آسیب‌دیده و خسارت',
    category: 'RULES',
    content:
      'اگر بسته هنگام تحویل آسیب دیده بود، مشتری باید حداکثر تا ۴۸ ساعت پس از تحویل، عکس بسته و کالا را برای پشتیبانی ارسال کند. نتیجه بررسی خسارت حداکثر تا ۳ روز کاری اعلام می‌شود.',
  },
  {
    title: 'تغییر آدرس تحویل',
    category: 'RULES',
    content:
      'تغییر آدرس تحویل فقط تا قبل از تحویل بسته به پیک امکان‌پذیر است و یک بار به‌صورت رایگان انجام می‌شود. پس از حرکت پیک، تغییر آدرس ممکن نیست.',
  },
  {
    title: 'روش‌های پرداخت',
    category: 'RULES',
    content:
      'پرداخت سفارش به دو روش آنلاین و پرداخت در محل انجام می‌شود. پرداخت در محل فقط برای سفارش‌های شهر تهران فعال است.',
  },
  {
    title: 'ساعات کاری پشتیبانی',
    category: 'RULES',
    content:
      'پشتیبانی سفیر از شنبه تا چهارشنبه از ساعت ۸ تا ۲۰ و پنجشنبه‌ها از ساعت ۸ تا ۱۴ پاسخ‌گو است. جمعه‌ها پشتیبانی تعطیل است.',
  },
  {
    title: 'عدم تحویل و نگهداری بسته در انبار',
    category: 'RULES',
    content:
      'اگر مشتری هنگام مراجعه پیک در محل نباشد، پیک یک بار دیگر در روز کاری بعد مراجعه می‌کند. پس از دو تلاش ناموفق، بسته تا ۵ روز در انبار سفیر نگهداری و سپس به فرستنده بازگردانده می‌شود.',
  },
];

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    // قدم ۱: افزونهٔ برداری روی همان PostgreSQL موجود.
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');

    // قدم ۲: جدول اسناد؛ همان تعریف prisma/schema.prisma، برای اجرای مستقل چک‌پوینت.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS "KnowledgeDocument" (
        "id"        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        "title"     TEXT NOT NULL,
        "content"   TEXT NOT NULL,
        "category"  TEXT NOT NULL DEFAULT 'RULES',
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "embedding" vector(384)
      )
    `);

    // قدم ۳: ایندکس‌کردن اسناد؛ عنوان تکراری یعنی قبلاً seed شده و رد می‌شود.
    let inserted = 0;
    let skipped = 0;
    for (const doc of DOCUMENTS) {
      const existing = await pool.query(
        'SELECT "id" FROM "KnowledgeDocument" WHERE "title" = $1 LIMIT 1',
        [doc.title]
      );
      if (existing.rows.length > 0) {
        skipped += 1;
        console.log(`رد شد (از قبل هست): ${doc.title}`);
        continue;
      }
      const embedding = await getEmbedding(`${doc.title}\n${doc.content}`);
      await pool.query(
        `INSERT INTO "KnowledgeDocument" ("title", "content", "category", "embedding")
         VALUES ($1, $2, $3, $4::vector)`,
        [doc.title, doc.content, doc.category, `[${embedding.join(',')}]`]
      );
      inserted += 1;
      console.log(`ایندکس شد: ${doc.title}`);
    }

    console.log(`تمام شد: ${inserted} سند تازه ایندکس شد، ${skipped} سند از قبل موجود بود.`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('seed ناموفق بود:', err.message);
  process.exit(1);
});
