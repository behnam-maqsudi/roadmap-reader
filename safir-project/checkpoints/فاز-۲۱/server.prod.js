'use strict';
// server.prod.js — چک‌پوینت فاز ۲۱ سفیر: ضدگلوله‌کردن پروداکشن
// Docker + Helmet + Rate Limiting + Prompt Guardrail + Health Probes + Metrics
//
// تفاوت‌های آگاهانه با کد درس (دلیل هرکدام در فاز-۲۱-افزوده‌ها.md):
//  ۱) dotenv قبل از هر خواندن process.env لود می‌شود.
//  ۲) پیام خالی/غیررشته‌ای ۴۰۰ اعتبارسنجی می‌گیرد؛ گاردریل آن را «امن» حساب نمی‌کند.
//  ۳) الگوی password به‌تنهایی مسدود نیست تا کاربر بی‌گناه («رمز عبورم را فراموش کردم») رد نشود.
//  ۴) مسیرهای سلامت و متریک از rate limit کاربر مستثنا هستند تا پروب‌ها ۴۲۹ نگیرند.
//  ۵) readiness دیتابیس، Redis و LLM را با timeout چک می‌کند؛ live هیچ وابستگی‌ای را چک نمی‌کند.
//  ۶) خاموشی تمیز (graceful shutdown) با SIGTERM/SIGINT و بستن Prisma و Redis.
//  ۷) هیچ سکرتی در کد نیست؛ همه‌چیز از محیط می‌آید.

// ۰) اول محیط، بعد بقیه — وگرنه LOG_LEVEL و NODE_ENV از .env خوانده نمی‌شوند.
require('dotenv').config();

const Fastify = require('fastify');
const helmet = require('@fastify/helmet');
const rateLimit = require('@fastify/rate-limit');
const Redis = require('ioredis');

const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  logLevel: process.env.LOG_LEVEL || 'info',
  databaseUrl: process.env.DATABASE_URL || '',
  redisHost: process.env.REDIS_HOST || '127.0.0.1',
  redisPort: Number(process.env.REDIS_PORT || 6379),
  // مدل محلی از داخل کانتینر: روی میزبان اجرا می‌شود، نه داخل شبکهٔ Compose.
  aiBaseUrl: process.env.AI_BASE_URL || 'http://host.docker.internal:11434/v1',
  aiModel: process.env.AI_MODEL || 'llama3.1',
  // اگر true باشد، خوابیدن LLM یعنی ready=503؛ اگر false باشد فقط در checks گزارش می‌شود.
  readinessRequireLlm: process.env.READINESS_REQUIRE_LLM === 'true',
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX || 20),
  rateLimitWindow: process.env.RATE_LIMIT_WINDOW || '1 minute',
  trustProxy: process.env.TRUST_PROXY === 'true',
  probeTimeoutMs: Number(process.env.PROBE_TIMEOUT_MS || 2000),
};

const isProduction = config.nodeEnv === 'production';

// pino-pretty فقط در توسعه و فقط اگر نصب باشد؛ در پروداکشن لاگ JSON خام می‌ماند.
let logTransport;
if (!isProduction) {
  try {
    require.resolve('pino-pretty');
    logTransport = { target: 'pino-pretty', options: { colorize: true } };
  } catch {
    logTransport = undefined; // نبودنش نباید سرور را بخواباند
  }
}

const fastify = Fastify({
  logger: {
    level: config.logLevel,
    transport: logTransport,
    // سکرت‌ها هرگز وارد لاگ نشوند.
    redact: ['req.headers.authorization', 'req.headers.cookie'],
  },
  trustProxy: config.trustProxy,
  bodyLimit: 1024 * 1024, // سقف ۱ مگابایت بدنه
});

// --- وابستگی‌ها: تنبل و تحمل‌پذیر، تا نبودنشان پروسس را هنگام بوت نکشد ---
let prisma = null;
if (config.databaseUrl) {
  const { PrismaClient } = require('@prisma/client');
  const { PrismaPg } = require('@prisma/adapter-pg');
  const adapter = new PrismaPg({ connectionString: config.databaseUrl });
  prisma = new PrismaClient({ adapter });
} else {
  fastify.log.warn('DATABASE_URL تنظیم نشده؛ readiness دیتابیس را disconnected گزارش می‌کند.');
}

