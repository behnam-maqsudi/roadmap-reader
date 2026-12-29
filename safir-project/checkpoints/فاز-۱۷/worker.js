// worker.js — کارگر صف سفیر (چک‌پوینت فاز ۱۷)
// در ترمینال جدا اجرا می‌شود: npm run worker
require('dotenv').config();
const { Worker } = require('bullmq');
const Redis = require('ioredis');

const connection = new Redis({
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
});
connection.on('error', (err) => console.error('خطای اتصال Redis:', err.message));

console.log('👷 کارگر پردازش سفیر بیدار شد و به صف safirNotifications گوش می‌دهد...');

const worker = new Worker(
  'safirNotifications',
  async (job) => {
    console.log(`\n📥 [شروع پردازش جاب #${job.id}] عنوان: ${job.name}`);
    console.log('📦 داده‌های جاب:', job.data);

    if (job.name !== 'order-status-changed') {
      // جاب ناشناخته را موفق جا نزن؛ خطا یعنی BullMQ طبق attempts دوباره تلاش می‌کند
      // و در نهایت جاب failed می‌شود و قابل رهگیری می‌ماند.
      throw new Error(`جاب ناشناخته: ${job.name}`);
    }
    // تمرین چریکی دوم درس: برای دیدن retry این خط را موقت فعال کن:
    // throw new Error('پنل پیامک قطع است!');

    console.log('⏳ در حال تولید فاکتور دیجیتال و اتصال به وب‌سرویس پیامک...');
    await new Promise((resolve) => setTimeout(resolve, 2000));
    console.log(`✅ پیامک تغییر وضعیت به خریدار سفارش ${job.data.orderNumber} ارسال گردید!`);
    return {
      sentSms: true,
      deliveredAt: new Date().toISOString(),
      details: `پیامک به شماره ثبت‌شده برای سفارش ${job.data.orderNumber} مخابره شد.`,
    };
  },
  { connection },
);

worker.on('completed', (job, returnvalue) => {
  console.log(`🎉 جاب #${job.id} با موفقیت به پایان رسید. خروجی:`, returnvalue);
});
worker.on('failed', (job, err) => {
  console.error(`❌ خطا در اجرای جاب #${job ? job.id : '?'}:`, err.message);
});

// خاموشی تمیز: جاب در حال اجرا تمام شود، بعد اتصال‌ها بسته شوند.
const shutdown = async (signal) => {
  console.log(`\n${signal} رسید؛ کارگر بعد از تمام‌شدن جاب فعلی خاموش می‌شود...`);
  await worker.close();
  await connection.quit();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
