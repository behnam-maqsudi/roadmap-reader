# Dockerfile چندمرحله‌ای سفیر — ایمیج نهایی کمینه، غیر-root، بی‌سکرت
# آفلاین: ایمیج پایه node:20-alpine باید از قبل روی ماشین باشد (docker pull / docker load).

# مرحله ۱: نصب وابستگی‌ها و ساخت کلاینت Prisma
FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma/
# npm ci دقیقاً همان نسخه‌های lockfile را می‌نشاند؛ بدون lockfile اصلاً build نکن.
RUN npm ci
RUN npx prisma generate
# devDependencyها (prisma CLI، pino-pretty) به ایمیج نهایی نمی‌روند.
RUN npm prune --omit=dev

# مرحله ۲: ایمیج نهایی پروداکشن
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

# فقط خروجی لازم، با مالکیت کاربر غیر-root؛ COPY . . ممنوع است
# (node_modules میزبان و .env را وارد ایمیج می‌کند).
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node --from=builder /app/node_modules ./node_modules
COPY --chown=node:node --from=builder /app/prisma ./prisma
COPY --chown=node:node server.prod.js ./

USER node
EXPOSE 3000

# سلامت خود کانتینر؛ wget در alpine هست و به curl نیاز نیست.
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/health/live || exit 1

# نام فایل همان server.prod.js است، نه server.js درس‌های قبل.
CMD ["node", "server.prod.js"]
