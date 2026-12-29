// server.js — چک‌پوینت پایان فاز ۲۰ پروژهٔ سفیر (گام هفتم: ایجنت دست‌به‌آچار)
// حلقهٔ ایجنت (ReAct) با Function Calling روی یک endpoint سازگار با OpenAI
// (Ollama محلی) + دو ابزار getOrderDetails و updateOrderCity.
//
// تفاوت آگاهانه با کد درس، برای تمرین آفلاین و قطعی:
//   - دادهٔ سفارش‌ها در حافظه است (stub)، نه Prisma/PostgreSQL و Redis؛
//     منطق ابزارها همان است و در README گفته شده چطور به نسخهٔ درس وصل شود.
//   - حالت AGENT_MODE=mock یک «مدل شبیه‌سازی‌شدهٔ» قطعی دارد که دقیقاً مثل
//     مدل واقعی tool_calls تولید می‌کند؛ بدون Ollama و بدون دانلود مدل هم
//     می‌شود کل حلقه را تمرین و تست کرد.
// گاردهایی که درس به‌عنوان تمرین خواسته بود، اینجا پیاده شده‌اند:
//   سقف گام (maxSteps)، تشخیص صدا زدن تکراری یک ابزار با آرگومان یکسان،
//   اعتبارسنجی آرگومان ابزار با Zod، و جلوگیری از شمارهٔ سفارشِ ساختهٔ مدل
//   (شماره‌ای که کاربر در پیامش نگفته اجرا نمی‌شود).
// هشدار: این چک‌پوینت احراز هویت ندارد؛ هرکس به پورت برسد می‌تواند شهر هر
// سفارشی را عوض کند. در پروژهٔ واقعی، ابزارها باید پشت احراز هویت فاز ۱۶ و
// چک مالکیت سفارش باشند. روی شبکهٔ عمومی اجراش نکن.

const fastify = require('fastify')({ logger: true });
const { z } = require('zod');

// ---------- تنظیمات از محیط ----------
const AGENT_MODE = process.env.AGENT_MODE === 'live' ? 'live' : 'mock';
const AI_MODEL = process.env.AI_MODEL_NAME || 'qwen2.5:0.5b';
const AI_BASE_URL = process.env.AI_BASE_URL || 'http://localhost:11434/v1';
// برای Ollama مقدار کلید مهم نیست، ولی SDK خالی بودنش را قبول نمی‌کند.
// این یک placeholder است، نه راز واقعی؛ کلید واقعی را هرگز در کد ننویس.
const AI_API_KEY = process.env.AI_API_KEY || 'ollama';
const MAX_STEPS = Math.min(
  10,
  Math.max(1, Number(process.env.AGENT_MAX_STEPS) || 5)
);

// کلاینت OpenAI فقط در حالت live ساخته می‌شود تا حالت mock هیچ وابستگی
// شبکه‌ای نداشته باشد. baseURL به Ollama محلی اشاره می‌کند.
let openai = null;
if (AGENT_MODE === 'live') {
  const { OpenAI } = require('openai');
  openai = new OpenAI({
    baseURL: AI_BASE_URL,
    apiKey: AI_API_KEY,
    timeout: 60000,
    maxRetries: 0, // تلاش مجدد خودکار، حلقهٔ ایجنت را غیرقابل‌پیش‌بینی می‌کند
  });
}

// ---------- دادهٔ ساختگی (جای Prisma در این چک‌پوینت) ----------
// سفارش ۲۰۰۱ همان مثال درس است. با ری‌استارت سرور، شهرش به مشهد برمی‌گردد.
const orders = {
  '2001': {
    orderNumber: '2001',
    itemTitle: 'کیت رباتیک هوشمند سفیر',
    status: 'ثبت اولیه',
    city: 'مشهد',
    customerName: 'مشتری نمونه',
  },
  '2002': {
    orderNumber: '2002',
    itemTitle: 'هدفون گیمینگ',
    status: 'تحویل داده شده',
    city: 'تهران',
    customerName: 'مشتری نمونه',
  },
  '2003': {
    orderNumber: '2003',
    itemTitle: 'کتاب طراحی سیستم',
    status: 'در حال ارسال',
    city: 'اصفهان',
    customerName: 'مشتری نمونه',
  },
};

