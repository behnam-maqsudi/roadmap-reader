// server.js — چک‌پوینت پایان فاز ۱۵ (بایگانی ماندگار با PostgreSQL و Prisma)
// فقط مفاهیم فاز ۱۴ و ۱۵: بدون احراز هویت، کش، صف و LLM.
require('dotenv').config();
const fastify = require('fastify')({ logger: true });
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL تنظیم نشده است؛ از روی .env.example فایل .env بساز.');
  process.exit(1);
}
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

// ۱. سلامت سرور و اتصال دیتابیس
fastify.get('/health', async (request, reply) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return {
      status: 'healthy',
      database: 'connected (PostgreSQL)',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    fastify.log.error(err);
    reply.status(503);
    return { status: 'unhealthy', database: 'disconnected' };
  }
});

// ۲. چت: مشتری را پیدا/بساز (upsert) و هر دو پیام را ماندگار ذخیره کن
fastify.post('/api/chat', async (request, reply) => {
  const body = request.body || {};
  if (!isNonEmptyString(body.message)) {
    reply.status(400);
    return { success: false, error: 'متن پیام نمی‌تواند خالی باشد!' };
  }
  if (body.name !== undefined && !isNonEmptyString(body.name)) {
    reply.status(400);
    return { success: false, error: 'نام باید متن باشد.' };
  }
  if (body.phone !== undefined && !isNonEmptyString(body.phone)) {
    reply.status(400);
    return { success: false, error: 'شماره تماس باید متن باشد.' };
  }
  const userMessage = body.message.trim();
  const userName = body.name ? body.name.trim() : 'کاربر ناشناس';
  const userPhone = body.phone ? body.phone.trim() : '09000000000';
  try {
    const customer = await prisma.customer.upsert({
      where: { phone: userPhone },
      update: { name: userName },
      create: { name: userName, phone: userPhone },
    });
    const savedUserMsg = await prisma.chatMessage.create({
      data: { sender: 'کاربر', content: userMessage, customerId: customer.id },
    });
    const botReply = `درود ${customer.name}! پیام شما («${userMessage}») در سامانه ثبت شد و در پایگاه داده ذخیره گردید.`;
    const savedBotMsg = await prisma.chatMessage.create({
      data: { sender: 'سفیر (سیستم)', content: botReply, customerId: customer.id },
    });
    return {
      success: true,
      customerId: customer.id,
      userMessageId: savedUserMsg.id,
      reply: botReply,
      createdAt: savedBotMsg.createdAt,
    };
  } catch (err) {
    fastify.log.error(err);
    reply.status(500);
    return { success: false, error: 'خطا در ذخیره‌سازی داده در پایگاه داده' };
  }
});

// ۳. استعلام سفارش با شماره پیگیری (رابطه با مشتری هم خوانده می‌شود)
fastify.get('/api/orders/:orderNumber', async (request, reply) => {
  const { orderNumber } = request.params;
  try {
    const order = await prisma.order.findUnique({
      where: { orderNumber: String(orderNumber) },
      include: { customer: { select: { name: true, phone: true } } },
    });
    if (!order) {
      reply.status(404);
      return { success: false, error: `سفارشی با شماره پیگیری ${orderNumber} در دیتابیس یافت نشد!` };
    }
    return {
      success: true,
      order: {
        number: order.orderNumber,
        item: order.itemTitle,
        status: order.status,
        city: order.city,
        customerName: order.customer.name,
        customerPhone: order.customer.phone,
        updatedAt: order.updatedAt,
      },
    };
  } catch (err) {
    fastify.log.error(err);
    reply.status(500);
    return { success: false, error: 'خطا در واکشی اطلاعات سفارش' };
  }
});

