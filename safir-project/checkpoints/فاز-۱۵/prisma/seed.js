// prisma/seed.js — داده آغازین فاز ۱۵ (قابل تکرار: upsert)
require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
async function main() {
  const customer = await prisma.customer.upsert({
    where: { phone: '09121112233' },
    update: { name: 'بهنام' },
    create: { name: 'بهنام', phone: '09121112233' },
  });
  await prisma.order.upsert({
    where: { orderNumber: '2001' },
    update: {},
    create: { orderNumber: '2001', itemTitle: 'کیت رباتیک هوشمند سفیر', city: 'مشهد', customerId: customer.id },
  });
  console.log('seed فاز ۱۵ انجام شد: مشتری 09121112233 و سفارش 2001');
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
