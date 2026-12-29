// server.js — چک‌پوینت پایان فاز ۱۹ پروژهٔ سفیر (کتابخانه و رفرنس: RAG با pgvector)
// همان سه روت درس، با سه اصلاح رفتاری نسبت به کد درس:
//   ۱. آستانهٔ شباهت: سند کم‌ربط وارد زمینهٔ مدل نمی‌شود؛ اگر هیچ سندی از آستانه
//      رد نشد، سرور خودش و بدون صدا زدن مدل زبانی «یافت نشد» برمی‌گرداند.
//      (در کد درس همیشه ۲ سند نزدیک، هرچقدر هم بی‌ربط، به مدل داده می‌شد و
//      جلوگیری از توهم فقط به پرامپت سپرده شده بود؛ مدل کوچک محلی به آن وفادار نیست.)
//   ۲. اعتبارسنجی نوع قبل از trim و چک بُعد بردار قبل از INSERT؛ ورودی خراب
//      کلاینت ۴۰۰ می‌گیرد و ناهم‌بُعدی مدل ۵۰۲ با پیام روشن، نه ۵۰۰ مبهم.
//   ۳. similarity عدد برمی‌گردد (نه رشته) و ثبت سند، id ساخته‌شده را برمی‌گرداند.
//
// دیتابیس با درایور pg و DATABASE_URL وصل می‌شود؛ Prisma در این چک‌پوینت فقط
// نقشهٔ جدول است (prisma/schema.prisma) چون ستون vector در Prisma از نوع
// Unsupported است و کوئری برداری در هر حال SQL خام می‌خواهد.

const fastify = require('fastify')({ logger: true });
const { Pool } = require('pg');
const {
  EMBED_MODEL,
  CHAT_MODEL,
  EMBED_DIM,
  ModelError,
  getEmbedding,
  chatCompletion,
} = require('./embeddings');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL تنظیم نشده است. فایل .env.example را به .env کپی و پر کن، بعد با node --env-file=.env server.js اجرا کن.');
  process.exit(1);
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const PORT = Number(process.env.PORT || 3000);

// آستانهٔ شباهت کسینوسی برای «مرتبط دانستن» سند. عدد جادوییِ همگانی وجود ندارد:
// به مدل امبدینگ و زبان متن‌ها بستگی دارد. با golden-questions.json کالیبره‌اش کن؛
// سؤال‌های مرتبط باید بالای آستانه و نامرتبط‌ها پایین آن بیفتند.
const SIMILARITY_THRESHOLD = Number(process.env.SIMILARITY_THRESHOLD || 0.35);
const TOP_K = Math.min(10, Math.max(1, Number(process.env.RAG_TOP_K || 2) || 2));

const REFUSAL_ANSWER = 'پاسخ این سوال در اسناد و قوانین رسمی سفیر یافت نشد.';

function fail(reply, status, error, code) {
  reply.status(status);
  return code ? { success: false, error, code } : { success: false, error };
}

// نوع را قبل از trim چک می‌کنیم تا ورودی عددی/آبجکتی ۵۰۰ نسازد (دام فاز ۱۴).
function isNonEmptyString(value, maxLength) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= maxLength;
}

// خطای مدل محلی (خاموش، مدل لودنشده، بُعد ناهم‌خوان) یعنی ۵۰۲؛
// خطای دیتابیس یعنی ۵۰۰ با پیام عمومی، بدون نشت جزئیات داخلی به کلاینت.
function handleError(request, reply, err) {
  if (err instanceof ModelError) {
    request.log.error(err);
    return fail(reply, 502, err.message, err.code);
  }
  request.log.error(err);
  if (err.code === '42P01') {
    return fail(reply, 500, 'جدول KnowledgeDocument وجود ندارد؛ اول seed.js یا مایگریشن را اجرا کن.', 'TABLE_MISSING');
  }
  if (err.code === '42704' || /type "vector" does not exist/.test(err.message || '')) {
    return fail(reply, 500, 'اکستنشن pgvector فعال نیست؛ دستور CREATE EXTENSION IF NOT EXISTS vector; را اجرا کن.', 'PGVECTOR_MISSING');
  }
  return fail(reply, 500, 'خطای داخلی سرور هنگام کار با پایگاه داده.', 'DATABASE_ERROR');
}