// ۴. ثبت سفارش تازه؛ شماره تکراری یعنی تعارض با قید یکتایی (409)
fastify.post('/api/orders', async (request, reply) => {
  const body = request.body || {};
  const { itemTitle, city, customerPhone, customerName } = body;
  const orderNumber = body.orderNumber === undefined ? '' : String(body.orderNumber);
  if (!isNonEmptyString(orderNumber) || !isNonEmptyString(itemTitle) || !isNonEmptyString(customerPhone)) {
    reply.status(400);
    return { success: false, error: 'شماره سفارش، نام کالا و تلفن مشتری الزامی هستند.' };
  }
  if (city !== undefined && !isNonEmptyString(city)) {
    reply.status(400);
    return { success: false, error: 'شهر باید متن باشد.' };
  }
  try {
    const customer = await prisma.customer.upsert({
      where: { phone: customerPhone.trim() },
      update: {},
      create: { name: isNonEmptyString(customerName) ? customerName.trim() : 'مشتری جدید', phone: customerPhone.trim() },
    });
    const newOrder = await prisma.order.create({
      data: {
        orderNumber: orderNumber.trim(),
        itemTitle: itemTitle.trim(),
        city: city ? city.trim() : 'نامشخص',
        customerId: customer.id,
      },
    });
    reply.status(201);
    return { success: true, message: 'سفارش با موفقیت در دیتابیس پایدار ذخیره شد.', order: newOrder };
  } catch (err) {
    if (err.code === 'P2002') {
      reply.status(409);
      return { success: false, error: 'این شماره سفارش قبلاً در دیتابیس ثبت شده است!' };
    }
    fastify.log.error(err);
    reply.status(500);
    return { success: false, error: 'خطای سیستمی در ثبت سفارش' };
  }
});

// ۵. تمرین اول درس: به‌روزرسانی وضعیت/شهر سفارش
fastify.patch('/api/orders/:orderNumber', async (request, reply) => {
  const { orderNumber } = request.params;
  const body = request.body || {};
  const data = {};
  if (body.status !== undefined) {
    if (!isNonEmptyString(body.status)) {
      reply.status(400);
      return { success: false, error: 'وضعیت باید متن غیرخالی باشد.' };
    }
    data.status = body.status.trim();
  }
  if (body.city !== undefined) {
    if (!isNonEmptyString(body.city)) {
      reply.status(400);
      return { success: false, error: 'شهر باید متن غیرخالی باشد.' };
    }
    data.city = body.city.trim();
  }
  if (Object.keys(data).length === 0) {
    reply.status(400);
    return { success: false, error: 'دست‌کم یکی از status یا city را بفرست.' };
  }
  try {
    const updated = await prisma.order.update({
      where: { orderNumber: String(orderNumber) },
      data,
    });
    return { success: true, order: updated };
  } catch (err) {
    if (err.code === 'P2025') {
      reply.status(404);
      return { success: false, error: `سفارشی با شماره ${orderNumber} پیدا نشد!` };
    }
    fastify.log.error(err);
    reply.status(500);
    return { success: false, error: 'خطا در به‌روزرسانی سفارش' };
  }
});

// ۶. تمرین دوم درس: تاریخچه چت یک شماره تماس، به ترتیب زمان
fastify.get('/api/customers/:phone/chats', async (request, reply) => {
  const { phone } = request.params;
  try {
    const customer = await prisma.customer.findUnique({ where: { phone } });
    if (!customer) {
      reply.status(404);
      return { success: false, error: 'مشتری با این شماره تماس پیدا نشد!' };
    }
    const chats = await prisma.chatMessage.findMany({
      where: { customerId: customer.id },
      orderBy: { createdAt: 'asc' },
      select: { id: true, sender: true, content: true, createdAt: true },
    });
    return { success: true, phone, count: chats.length, chats };
  } catch (err) {
    fastify.log.error(err);
    reply.status(500);
    return { success: false, error: 'خطا در واکشی تاریخچه چت' };
  }
});

const start = async () => {
  try {
    const address = await fastify.listen({ port: Number(process.env.PORT) || 3000, host: '0.0.0.0' });
    console.log(`\n🚀 سرور سفیر (چک‌پوینت فاز ۱۵) روی ${address} بیدار شد!\n`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};
start();
