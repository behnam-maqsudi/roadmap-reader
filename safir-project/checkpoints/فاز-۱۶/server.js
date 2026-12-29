// server.js — چک‌پوینت پایان فاز ۱۶ (احراز هویت JWT و مجوزدهی)
// مفاهیم فاز ۱۴ تا ۱۶؛ بدون کش، صف و LLM.
// تفاوت امنیتی با متن درس: نقش ADMIN از ثبت‌نام عمومی داده نمی‌شود؛
// مدیر فقط با prisma/seed.js ساخته می‌شود، وگرنه هرکسی ادمین می‌شود.
require('dotenv').config();
const fastify = require('fastify')({ logger: true });
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const bcrypt = require('bcryptjs');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL تنظیم نشده است؛ از روی .env.example فایل .env بساز.');
  process.exit(1);
}
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('JWT_SECRET باید دست‌کم ۳۲ کاراکتر باشد؛ مقدار پیش‌فرض امن نیست.');
  process.exit(1);
}
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});
const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';

fastify.register(require('@fastify/jwt'), { secret: process.env.JWT_SECRET });

fastify.decorate('authenticate', async function (request, reply) {
  try {
    await request.jwtVerify();
  } catch (err) {
    reply.status(401);
    return reply.send({ success: false, error: 'برای دسترسی به این بخش باید ابتدا لاگین کنی!' });
  }
});
fastify.decorate('requireAdmin', async function (request, reply) {
  if (!request.user || request.user.role !== 'ADMIN') {
    reply.status(403);
    return reply.send({ success: false, error: 'فقط مدیران سیستم (ADMIN) اجازه انجام این عملیات را دارند!' });
  }
});

fastify.get('/health', async (request, reply) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: 'healthy', database: 'connected (PostgreSQL)', uptime: process.uptime(), timestamp: new Date().toISOString() };
  } catch (err) {
    fastify.log.error(err);
    reply.status(503);
    return { status: 'unhealthy', database: 'disconnected' };
  }
});

// ثبت‌نام: همیشه CUSTOMER. فیلد role در بدنه عمداً نادیده گرفته می‌شود.
fastify.post('/api/auth/register', async (request, reply) => {
  const body = request.body || {};
  if (!isNonEmptyString(body.phone) || !isNonEmptyString(body.password) || body.password.length < 6) {
    reply.status(400);
    return { success: false, error: 'شماره تماس و رمز عبور (دست‌کم ۶ کاراکتر) الزامی است.' };
  }
  if (body.name !== undefined && !isNonEmptyString(body.name)) {
    reply.status(400);
    return { success: false, error: 'نام باید متن باشد.' };
  }
  try {
    const hashedPassword = await bcrypt.hash(body.password, 10);
    const customer = await prisma.customer.create({
      data: {
        name: body.name ? body.name.trim() : 'کاربر جدید',
        phone: body.phone.trim(),
        password: hashedPassword,
        role: 'CUSTOMER',
      },
    });
    reply.status(201);
    return {
      success: true,
      message: 'ثبت‌نام با موفقیت انجام شد.',
      user: { id: customer.id, name: customer.name, phone: customer.phone, role: customer.role },
    };
  } catch (err) {
    if (err.code === 'P2002') {
      reply.status(409);
      return { success: false, error: 'این شماره تماس قبلاً در سامانه ثبت شده است!' };
    }
    fastify.log.error(err);
    reply.status(500);
    return { success: false, error: 'خطای سرور در ثبت‌نام' };
  }
});

// ورود: پیام خطا برای «کاربر نیست» و «رمز غلط است» یکی است تا شماره‌ها لو نروند.
fastify.post('/api/auth/login', async (request, reply) => {
  const body = request.body || {};
  if (!isNonEmptyString(body.phone) || !isNonEmptyString(body.password)) {
    reply.status(400);
    return { success: false, error: 'شماره تماس و رمز عبور را وارد کنید.' };
  }
  const user = await prisma.customer.findUnique({ where: { phone: body.phone.trim() } });
  const isValid = user && user.password
    ? await bcrypt.compare(body.password, user.password)
    : false;
  if (!isValid) {
    reply.status(401);
    return { success: false, error: 'شماره تماس یا رمز عبور اشتباه است!' };
  }
  const token = fastify.jwt.sign(
    { id: user.id, phone: user.phone, name: user.name, role: user.role },
    { expiresIn: '1h' },
  );
  return {
    success: true,
    token,
    user: { id: user.id, name: user.name, phone: user.phone, role: user.role },
  };
});