// نزدیک‌ترین اسناد به بردار سؤال، مرتب از شبیه‌ترین.
// عملگر <=> فاصلهٔ کسینوسی است: صفر یعنی عیناً هم‌جهت؛ شباهت = ۱ منهای فاصله.
async function searchDocuments(embedding, limit) {
  const vectorString = `[${embedding.join(',')}]`;
  const { rows } = await pool.query(
    `SELECT "id", "title", "content", "category",
            1 - ("embedding" <=> $1::vector) AS "similarity"
       FROM "KnowledgeDocument"
      WHERE "embedding" IS NOT NULL
      ORDER BY "embedding" <=> $1::vector ASC
      LIMIT $2`,
    [vectorString, limit]
  );
  return rows.map((row) => ({ ...row, similarity: Number(Number(row.similarity).toFixed(4)) }));
}

// ۱. نبض سلامت و بررسی اکستنشن pgvector.
// اگر اکستنشن نباشد، پاسخ ۵۰۳ است نه ۲۰۰؛ «healthy» دروغی، عیب‌یابی را گمراه می‌کند.
fastify.get('/health', async (request, reply) => {
  try {
    const { rows } = await pool.query(
      `SELECT extname FROM pg_extension WHERE extname = 'vector'`
    );
    const enabled = rows.length > 0;
    let documentCount = null;
    if (enabled) {
      const count = await pool.query(`SELECT COUNT(*)::int AS count FROM "KnowledgeDocument"`);
      documentCount = count.rows[0].count;
    }
    if (!enabled) {
      reply.status(503);
      return {
        status: 'unhealthy',
        service: 'Safir Knowledge Engine (RAG)',
        pgvector: 'not found',
        hint: 'CREATE EXTENSION IF NOT EXISTS vector;',
        timestamp: new Date().toISOString(),
      };
    }
    return {
      status: 'healthy',
      service: 'Safir Knowledge Engine (RAG)',
      pgvector: 'enabled',
      documentCount,
      embedModel: EMBED_MODEL,
      embedDim: EMBED_DIM,
      chatModel: CHAT_MODEL,
      similarityThreshold: SIMILARITY_THRESHOLD,
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    request.log.error(err);
    reply.status(503);
    return {
      status: 'unhealthy',
      service: 'Safir Knowledge Engine (RAG)',
      pgvector: 'unknown',
      error: 'اتصال به پایگاه داده برقرار نشد؛ DATABASE_URL و روشن‌بودن PostgreSQL را چک کن.',
      timestamp: new Date().toISOString(),
    };
  }
});

// ۲. ثبت سند تازه در دانشنامه و تولید خودکار امبدینگ آن.
fastify.post('/api/knowledge/documents', async (request, reply) => {
  const body = request.body || {};
  if (!isNonEmptyString(body.title, 200) || !isNonEmptyString(body.content, 20000)) {
    return fail(reply, 400, 'عنوان و متن سند الزامی است و هر دو باید رشتهٔ غیرخالی باشند.');
  }
  const category = body.category === undefined ? 'RULES' : body.category;
  if (typeof category !== 'string' || !/^[A-Z_]{1,30}$/.test(category)) {
    return fail(reply, 400, 'category باید رشته‌ای از حروف بزرگ انگلیسی و زیرخط باشد، مثل RULES.');
  }

  const title = body.title.trim();
  const content = body.content.trim();

  try {
    const embedding = await getEmbedding(`${title}\n${content}`);
    const { rows } = await pool.query(
      `INSERT INTO "KnowledgeDocument" ("id", "title", "content", "category", "embedding", "createdAt")
       VALUES (gen_random_uuid(), $1, $2, $3, $4::vector, NOW())
       RETURNING "id"`,
      [title, content, category, `[${embedding.join(',')}]`]
    );
    reply.status(201);
    return {
      success: true,
      message: 'سند با موفقیت در پایگاه برداری ذخیره و ایندکس شد.',
      id: rows[0].id,
      title,
      category,
      embeddingDim: embedding.length,
    };
  } catch (err) {
    return handleError(request, reply, err);
  }
});

// ۳. جستجوی معنایی خالص، بدون مدل زبانی: برای دیدن خودِ بازیابی و کالیبره‌کردن آستانه.
// minSimilarity اختیاری است؛ با آن می‌توانی «بازیابی خالی» را عمدی آزمایش کنی.
fastify.post('/api/knowledge/semantic-search', async (request, reply) => {
  const body = request.body || {};
  if (!isNonEmptyString(body.query, 1000)) {
    return fail(reply, 400, 'عبارت جستجو الزامی است و باید رشتهٔ غیرخالی باشد.');
  }
  const limit = body.limit === undefined ? 2 : body.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    return fail(reply, 400, 'limit باید عدد صحیح بین ۱ تا ۱۰ باشد.');
  }
  const minSimilarity = body.minSimilarity === undefined ? 0 : body.minSimilarity;
  if (typeof minSimilarity !== 'number' || minSimilarity < 0 || minSimilarity > 1) {
    return fail(reply, 400, 'minSimilarity باید عددی بین ۰ تا ۱ باشد.');
  }

  try {
    const embedding = await getEmbedding(body.query.trim());
    const matches = (await searchDocuments(embedding, limit)).filter(
      (doc) => doc.similarity >= minSimilarity
    );
    return { success: true, count: matches.length, matches };
  } catch (err) {
    return handleError(request, reply, err);
  }
});

