// prisma/seed.js — مدیر اولیه فاز ۱۷؛ ادمین از راه ثبت‌نام عمومی ساخته نمی‌شود.
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
async function main() {
  const phone = process.env.ADMIN_PHONE;
  const password = process.env.ADMIN_PASSWORD;
  if (!phone || !password || password.startsWith('CHANGE_ME')) {
    throw new Error('ADMIN_PHONE و ADMIN_PASSWORD واقعی را در .env تنظیم کن.');
  }
  const hashed = await bcrypt.hash(password, 10);
  await prisma.customer.upsert({
    where: { phone },
    update: { password: hashed, role: 'ADMIN' },
    create: { name: 'مدیر سیستم سفیر', phone, password: hashed, role: 'ADMIN' },
  });
  // سفارش نمونه برای تست‌های Bruno
  const customer = await prisma.customer.upsert({
    where: { phone: '09121112233' },
    update: {},
    create: { name: 'بهنام', phone: '09121112233' },
  });
  await prisma.order.upsert({
    where: { orderNumber: '2001' },
    update: {},
    create: { orderNumber: '2001', itemTitle: 'کیت رباتیک هوشمند سفیر', city: 'مشهد', customerId: customer.id },
  });
  console.log('seed فاز ۱۷ انجام شد: مدیر و سفارش 2001');
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
