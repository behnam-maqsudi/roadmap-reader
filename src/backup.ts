/**
 * backup.ts — پشتیبان‌گیری و بازیابی پیشرفت یادگیری
 *
 * چرا؟ پیشرفت (فلش‌کارت‌ها، تمرین‌ها، تنظیمات هر سه نسخه) فقط در
 * localStorage مرورگر است. پاک‌شدن داده‌های مرورگر یا عوض‌شدن سیستم
 * یعنی از دست‌رفتن ماه‌ها مرور. این ماژول همه‌ی کلیدهای
 * `roadmap-reader*` را در یک فایل JSON خروجی می‌گیرد و همان فایل را
 * برمی‌گرداند؛ کاملاً آفلاین، بدون هیچ درخواستی به شبکه.
 */

const PREFIX = 'roadmap-reader'
const BACKUP_APP = 'roadmap-reader-backup'
const BACKUP_VERSION = 1

interface BackupFile {
  app: typeof BACKUP_APP
  version: number
  exportedAt: string
  /** کلید localStorage → مقدار خام ذخیره‌شده */
  data: Record<string, string>
}

/** همه‌ی کلیدهای این اپ را از localStorage جمع می‌کند. */
function collect(): Record<string, string> {
  const data: Record<string, string> = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || !key.startsWith(PREFIX)) continue
    const value = localStorage.getItem(key)
    if (value !== null) data[key] = value
  }
  return data
}

/** پشتیبان را به‌صورت فایل JSON دانلود می‌کند. تعداد کلیدها را برمی‌گرداند. */
export function exportBackup(): number {
  const data = collect()
  const backup: BackupFile = {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    data,
  }
  const blob = new Blob([JSON.stringify(backup, null, 2)], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const stamp = backup.exportedAt.slice(0, 10)
  a.href = url
  a.download = `roadmap-reader-backup-${stamp}.json`
  a.click()
  URL.revokeObjectURL(url)
  return Object.keys(data).length
}

/**
 * فایل پشتیبان را می‌خواند و کلیدها را برمی‌گرداند.
 * فقط کلیدهای خود اپ نوشته می‌شوند؛ فایل نامعتبر رد می‌شود.
 * تعداد کلیدهای بازیابی‌شده را برمی‌گرداند و در خطا throw می‌کند.
 */
export async function importBackup(file: File): Promise<number> {
  const text = await file.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('فایل پشتیبان JSON معتبر نیست.')
  }
  const backup = parsed as Partial<BackupFile>
  if (
    backup.app !== BACKUP_APP ||
    typeof backup.data !== 'object' ||
    backup.data === null
  ) {
    throw new Error('این فایل، پشتیبان خواننده‌ی نقشه‌ی راه نیست.')
  }
  const entries = Object.entries(backup.data).filter(
    ([key, value]) => key.startsWith(PREFIX) && typeof value === 'string',
  )
  if (entries.length === 0) {
    throw new Error('در فایل پشتیبان داده‌ای برای بازیابی نیست.')
  }
  for (const [key, value] of entries) {
    localStorage.setItem(key, value)
  }
  return entries.length
}