// ارقام فارسی/عربی را به لاتین برگردان: «۲۰۰۱» و «2001» یکی شوند.
function normalizeDigits(text) {
  return String(text)
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

// ---------- کاتالوگ ابزارها (همان تعریف درس) ----------
const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'getOrderDetails',
      description:
        'استعلام جزئیات، وضعیت فعلی و شهر مقصد یک سفارش با شماره پیگیری',
      parameters: {
        type: 'object',
        properties: {
          orderNumber: {
            type: 'string',
            description: 'شماره پیگیری سفارش مانند 2001',
          },
        },
        required: ['orderNumber'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'updateOrderCity',
      description:
        'تغییر شهر مقصد و آدرس تحویل سفارش در صورتی که سفارش هنوز تحویل نشده باشد',
      parameters: {
        type: 'object',
        properties: {
          orderNumber: { type: 'string', description: 'شماره پیگیری سفارش' },
          newCity: {
            type: 'string',
            description: 'نام شهر جدید مقصد مانند شیراز یا اصفهان',
          },
        },
        required: ['orderNumber', 'newCity'],
      },
    },
  },
];

// ---------- اعتبارسنجی آرگومان ابزار با Zod ----------
// مدل یک تولیدکنندهٔ متن است، نه منبع قابل‌اعتماد داده: آرگومانش می‌تواند
// عدد، خالی یا از جنس اشتباه باشد. هیچ آرگومانی بدون عبور از این اسکیما
// به هندلر نمی‌رسد.
const orderNumberSchema = z
  .union([z.string(), z.number()])
  .transform((value) => normalizeDigits(value).trim())
  .pipe(z.string().regex(/^\d{3,10}$/, 'شماره سفارش باید ۳ تا ۱۰ رقم باشد'));

const toolArgSchemas = {
  getOrderDetails: z.object({ orderNumber: orderNumberSchema }),
  updateOrderCity: z.object({
    orderNumber: orderNumberSchema,
    newCity: z
      .string()
      .refine((value) => value.trim().length >= 2 && value.trim().length <= 50, {
        message: 'نام شهر جدید باید رشته‌ای ۲ تا ۵۰ نویسه‌ای باشد',
      }),
  }),
};

// ---------- هندلرهای واقعی ابزار (روی دادهٔ حافظه‌ای) ----------
const toolHandlers = {
  async getOrderDetails({ orderNumber }) {
    const order = orders[orderNumber];
    if (!order) {
      return {
        found: false,
        orderNumber,
        error: `سفارشی با شماره ${orderNumber} در سیستم ثبت نشده است.`,
      };
    }
    return {
      found: true,
      orderNumber: order.orderNumber,
      item: order.itemTitle,
      status: order.status,
      city: order.city,
      customerName: order.customerName,
    };
  },

  async updateOrderCity({ orderNumber, newCity }) {
    const order = orders[orderNumber];
    if (!order) {
      return {
        success: false,
        orderNumber,
        error: `سفارش ${orderNumber} پیدا نشد.`,
      };
    }
    if (order.status.includes('تحویل داده شده') || order.status === 'لغو شده') {
      return {
        success: false,
        orderNumber,
        error: 'این سفارش تحویل شده یا لغو شده و امکان تغییر مقصد وجود ندارد.',
      };
    }
    const previousCity = order.city;
    order.city = newCity.trim();
    // در نسخهٔ درس اینجا شهر در PostgreSQL عوض و کش Redis باطل می‌شود:
    //   await prisma.order.update({ where: { orderNumber }, data: { city } });
    //   await redis.del(`order:${orderNumber}`);
    return {
      success: true,
      orderNumber,
      previousCity,
      message: `شهر مقصد سفارش با موفقیت به ${order.city} تغییر یافت.`,
      updatedOrder: { orderNumber: order.orderNumber, city: order.city },
    };
  },
};