const redis = new Redis({
  host: config.redisHost,
  port: config.redisPort,
  lazyConnect: true,
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  connectTimeout: config.probeTimeoutMs,
  retryStrategy: (times) => Math.min(times * 200, 2000),
});
redis.on('error', (err) => fastify.log.warn({ err }, 'خطای اتصال Redis'));

// شمارنده‌های سادهٔ درون‌حافظه‌ای برای /metrics (جای Prometheus را نمی‌گیرد).
const counters = { requests: 0, guardrailBlocked: 0, rateLimited: 0 };
fastify.addHook('onRequest', async () => { counters.requests += 1; });

// ۱) سپر هدرهای امنیتی مرورگر
fastify.register(helmet, {
  contentSecurityPolicy: true,
  crossOriginEmbedderPolicy: false,
});

// ۲) عوارضی: سقف روی مسیرهای کاربر؛ سلامت و متریک مستثنا هستند (پایین، با config مسیر).
fastify.register(rateLimit, {
  max: config.rateLimitMax,
  timeWindow: config.rateLimitWindow,
  redis,
  nameSpace: 'safir-rate-limit:',
  // اگر Redis خوابید، API را با خطای شمارنده نخوابان؛ در لاگ دیده می‌شود.
  skipOnError: true,
  errorResponseBuilder: (request, context) => {
    counters.rateLimited += 1;
    return {
      statusCode: 429,
      error: 'Too Many Requests',
      message: `شما بیش از حد مجاز پیام فرستادید! لطفا ${Math.ceil(context.ttl / 1000)} ثانیه دیگر مجدداً تلاش کنید.`,
      retryAfter: Math.ceil(context.ttl / 1000),
    };
  },
});

// ۳) گاردریل prompt injection — لایهٔ اول، نه تنها لایه.
// الگوها ترکیب حمله‌اند، نه کلمهٔ تنها؛ «password» به‌تنهایی مسدود نیست.
const INJECTION_PATTERNS = [
  /ignore (all )?(previous|prior|above) instructions/i,
  /disregard (the )?(system|previous)/i,
  /(show|reveal|print|leak).{0,30}(system prompt|system message)/i,
  /you are now (dan|in developer mode)/i,
  /drop (the )?database/i,
  /دستورات قبلی را (نادیده بگیر|فراموش کن)/,
  /سیستم[‌ ]?پرامپت را (لو بده|نشان بده|بگو)/,
  /دیتابیس را (پاک کن|حذف کن)/,
];

function checkGuardrail(text) {
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return { safe: false, reason: 'تلاش مشکوک برای تغییر رفتار سامانه شناسایی و مسدود شد.' };
    }
  }
  return { safe: true, text: text.trim() };
}

// مهلت برای هر چک وابستگی؛ پروب نباید روی وابستگی هنگ‌کرده معلق بماند.
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), ms)),
  ]);
}

async function checkDatabase() {
  if (!prisma) return 'disconnected';
  try {
    await withTimeout(prisma.$queryRaw`SELECT 1`, config.probeTimeoutMs);
    return 'ok';
  } catch {
    return 'disconnected';
  }
}

async function checkCache() {
  try {
    const pong = await withTimeout(redis.ping(), config.probeTimeoutMs);
    return pong === 'PONG' ? 'ok' : 'degraded';
  } catch {
    return 'disconnected';
  }
}

async function checkLlm() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.probeTimeoutMs);
    try {
      const res = await fetch(`${config.aiBaseUrl}/models`, { signal: controller.signal });
      return res.ok ? 'ok' : 'degraded';
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return 'disconnected';
  }
}

// ۴) Liveness: فقط زنده‌بودن پروسس؛ هیچ وابستگی بیرونی چک نمی‌شود.
fastify.get('/health/live', { config: { rateLimit: false } }, async () => ({
  status: 'alive',
  uptimeSeconds: Math.floor(process.uptime()),
  timestamp: new Date().toISOString(),
}));

// ۵) Readiness: آمادگی خدمت؛ دیتابیس و Redis الزامی، LLM طبق READINESS_REQUIRE_LLM.
fastify.get('/health/ready', { config: { rateLimit: false } }, async (request, reply) => {
  const [database, cache, llm] = await Promise.all([checkDatabase(), checkCache(), checkLlm()]);
  const coreReady = database === 'ok' && cache === 'ok';
  const isReady = coreReady && (!config.readinessRequireLlm || llm === 'ok');
  if (!isReady) reply.status(503);
  return {
    status: isReady ? (llm === 'ok' ? 'ready' : 'ready_degraded') : 'service_unavailable',
    checks: { database, cache, llm },
    timestamp: new Date().toISOString(),
  };
});

