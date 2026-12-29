// server.js — چک‌پوینت پایان فاز ۱۸ پروژهٔ سفیر (مغز متفکر: LLM با خروجی JSON معتبر)
// Fastify + کلاینت سازگار با OpenAI (پیش‌فرض: Ollama لوکال، کاملاً آفلاین) + Zod.
// تفاوت با کد خام درس: ورودی عددی ۴۰۰ می‌گیرد نه ۵۰۰؛ خروجی خراب مدل
// (JSON ناقص، فرم ناهم‌خوان، timeout، مدل خاموش/لودنشده) اول یک بار retry و
// بعد پاسخ امن پیش‌فرض با degraded:true می‌گیرد؛ جزئیات خطا فقط در لاگ است.
// خودکفا و بدون دیتابیس/احراز هویت/صف: سفارش‌ها در حافظه‌اند (stub فاز ۱۷)؛
// در پروژهٔ کامل، ذخیرهٔ پیام در Prisma و کش/صف فاز ۱۷ سر جایشان می‌مانند.

const fastify = require('fastify')({ logger: true });
const { OpenAI } = require('openai');
const { z } = require('zod');

const AI_BASE_URL = process.env.AI_BASE_URL || 'http://localhost:11434/v1';
const AI_MODEL = process.env.AI_MODEL_NAME || 'qwen2.5:0.5b';
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 15000;
const MAX_MESSAGE_LENGTH = 2000;

// کلید لوکال واقعی نیست؛ SDK بدون کلید شروع نمی‌شود. کلید ابری فقط از env می‌آید.
const openai = new OpenAI({
  baseURL: AI_BASE_URL,
  apiKey: process.env.AI_API_KEY || 'ollama-local-offline',
  timeout: AI_TIMEOUT_MS,
  maxRetries: 0, // retry را خودمان با سقف مشخص مدیریت می‌کنیم
});

// فرم رسمی خروجی مدل (عین اسکیمای درس)
const AiAnalysisSchema = z.object({
  intent: z.enum(['TRACK_ORDER', 'COMPLAINT', 'GENERAL_QUESTION', 'CANCEL_ORDER']),
  orderNumber: z.string().nullable(),
  sentiment: z.enum(['HAPPY', 'NEUTRAL', 'ANGRY']),
  urgency: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  suggestedReply: z.string().min(5),
});

// پاسخ امن وقتی مدل در دسترس نیست یا خروجی‌اش قابل اعتماد نیست.
// عمداً هیچ واقعیت شرکتی (ساعت کاری، وضعیت سفارش) در آن نیست تا توهم نسازد.
const FALLBACK_ANALYSIS = {
  intent: 'GENERAL_QUESTION',
  orderNumber: null,
  sentiment: 'NEUTRAL',
  urgency: 'MEDIUM',
  suggestedReply:
    'پیام شما دریافت شد و در حال بررسی است؛ همکاران پشتیبانی سفیر به‌زودی پاسخ می‌دهند.',
};

// stub حافظه‌ای سفارش‌ها (جای دیتابیس فاز ۱۵/۱۷ در این چک‌پوینت خودکفا)
const orders = {
  '2001': { item: 'هدفون گیمینگ', status: 'در حال ارسال', city: 'مشهد' },
  '2010': { item: 'کتاب طراحی سیستم', status: 'در صف ارسال', city: 'شیراز' },
};

function fail(reply, status, error) {
  reply.status(status);
  return { success: false, error };
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

const SYSTEM_PROMPT = `تو هوش مصنوعی تحلیل‌گر سامانه تدارکات و لجستیک «سفیر» هستی.
وظیفه تو این است که پیام خریدار را خوانده و دقیقاً یک آبجکت معتبر JSON با این فیلدها بسازی:
- "intent": یکی از مقادیر ["TRACK_ORDER", "COMPLAINT", "GENERAL_QUESTION", "CANCEL_ORDER"]
- "orderNumber": رشته شماره سفارش با ارقام انگلیسی اگر در پیام ذکر شده بود، در غیر این صورت مقدار null؛ شماره‌ای از خودت نساز
- "sentiment": یکی از مقادیر ["HAPPY", "NEUTRAL", "ANGRY"]
- "urgency": یکی از مقادیر ["LOW", "MEDIUM", "HIGH"]
- "suggestedReply": یک پاسخ کوتاه، بسیار محترمانه و صمیمی به زبان فارسی برای مشتری؛ واقعیت‌هایی مثل ساعت کاری یا وضعیت دقیق سفارش را از خودت نساز و اگر نمی‌دانی، بگو پشتیبانی بررسی می‌کند

مهم: هیچ متنی جز ساختار JSON خروجی نده!`;

// حصار ```json و متن دوروبر را برمی‌دارد؛ مدل‌های لوکال زیاد این کار را می‌کنند.
function extractJsonText(raw) {
  const text = String(raw || '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) return text.slice(start, end + 1);
  return text;
}

// نرمال‌سازی مهربان قبل از Zod: شمارهٔ عددی و کلید غایب، خرابی رایج مدل کوچک است؛
// ولی enum اشتباه همچنان رد می‌شود تا توهم نیت از بازرس رد نشود.
function normalizeAnalysis(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  const copy = { ...parsed };
  if (typeof copy.orderNumber === 'number') copy.orderNumber = String(copy.orderNumber);
  if (copy.orderNumber === undefined) copy.orderNumber = null;
  if (typeof copy.orderNumber === 'string') {
    // ارقام فارسی/عربی شماره را به انگلیسی برگردان تا با کلید سفارش جور شود
    copy.orderNumber = copy.orderNumber
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .trim();
    if (copy.orderNumber === '') copy.orderNumber = null;
  }
  return copy;
}

async function callModel(message, correction) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    // پیام مشتری دادهٔ نامطمئن است و جدا از دستور سیستم می‌ماند (ضد prompt injection)
    { role: 'user', content: `پیام مشتری: "${message}"` },
  ];
  if (correction) {
    messages.push({
      role: 'user',
      content:
        'خروجی قبلی‌ات JSON معتبرِ مطابق فرم نبود. این بار فقط و فقط همان آبجکت JSON با پنج فیلد intent و orderNumber و sentiment و urgency و suggestedReply را بده، بدون هیچ متن اضافه.',
    });
  }
  const response = await openai.chat.completions.create({
    model: AI_MODEL,
    response_format: { type: 'json_object' },
    messages,
    temperature: 0.1,
  });
  const rawContent =
    response.choices && response.choices[0] && response.choices[0].message
      ? response.choices[0].message.content
      : null;
  if (!isNonEmptyString(rawContent)) {
    throw new Error('مدل پاسخ خالی برگرداند');
  }
  const parsed = JSON.parse(extractJsonText(rawContent));
  const result = AiAnalysisSchema.safeParse(normalizeAnalysis(parsed));
  if (!result.success) {
    throw new Error(`خروجی مدل از اسکیمای Zod رد نشد: ${result.error.message}`);
  }
  return result.data;
}