// ---------- مدل شبیه‌سازی‌شده (حالت mock) ----------
// خروجی‌اش دقیقاً شکل پاسخ OpenAI است: یا متن نهایی، یا tool_calls.
// با چند عبارت ماشه‌ای می‌شود خرابی‌های مدل واقعی را قطعی بازتولید کرد:
//   «لوپ»          -> همان ابزار را با همان آرگومان تکرار می‌کند
//   «آرگومان خراب» -> اول newCity عددی می‌فرستد، بعد از دیدن خطا اصلاح می‌کند
//   پرسش بدون شمارهٔ سفارش -> شماره‌ای از خودش می‌سازد (توهم) تا گارد سرور بگیردش
const KNOWN_CITIES = [
  'شیراز', 'اصفهان', 'تهران', 'مشهد', 'تبریز',
  'کرج', 'قم', 'اهواز', 'رشت', 'یزد', 'کرمان',
];

function mockToolCall(name, args, messages) {
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: `call_mock_${messages.length}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
      },
    ],
  };
}

function mockText(content) {
  return { choices: [{ message: { role: 'assistant', content } }] };
}

function mockCompletion(messages, { toolChoice }) {
  // شبیه‌سازی مدلی که اصلاً tool calling بلد نیست (MOCK_TOOL_SUPPORT=off)
  if (toolChoice !== 'none' && process.env.MOCK_TOOL_SUPPORT === 'off') {
    const err = new Error('this model does not support tools');
    err.status = 400;
    throw err;
  }

  const userText = [...messages].reverse().find((m) => m.role === 'user').content;
  const toolResults = messages
    .filter((m) => m.role === 'tool')
    .map((m) => {
      try {
        return JSON.parse(m.content);
      } catch {
        return {};
      }
    });
  const lastResult = toolResults[toolResults.length - 1];

  const normalized = normalizeDigits(userText);
  const orderMatch = normalized.match(/\d{3,10}/);
  const orderNumber = orderMatch ? orderMatch[0] : null;
  const newCity = KNOWN_CITIES.find((city) => userText.includes(city)) || null;
  const wantsUpdate = /(تغییر|عوض|بکن|بفرست)/.test(userText) && newCity;
  const wantsStatus = /(وضعیت|کجاست|کجای|چی شد|سفارش)/.test(userText);

  // گام پایانی اجباری بعد از تشخیص لوپ: مدل دیگر ابزار نمی‌خواهد.
  if (toolChoice === 'none') {
    if (lastResult && lastResult.code === 'REPEATED_TOOL_CALL') {
      return mockText(
        'متوجه شدم دارم یک ابزار را با همان ورودی تکرار می‌کنم، پس حلقه را متوقف کردم. ' +
          'آخرین نتیجهٔ ابزار در actionsTaken هست؛ اگر چیز دیگری می‌خواهی دقیق‌تر بگو.'
      );
    }
    if (!wantsStatus && !wantsUpdate) {
      return mockText('سلام! من سفیر هستم. چطور می‌توانم کمکت کنم؟');
    }
    return mockText(
      'در این حالت به ابزارها دسترسی ندارم، پس نمی‌توانم وضعیت سفارش را از سیستم بخوانم یا تغییری بدهم. ' +
        'مدلی با پشتیبانی از tool calling لازم است، یا حالت mock را بدون MOCK_TOOL_SUPPORT=off اجرا کن.'
    );
  }

  if (userText.includes('لوپ')) {
    return mockToolCall(
      'getOrderDetails',
      { orderNumber: orderNumber || '2001' },
      messages
    );
  }

  if (toolResults.length === 0) {
    if (wantsUpdate && orderNumber) {
      if (userText.includes('آرگومان خراب')) {
        // مدل واقعی گاهی نوع اشتباه می‌فرستد؛ Zod باید جلویش را بگیرد.
        return mockToolCall(
          'updateOrderCity',
          { orderNumber, newCity: 123 },
          messages
        );
      }
      return mockToolCall('updateOrderCity', { orderNumber, newCity }, messages);
    }
    if (wantsStatus && orderNumber) {
      return mockToolCall('getOrderDetails', { orderNumber }, messages);
    }
    if (wantsStatus && !orderNumber) {
      // توهم مدل: کاربر شماره نگفته، ولی مدل 2001 را از خودش ساخته است.
      return mockToolCall('getOrderDetails', { orderNumber: '2001' }, messages);
    }
    return mockText(
      'سلام! من سفیر هستم. شمارهٔ سفارشت را بگو تا وضعیتش را چک کنم، ' +
        'یا بگو شهر مقصدش به کجا تغییر کند.'
    );
  }

  // نتیجهٔ ابزار برگشته؛ بر اساس آن یا اصلاح کن یا پاسخ نهایی بده.
  if (lastResult.code === 'INVALID_TOOL_ARGS' && wantsUpdate && orderNumber) {
    return mockToolCall('updateOrderCity', { orderNumber, newCity }, messages);
  }
  if (lastResult.code === 'ORDER_NUMBER_NOT_IN_MESSAGE') {
    return mockText(
      'شمارهٔ سفارشت را در پیامت نگفتی و من نباید شماره‌ای از خودم بسازم. ' +
        'شمارهٔ پیگیری را بفرست تا همان را چک کنم.'
    );
  }
  if (lastResult.found) {
    return mockText(
      `سفارش ${lastResult.orderNumber} (${lastResult.item}) در وضعیت «${lastResult.status}» ` +
        `است و مقصدش ${lastResult.city} است.`
    );
  }
  if (lastResult.success) {
    return mockText(lastResult.message);
  }
  return mockText(
    lastResult.error || 'انجام نشد؛ نتیجهٔ ابزار در actionsTaken آمده است.'
  );
}

// ---------- صدا زدن مدل (mock یا live، با یک شکل پاسخ) ----------
async function callModel(messages, { toolChoice, includeTools = true }) {
  if (AGENT_MODE === 'mock') {
    return mockCompletion(messages, { toolChoice });
  }
  const request = {
    model: AI_MODEL,
    messages,
    temperature: 0.1,
  };
  if (includeTools) {
    request.tools = AGENT_TOOLS;
    request.tool_choice = toolChoice; // 'auto' یا 'none' برای گام پایانی اجباری
  }
  return openai.chat.completions.create(request);
}

function isToolUnsupportedError(err) {
  const text = `${err && err.message ? err.message : ''}`.toLowerCase();
  return (
    (err && err.status === 400 && text.includes('tool')) ||
    text.includes('does not support tools') ||
    text.includes('tool calling is not supported')
  );
}

// امضای یک صدا زدن ابزار برای تشخیص تکرار: نام + آرگومان مرتب‌شده.
function toolCallSignature(name, args) {
  const sorted = {};
  for (const key of Object.keys(args || {}).sort()) {
    const value = args[key];
    // «۲۰۰۱» و "2001" و 2001 یک صدا زدن‌اند، نه سه صدا زدن متفاوت.
    sorted[key] =
      typeof value === 'string' || typeof value === 'number'
        ? normalizeDigits(value).trim()
        : value;
  }
  return `${name}:${JSON.stringify(sorted)}`;
}

// اجرای یک tool_call با همهٔ گاردها. خروجی همیشه یک آبجکت نتیجه است که
// به مدل برگردانده می‌شود؛ خطای ابزار نباید کل درخواست را ۵۰۰ کند، چون
// مدل باید فرصت داشته باشد خطا را ببیند و اصلاح یا توضیح دهد.
async function executeToolCall(toolCall, userText) {
  const functionName = toolCall.function && toolCall.function.name;
  let rawArgs;
  try {
    rawArgs = JSON.parse(toolCall.function.arguments || '{}');
  } catch {
    return {
      tool: functionName || 'unknown',
      input: toolCall.function ? toolCall.function.arguments : null,
      output: {
        success: false,
        code: 'INVALID_TOOL_ARGS',
        error: 'آرگومان ابزار JSON معتبر نبود و اجرا نشد.',
      },
    };
  }

  const schema = toolArgSchemas[functionName];
  if (!schema) {
    return {
      tool: functionName || 'unknown',
      input: rawArgs,
      output: {
        success: false,
        code: 'UNKNOWN_TOOL',
        error: `ابزار ناشناخته: ${functionName}`,
      },
    };
  }

  const parsed = schema.safeParse(rawArgs);
  if (!parsed.success) {
    return {
      tool: functionName,
      input: rawArgs,
      output: {
        success: false,
        code: 'INVALID_TOOL_ARGS',
        error: 'آرگومان ابزار معتبر نبود و اجرا نشد؛ اصلاحش کن و دوباره بفرست.',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    };
  }
  const args = parsed.data;
  if (typeof args.newCity === 'string') {
    args.newCity = args.newCity.trim();
  }

  // گارد ضدتوهم: شمارهٔ سفارش باید در پیام خود کاربر آمده باشد.
  // محدودیت آگاهانه: در گفتگوی چندمرحله‌ای که شماره در پیام قبلی آمده،
  // این گارد باید تاریخچه را هم ببیند؛ این endpoint تک‌پیامی است.
  const mentionedNumbers = normalizeDigits(userText).match(/\d{3,10}/g) || [];
  if (!mentionedNumbers.includes(args.orderNumber)) {
    return {
      tool: functionName,
      input: args,
      output: {
        success: false,
        code: 'ORDER_NUMBER_NOT_IN_MESSAGE',
        error:
          'این شمارهٔ سفارش در پیام کاربر نبود و اجرا نشد؛ شماره را از خود کاربر بپرس.',
      },
    };
  }
  // شهر جدید هم باید از دهان کاربر آمده باشد، نه ساختهٔ مدل.
  if (functionName === 'updateOrderCity' && !userText.includes(args.newCity)) {
    return {
      tool: functionName,
      input: args,
      output: {
        success: false,
        code: 'CITY_NOT_IN_MESSAGE',
        error: 'این شهر در پیام کاربر نبود و اجرا نشد؛ شهر مقصد را از کاربر بپرس.',
      },
    };
  }

  const output = await toolHandlers[functionName](args);
  return { tool: functionName, input: args, output };
}

// ---------- روت‌ها ----------
fastify.get('/health', async () => ({
  status: 'healthy',
  service: 'Safir Autonomous Agent Engine',
  activeTools: AGENT_TOOLS.map((tool) => tool.function.name),
  aiModel: AGENT_MODE === 'mock' ? 'mock (simulated)' : AI_MODEL,
  mode: AGENT_MODE,
  maxSteps: MAX_STEPS,
  timestamp: new Date().toISOString(),
}));

// فهرست ابزارها برای تست و دیدن قرارداد، بدون صدا زدن مدل.
fastify.get('/api/ai/tools', async () => ({
  success: true,
  tools: AGENT_TOOLS.map((tool) => tool.function),
}));

fastify.post('/api/ai/agent-chat', async (request, reply) => {
  const body = request.body || {};
  // نوع را قبل از trim چک کن تا پیام عددی ۵۰۰ نسازد (دام فاز ۱۴).
  if (typeof body.message !== 'string' || body.message.trim() === '') {
    reply.status(400);
    return { success: false, error: 'متن پیام الزامی است.' };
  }
  if (body.message.length > 2000) {
    reply.status(400);
    return { success: false, error: 'متن پیام بیش از حد طولانی است.' };
  }
  const userText = body.message.trim();
  const startTime = Date.now();

  const messages = [
    {
      role: 'system',
      content:
        'تو ایجنت خودمختار سامانهٔ تدارکات سفیر هستی و به ابزار استعلام سفارش و ' +
        'تغییر شهر مقصد دسترسی داری. اگر پاسخ به دادهٔ سفارش نیاز دارد یا کاربر ' +
        'تغییری می‌خواهد، ابزار صدا بزن. هرگز شمارهٔ سفارش یا شهری از خودت نساز؛ ' +
        'اگر در پیام کاربر نیست، از او بپرس. نتیجهٔ ابزار را همان‌طور که هست گزارش کن، ' +
        'حتی اگر خطا بود. پاسخ نهایی فارسی، صمیمی و کوتاه باشد.',
    },
    { role: 'user', content: userText },
  ];

  const actionsTaken = [];
  const seenSignatures = new Set();
  let steps = 0;
  let stoppedReason = null;
  let toolsUnavailable = false;
  let finalReply = null;
  let forceFinal = false;

  try {
    while (steps < MAX_STEPS) {
      steps += 1;
      let response;
      try {
        response = await callModel(messages, {
          toolChoice: forceFinal ? 'none' : 'auto',
        });
      } catch (err) {
        if (!forceFinal && isToolUnsupportedError(err)) {
          // مدل ابزار بلد نیست: یک بار بدون ابزار تلاش کن و صادقانه بگو
          // که به دادهٔ سفارش دسترسی نداری؛ وانمود نکن انجام شده است.
          toolsUnavailable = true;
          steps += 1;
          // ابزارها را اصلاً نفرست؛ مدلی که tool بلد نیست با دیدن فیلد
          // tools هم ممکن است خطا بدهد، حتی با tool_choice: 'none'.
          response = await callModel(messages, {
            toolChoice: 'none',
            includeTools: false,
          });
        } else {
          throw err;
        }
      }

      const responseMessage = response.choices[0].message;
      const toolCalls = responseMessage.tool_calls || [];

      if (toolCalls.length === 0) {
        finalReply =
          responseMessage.content ||
          'پاسخی از مدل نیامد؛ دوباره تلاش کن.';
        break;
      }

      // قصد مدل وارد تاریخچه می‌شود تا نتیجهٔ ابزار به آن وصل شود.
      messages.push(responseMessage);

      for (const toolCall of toolCalls) {
        const functionName =
          (toolCall.function && toolCall.function.name) || 'unknown';
        let parsedArgs = {};
        try {
          parsedArgs = JSON.parse(
            (toolCall.function && toolCall.function.arguments) || '{}'
          );
        } catch {
          parsedArgs = {};
        }
        const signature = toolCallSignature(functionName, parsedArgs);

        let action;
        if (seenSignatures.has(signature)) {
          // همان ابزار، همان آرگومان، بدون اطلاعات تازه: اجرای دوباره
          // چیزی را عوض نمی‌کند و نشانهٔ لوپ است. اجرا نکن، به مدل بگو،
          // و گام بعد را به پاسخ نهایی مجبور کن.
          stoppedReason = 'repeated_tool_call';
          forceFinal = true;
          action = {
            tool: functionName,
            input: parsedArgs,
            output: {
              success: false,
              code: 'REPEATED_TOOL_CALL',
              error:
                'این ابزار با همین آرگومان قبلاً در همین درخواست اجرا شده و دوباره اجرا نشد.',
            },
          };
        } else {
          seenSignatures.add(signature);
          action = await executeToolCall(toolCall, userText);
        }

        actionsTaken.push(action);
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: JSON.stringify(action.output),
        });
      }
    }

    if (finalReply === null) {
      // سقف گام تمام شد و مدل هنوز پاسخ نهایی نداده است.
      stoppedReason = stoppedReason || 'max_steps';
      finalReply =
        'به سقف گام‌های مجاز این درخواست رسیدم و حلقه را متوقف کردم تا منابع ' +
        'بی‌نهایت مصرف نشود. اقدام‌های انجام‌شده در actionsTaken آمده‌اند.';
    }

    return {
      success: true,
      mode: AGENT_MODE,
      executionTimeMs: Date.now() - startTime,
      steps,
      stoppedReason,
      toolsUnavailable,
      reply: finalReply,
      actionsTaken,
    };
  } catch (err) {
    request.log.error(err);
    reply.status(502);
    const hint =
      AGENT_MODE === 'live'
        ? 'به مدل محلی نرسیدم؛ Ollama روشن است؟ مدل با ollama pull گرفته شده؟ ' +
          'برای تمرین بدون مدل، AGENT_MODE=mock را امتحان کن.'
        : 'خطا در چرخهٔ تصمیم‌گیری ایجنت.';
    return { success: false, error: hint, details: err.message };
  }
});

const startServer = async () => {
  try {
    const port = Number(process.env.PORT) || 3000;
    const address = await fastify.listen({ port, host: '0.0.0.0' });
    console.log(
      `\n🤖 ایجنت سفیر (${AGENT_MODE}) با ابزارهای getOrderDetails و updateOrderCity روی ${address} آماده است!\n`
    );
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

startServer();