fastify.get('/api/auth/me', { preHandler: [fastify.authenticate] }, async (request) => {
  return { success: true, authenticatedUser: request.user };
});

// چت فقط برای لاگین‌شده‌ها؛ هویت از توکن می‌آید، نه از بدنه درخواست.
fastify.post('/api/chat', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const body = request.body || {};
  if (!isNonEmptyString(body.message)) {
    reply.status(400);
    return { success: false, error: 'متن پیام نمی‌تواند خالی باشد!' };
  }
  const currentUser = request.user;
  try {
    const savedMsg = await prisma.chatMessage.create({
      data: { sender: 'کاربر', content: body.message.trim(), customerId: currentUser.id },
    });
    const botReply = `درود ${currentUser.name}! هویت شما با مچ‌بند JWT تأیید شد. پیامت در دیتابیس ثبت گردید.`;
    await prisma.chatMessage.create({
      data: { sender: 'سفیر (سیستم)', content: botReply, customerId: currentUser.id },
    });
    return { success: true, reply: botReply, messageId: savedMsg.id };
  } catch (err) {
    fastify.log.error(err);
    reply.status(500);
    return { success: false, error: 'خطا در ذخیره‌سازی داده در پایگاه داده' };
  }
});

// ثبت سفارش برای خود کاربر لاگین‌شده (تمرین IDOR از همین‌جا شروع می‌شود)
fastify.post('/api/orders', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const body = request.body || {};
  const orderNumber = body.orderNumber === undefined ? '' : String(body.orderNumber);
  if (!isNonEmptyString(orderNumber) || !isNonEmptyString(body.itemTitle)) {
    reply.status(400);
    return { success: false, error: 'شماره سفارش و نام کالا الزامی هستند.' };
  }
  try {
    const newOrder = await prisma.order.create({
      data: {
        orderNumber: orderNumber.trim(),
        itemTitle: body.itemTitle.trim(),
        city: isNonEmptyString(body.city) ? body.city.trim() : 'نامشخص',
        customerId: request.user.id,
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

// مشاهده سفارش: مشتری فقط سفارش خودش؛ سفارش دیگری مثل «وجود ندارد» دیده می‌شود (404)
// تا حتی وجود سفارش دیگران هم لو نرود. مدیر همه را می‌بیند.
fastify.get('/api/orders/:orderNumber', { preHandler: [fastify.authenticate] }, async (request, reply) => {
  const { orderNumber } = request.params;
  const order = await prisma.order.findUnique({
    where: { orderNumber: String(orderNumber) },
    include: { customer: { select: { name: true, phone: true } } },
  });
  const isOwner = order && order.customerId === request.user.id;
  if (!order || (!isOwner && request.user.role !== 'ADMIN')) {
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
});

// تغییر وضعیت فقط مدیر؛ نبود سفارش 404 است، بقیه خطاها 500 (همه را 404 نکن).
fastify.patch(
  '/api/orders/:orderNumber/status',
  { preHandler: [fastify.authenticate, fastify.requireAdmin] },
  async (request, reply) => {
    const { orderNumber } = request.params;
    const body = request.body || {};
    if (!isNonEmptyString(body.status)) {
      reply.status(400);
      return { success: false, error: 'وضعیت جدید سفارش را مشخص کنید.' };
    }
    try {
      const updatedOrder = await prisma.order.update({
        where: { orderNumber: String(orderNumber) },
        data: { status: body.status.trim() },
      });
      return {
        success: true,
        message: `وضعیت سفارش ${orderNumber} توسط مدیر به «${updatedOrder.status}» تغییر یافت.`,
        order: updatedOrder,
      };
    } catch (err) {
      if (err.code === 'P2025') {
        reply.status(404);
        return { success: false, error: `سفارشی با شماره ${orderNumber} پیدا نشد!` };
      }
      fastify.log.error(err);
      reply.status(500);
      return { success: false, error: 'خطای سیستمی در تغییر وضعیت سفارش' };
    }
  },
);

const start = async () => {
  try {
    const address = await fastify.listen({ port: Number(process.env.PORT) || 3000, host: '0.0.0.0' });
    console.log(`\n🛡️ سرور سفیر (چک‌پوینت فاز ۱۶) روی ${address} آغاز به کار کرد!\n`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};
start();