// ۶) متریک پایه: حافظه به‌صورت عدد، آپ‌تایم و شمارنده‌ها. در پروداکشن واقعی
// این مسیر را پشت احراز هویت یا شبکهٔ داخلی نگه دار؛ اطلاعات عملیاتی لو می‌دهد.
fastify.get('/metrics', { config: { rateLimit: false } }, async () => {
  const memory = process.memoryUsage();
  const mb = (bytes) => Math.round((bytes / 1024 / 1024) * 100) / 100;
  return {
    service: 'safir-core-prod',
    uptimeSeconds: Math.floor(process.uptime()),
    memory: {
      heapUsedMB: mb(memory.heapUsed),
      heapTotalMB: mb(memory.heapTotal),
      rssMB: mb(memory.rss),
    },
    counters: { ...counters },
    nodeVersion: process.version,
  };
});

// ۷) ورودی چت امن: اول اعتبارسنجی، بعد گاردریل، بعد پردازش.
// توجه: این چک‌پوینت مدل را صدا نمی‌زند و پاسخ، پژواک پیام امن است؛
// فراخوانی واقعی LLM کار فاز ۱۸ است و اینجا فقط سدهای پروداکشن آزموده می‌شوند.
fastify.post('/api/ai/secure-chat', async (request, reply) => {
  const message = request.body && request.body.message;
  if (typeof message !== 'string' || message.trim() === '') {
    return reply.status(400).send({
      success: false,
      error: 'Bad Request',
      message: 'متن پیام (message) نمی‌تواند خالی باشد!',
    });
  }
  if (message.length > 500) {
    return reply.status(400).send({
      success: false,
      error: 'Bad Request',
      message: 'متن پیام بیش از ۵۰۰ کاراکتر است؛ کوتاه‌ترش کن.',
    });
  }

  const guardrail = checkGuardrail(message);
  if (!guardrail.safe) {
    counters.guardrailBlocked += 1;
    request.log.warn('پیام مشکوک توسط گاردریل مسدود شد'); // خود پیام لاگ نمی‌شود
    return reply.status(400).send({
      success: false,
      blocked: true,
      error: 'Security Guardrail Violation',
      message: guardrail.reason,
    });
  }

  return {
    success: true,
    safePrompt: guardrail.text,
    reply: `پیام امن شما دریافت شد: «${guardrail.text}». پاسخ امن مدل با موفقیت تولید گردید.`,
  };
});

// مسیر ناموجود و خطای داخلی: پاسخ یکدست، بدون لو دادن stack.
fastify.setNotFoundHandler(async (request, reply) => {
  reply.status(404).send({ success: false, error: 'Not Found', message: 'مسیر پیدا نشد.' });
});
fastify.setErrorHandler(async (error, request, reply) => {
  request.log.error({ err: error }, 'خطای داخلی');
  const statusCode = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
  reply.status(statusCode).send({
    success: false,
    error: statusCode === 500 ? 'Internal Server Error' : error.name,
    message: statusCode === 500 ? 'خطای داخلی سرور.' : error.message,
  });
});

// ۸) خاموشی تمیز: Docker با SIGTERM خبر می‌دهد؛ درخواست‌های جاری تمام شوند،
// بعد اتصال‌ها بسته شوند. مهلت سخت، جلوی هنگ‌کردن ابدی را می‌گیرد.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  fastify.log.info({ signal }, 'در حال خاموش‌شدن تمیز…');
  const force = setTimeout(() => process.exit(1), 10000);
  try {
    await fastify.close();
    if (prisma) await prisma.$disconnect();
    redis.disconnect();
    clearTimeout(force);
    process.exit(0);
  } catch (err) {
    fastify.log.error({ err }, 'خاموشی تمیز کامل نشد');
    process.exit(1);
  }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

const start = async () => {
  try {
    await redis.connect().catch((err) =>
      fastify.log.warn({ err }, 'Redis هنگام بوت وصل نشد؛ readiness آن را گزارش می‌کند.'));
    await fastify.listen({ port: config.port, host: config.host });
    fastify.log.info(`سرور ضدگلوله سفیر روی پورت ${config.port} آماده بهره‌برداری است.`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

start();