// ۴. پاسخ RAG: بازیابی، فیلتر با آستانه، بعد تولید پاسخ مستند با ذکر منبع.
// اگر هیچ سندی از آستانه رد نشود، مدل زبانی اصلاً صدا زده نمی‌شود؛
// پس جایی برای توهم نمی‌ماند. این دیوار را سرور می‌سازد، نه پرامپت.
fastify.post('/api/ai/ask-faq', async (request, reply) => {
  const body = request.body || {};
  if (!isNonEmptyString(body.question, 2000)) {
    return fail(reply, 400, 'متن سوال الزامی است و باید رشتهٔ غیرخالی باشد.');
  }
  const question = body.question.trim();
  const startTime = Date.now();

  try {
    const embedding = await getEmbedding(question);
    const retrieved = await searchDocuments(embedding, TOP_K);
    const relevantDocs = retrieved.filter((doc) => doc.similarity >= SIMILARITY_THRESHOLD);

    if (relevantDocs.length === 0) {
      request.log.info(
        { retrieved: retrieved.map((d) => ({ title: d.title, similarity: d.similarity })) },
        'هیچ سندی از آستانهٔ شباهت رد نشد؛ پاسخ بدون صدا زدن مدل برگردانده شد.'
      );
      return {
        success: true,
        responseTimeMs: Date.now() - startTime,
        answer: REFUSAL_ANSWER,
        grounded: false,
        sourcesUsed: [],
      };
    }

    const contextText = relevantDocs
      .map((doc) => `[منبع: ${doc.title}]\n${doc.content}`)
      .join('\n\n');

    const prompt = `تو دستیار رسمی پشتیبانی مشتریان سامانه لجستیک «سفیر» هستی.
به سوال مشتری تنها و تنها بر اساس «اسناد و قوانین رسمی» زیر پاسخ بده.
اگر پاسخ سوال در اسناد زیر وجود ندارد، دقیقاً بگو «${REFUSAL_ANSWER}» و از خودت اطلاعات نساز.
عددها و شرط‌های داخل اسناد را دقیق و بدون تغییر منتقل کن.

اسناد و قوانین معتبر شرکت:
${contextText}

سوال مشتری:
${question}`;

    const answer = await chatCompletion([
      {
        role: 'system',
        content: 'پاسخ‌های تو باید مؤدبانه، کوتاه، دقیق و کاملاً مستند به اسناد ارائه‌شده باشد.',
      },
      { role: 'user', content: prompt },
    ]);

    return {
      success: true,
      responseTimeMs: Date.now() - startTime,
      answer,
      grounded: true,
      // منبع‌ها را سرور از نتیجهٔ بازیابی می‌سازد، نه مدل؛ پس استناد قابل‌جعل نیست.
      sourcesUsed: relevantDocs.map((doc) => ({ title: doc.title, similarity: doc.similarity })),
    };
  } catch (err) {
    return handleError(request, reply, err);
  }
});

fastify.setNotFoundHandler((request, reply) => {
  reply.status(404);
  return { success: false, error: `روتی برای ${request.method} ${request.url} وجود ندارد.` };
});

fastify.addHook('onClose', async () => {
  await pool.end();
});

fastify
  .listen({ port: PORT, host: '0.0.0.0' })
  .then((addr) => {
    console.log(`📚 دانشنامهٔ هوشمند سفیر با pgvector و RAG روی ${addr} به پرواز درآمد!`);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
