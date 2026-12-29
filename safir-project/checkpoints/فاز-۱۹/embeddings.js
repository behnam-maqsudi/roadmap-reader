// embeddings.js — چک‌پوینت فاز ۱۹ سفیر
// تماس با سرویس مدل محلی سازگار با OpenAI (Ollama یا LM Studio) با fetch خود Node.
// هیچ SDK اضافه‌ای لازم نیست؛ فقط آدرس پایه و نام مدل‌ها از محیط می‌آیند.
//
// قرارداد مهم این فاز: بُعد بردار مدل امبدینگ باید دقیقاً با بُعد ستون
// KnowledgeDocument.embedding یکی باشد (vector(384) در prisma/schema.prisma).
// مدل all-minilm بردار ۳۸۴تایی می‌دهد؛ مدل nomic-embed-text بردار ۷۶۸تایی می‌دهد
// و اگر با این ستون استفاده شود، PostgreSQL هنگام INSERT خطای بُعد می‌دهد.
// برای همین طول بردار همین‌جا، قبل از رسیدن به دیتابیس، چک می‌شود.

const AI_BASE_URL = (process.env.AI_BASE_URL || 'http://localhost:11434/v1').replace(/\/$/, '');
const AI_API_KEY = process.env.AI_API_KEY || 'ollama-local-offline'; // کلید واقعی نیست؛ Ollama محلی کلید نمی‌خواهد
const EMBED_MODEL = process.env.EMBED_MODEL_NAME || 'all-minilm';
const CHAT_MODEL = process.env.AI_MODEL_NAME || 'qwen2.5:0.5b';
const EMBED_DIM = Number(process.env.EMBED_DIM || 384);
const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 30000);

// خطای قابل‌تشخیص برای لایهٔ روت‌ها: code مشخص می‌کند پاسخ HTTP چه باشد.
class ModelError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function postJson(path, payload) {
  let response;
  try {
    response = await fetch(`${AI_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${AI_API_KEY}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    // سرویس مدل خاموش است، آدرس اشتباه است یا پاسخ طول کشیده؛ این خطای کلاینت نیست.
    throw new ModelError('MODEL_UNREACHABLE', `سرویس مدل محلی در ${AI_BASE_URL} پاسخ نداد: ${err.message}`);
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new ModelError(
      'MODEL_HTTP_ERROR',
      `سرویس مدل محلی پاسخ ${response.status} داد. نام مدل و لودبودنش را چک کن. ${detail.slice(0, 200)}`
    );
  }

  return response.json();
}

// متن را به بردار عددی تبدیل می‌کند و بُعدش را با ستون دیتابیس تطبیق می‌دهد.
async function getEmbedding(text) {
  const data = await postJson('/embeddings', { model: EMBED_MODEL, input: text });
  const embedding = data && data.data && data.data[0] && data.data[0].embedding;

  if (!Array.isArray(embedding) || embedding.some((n) => typeof n !== 'number')) {
    throw new ModelError('MODEL_BAD_RESPONSE', 'پاسخ سرویس امبدینگ شکل مورد انتظار (data[0].embedding) را نداشت.');
  }

  if (embedding.length !== EMBED_DIM) {
    throw new ModelError(
      'EMBEDDING_DIMENSION_MISMATCH',
      `بُعد بردار مدل ${EMBED_MODEL} برابر ${embedding.length} است، ولی ستون embedding از نوع vector(${EMBED_DIM}) تعریف شده. ` +
        'یا مدل هم‌بُعد انتخاب کن، یا ستون را با بُعد تازه بساز و همهٔ اسناد را دوباره ایندکس کن.'
    );
  }

  return embedding;
}

// پاسخ چت از مدل زبانی محلی؛ دمای صفر یعنی کمترین خیال‌بافی ممکن (نه صفرِ مطلق).
async function chatCompletion(messages) {
  const data = await postJson('/chat/completions', {
    model: CHAT_MODEL,
    messages,
    temperature: 0,
    max_tokens: 300,
  });
  const content =
    data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;

  if (typeof content !== 'string' || content.trim() === '') {
    throw new ModelError('MODEL_BAD_RESPONSE', 'مدل زبانی پاسخ متنی برنگرداند.');
  }

  return content.trim();
}

module.exports = {
  AI_BASE_URL,
  EMBED_MODEL,
  CHAT_MODEL,
  EMBED_DIM,
  ModelError,
  getEmbedding,
  chatCompletion,
};