// حداکثر دو تلاش: اولی عادی، دومی با پرامپت اصلاحی؛ بعد fallback امن.
async function analyzeWithFallback(message, log) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const ai = await callModel(message, attempt === 2);
      return { ai, degraded: false, attempts: attempt };
    } catch (err) {
      lastError = err;
      log.warn({ err, attempt }, 'تحلیل مدل ناموفق بود');
    }
  }
  log.error({ err: lastError }, 'مدل در دسترس نیست یا خروجی معتبر نداد؛ پاسخ امن برگردانده شد');
  return { ai: { ...FALLBACK_ANALYSIS }, degraded: true, attempts: 2 };
}

// ۱. نبض سلامت سرور و موتور AI؛ قطع‌بودن AI یعنی degraded، نه مرگ سرور
fastify.get('/health', async () => {
  let aiEngine = 'offline';
  try {
    await openai.models.list();
    aiEngine = `connected (مدل فعال: ${AI_MODEL})`;
  } catch (err) {
    aiEngine = `offline (${err.message})`;
  }
  return {
    status: 'healthy',
    service: 'Safir Core + AI Brain',
    aiEngine,
    aiModel: AI_MODEL,
    timestamp: new Date().toISOString(),
  };
});

// ۲. تحلیل هوشمند پیام مشتری با خروجی ساختاریافتهٔ تضمین‌شده
fastify.post('/api/ai/analyze-message', async (request, reply) => {
  const body = request.body || {};

  // اول نوع، بعد خالی‌بودن و طول؛ ورودی خراب هرگز به مدل نمی‌رسد
  if (!isNonEmptyString(body.message)) {
    return fail(reply, 400, 'متن پیام مشتری نمی‌تواند خالی باشد!');
  }
  if (body.message.length > MAX_MESSAGE_LENGTH) {
    return fail(reply, 400, `متن پیام بیش از حد طولانی است (حداکثر ${MAX_MESSAGE_LENGTH} حرف).`);
  }
  if (body.customerPhone !== undefined && !isNonEmptyString(body.customerPhone)) {
    return fail(reply, 400, 'customerPhone اگر فرستاده شود باید رشتهٔ غیرخالی باشد.');
  }

  const message = body.message.trim();
  const startTime = Date.now();
  const { ai, degraded, attempts } = await analyzeWithFallback(message, request.log);

  // گاردریل کسب‌وکار بعد از Zod: شماره باید واقعاً وجود داشته باشد؛
  // خروجی مدل به‌تنهایی هیچ کنشی (لغو و…) را اجرا نمی‌کند.
  const order =
    ai.orderNumber && orders[ai.orderNumber]
      ? { orderId: ai.orderNumber, details: orders[ai.orderNumber] }
      : null;

  return {
    success: true,
    analysisTimeMs: Date.now() - startTime,
    degraded,
    attempts,
    ai,
    order,
  };
});

// ۳. استعلام سفارش از حافظه (stub؛ در پروژهٔ کامل از دیتابیس فاز ۱۵ می‌آید)
fastify.get('/api/orders/:id', async (request, reply) => {
  const orderId = request.params.id;
  const found = orders[orderId];
  if (!found) {
    return fail(reply, 404, `سفارشی با شناسه ${orderId} پیدا نشد!`);
  }
  return { success: true, orderId, details: found };
});

const startServer = async () => {
  try {
    const port = Number(process.env.PORT) || 3000;
    const address = await fastify.listen({ port, host: '0.0.0.0' });
    console.log(`\n🧠 مغز متفکر سفیر با مدل ${AI_MODEL} روی ${address} آماده خدمت شد!\n`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

startServer();
