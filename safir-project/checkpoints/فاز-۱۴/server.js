// server.js — چک‌پوینت پایان فاز ۱۴ پروژهٔ سفیر (تلفنچی رستوران)
// فقط همان چیزی که فاز ۱۴ یاد می‌دهد: Fastify، روت، پارامتر، بدنهٔ JSON،
// اعتبارسنجی ساده و دادهٔ ساختگی در حافظه. بدون دیتابیس، احراز هویت و LLM؛
// آن‌ها مال فازهای بعدند. داده با ری‌استارت سرور به حالت اول برمی‌گردد.

const fastify = require('fastify')({
  logger: true, // تمام درخواست‌های رسیده را در ترمینال چاپ می‌کند
});

// دیتابیس ساختگی در سطح ماژول است، نه داخل هندلرها؛
// تا همهٔ روت‌ها یک نسخهٔ مشترک را ببینند و تغییرها (لغو، ویرایش) بمانند.
const fakeDatabase = {
  '101': { item: 'هدفون گیمینگ', status: 'تحویل پست داده شد', city: 'تهران' },
  '102': { item: 'کتاب طراحی سیستم', status: 'در حال بسته‌بندی در انبار', city: 'اصفهان' },
  '103': { item: 'ماگ سفالی برنامه‌نویسی', status: 'تحویل داده شده به خریدار', city: 'شیراز' },
};

const defaultAnswers = [
  'پیام شما به واحد پشتیبانی ارجاع شد.',
  'سفیر در حال بررسی درخواست شما در پایگاه انبار است.',
  'از شکیبایی شما سپاسگزاریم، نتیجه به زودی ارسال می‌شود.',
];

// پاسخ خطای یکدست برای همهٔ روت‌ها
function fail(reply, status, error) {
  reply.status(status);
  return { success: false, error };
}

// رشتهٔ غیرخالی است؟ (نوع را قبل از trim چک می‌کنیم تا ورودی عددی ۵۰۰ نسازد)
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// ۱. تست سلامت: آیا سرور بیدار است؟
fastify.get('/health', async () => {
  return {
    status: 'healthy',
    service: 'Safir Core Assistant',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  };
});

// ۲. دریافت پیام چت (تمرین سوم: پاسخ متنوع تصادفی)
fastify.post('/api/chat', async (request, reply) => {
  const body = request.body || {};

  if (!isNonEmptyString(body.message)) {
    return fail(reply, 400, 'متن پیام نمی‌تواند خالی باشد!');
  }

  const userMessage = body.message.trim();
  const userName = isNonEmptyString(body.name) ? body.name.trim() : 'کاربر گرامی';
  const tip = defaultAnswers[Math.floor(Math.random() * defaultAnswers.length)];

  return {
    success: true,
    reply:
      `درود ${userName}! پیام شما («${userMessage}») در سامانه سفیر دریافت شد. ` +
      `هم‌اکنون در حال بررسی درخواستت هستم. ${tip}`,
    receivedAt: new Date().toISOString(),
  };
});

// ۳. لیست همهٔ سفارش‌ها (تمرین دوم)
fastify.get('/api/orders', async () => {
  return {
    success: true,
    total: Object.keys(fakeDatabase).length,
    orders: fakeDatabase,
  };
});

// ۴. استعلام یک سفارش با شماره (پارامتر آدرس همیشه رشته است)
fastify.get('/api/orders/:id', async (request, reply) => {
  const orderId = request.params.id;
  const foundOrder = fakeDatabase[orderId];

  if (!foundOrder) {
    return fail(reply, 404, `سفارشی با شناسه ${orderId} پیدا نشد!`);
  }

  return { success: true, orderId, details: foundOrder };
});

// ۵. ثبت سفارش تازه؛ شمارهٔ تکراری تعارض است (409)
fastify.post('/api/orders', async (request, reply) => {
  const body = request.body || {};
  const orderNumber =
    typeof body.orderNumber === 'number' || isNonEmptyString(body.orderNumber)
      ? String(body.orderNumber).trim()
      : '';

  if (!orderNumber || !isNonEmptyString(body.itemTitle) || !isNonEmptyString(body.city)) {
    return fail(reply, 400, 'شماره سفارش، نام کالا و شهر مقصد الزامی هستند.');
  }
  if (fakeDatabase[orderNumber]) {
    return fail(reply, 409, `سفارشی با شناسه ${orderNumber} از قبل ثبت شده است!`);
  }

  fakeDatabase[orderNumber] = {
    item: body.itemTitle.trim(),
    status: 'ثبت اولیه',
    city: body.city.trim(),
  };

  reply.status(201);
  return { success: true, orderId: orderNumber, details: fakeDatabase[orderNumber] };
});

// ۶. ویرایش جزئی سفارش؛ فقط فیلدهای فرستاده‌شده عوض می‌شوند
fastify.patch('/api/orders/:id', async (request, reply) => {
  const orderId = request.params.id;
  const foundOrder = fakeDatabase[orderId];
  if (!foundOrder) {
    return fail(reply, 404, `سفارشی با شناسه ${orderId} پیدا نشد!`);
  }

  const body = request.body || {};
  const editable = ['item', 'status', 'city'];
  const changes = editable.filter((field) => isNonEmptyString(body[field]));
  if (changes.length === 0) {
    return fail(reply, 400, 'دست‌کم یکی از فیلدهای item یا status یا city را با مقدار غیرخالی بفرست.');
  }

  for (const field of changes) {
    foundOrder[field] = body[field].trim();
  }

  return { success: true, orderId, details: foundOrder };
});

// ۷. لغو سفارش (تمرین اول)
fastify.post('/api/orders/:id/cancel', async (request, reply) => {
  const orderId = request.params.id;
  const foundOrder = fakeDatabase[orderId];
  if (!foundOrder) {
    return fail(reply, 404, `سفارشی با شناسه ${orderId} پیدا نشد!`);
  }

  const body = request.body || {};
  if (!isNonEmptyString(body.reason)) {
    return fail(reply, 400, 'دلیل لغو (reason) نمی‌تواند خالی باشد!');
  }
  if (foundOrder.status === 'لغو شده') {
    return fail(reply, 409, `سفارش ${orderId} قبلاً لغو شده است.`);
  }

  foundOrder.status = 'لغو شده';
  return {
    success: true,
    message: `سفارش ${orderId} به دلیل «${body.reason.trim()}» لغو گردید.`,
  };
});

// روشن‌کردن سرور روی پورت ۳۰۰۰ (قابل تغییر با متغیر محیطی PORT)
const startServer = async () => {
  try {
    const port = Number(process.env.PORT) || 3000;
    const address = await fastify.listen({ port, host: '0.0.0.0' });
    console.log(`\n🚀 سرور سفیر با موفقیت روی آدرس ${address} به پرواز درآمد!\n`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

startServer();
