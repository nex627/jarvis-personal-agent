/**
 * 多值字段解析（邮箱 / 电话）。
 *
 * 为什么需要：线上真实数据的分隔符**极不统一**。对 766 个有邮箱的客户实测：
 *   半角分号 `;` 34 条、**全角分号 `；` 13 条**、逗号 `,` 2 条、斜杠 ` / ` 若干，
 *   合计 49 条多邮箱（占 6.4%）。
 * 如果不拆：
 *   - 全角分号能通过 `isRfcishEmail`（它不是空格也不是 @），但 SMTP 必然拒收；
 *   - 含空格的形式会被判「邮箱格式无效」，客户被静默跳过。
 *
 * 口径（用户 2026-11-09 定）：**界面整串保留原样，发信取第一个有效地址**。
 */

/** 邮箱形态（与 rules.isRfcishEmail 判定一致，避免两套标准打架） */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 按任意常见分隔符拆分：半角/全角分号、半角/全角逗号、顿号、换行、斜杠。
 * 邮箱的本地部分与域名都不允许出现 `/`，所以斜杠可以安全当分隔符。
 */
export function splitMultiValue(raw: unknown): string[] {
  const s = String(raw ?? '').trim();
  if (!s) return [];
  return s
    .split(/[;；,，、\n\r]+|\s*\/\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** 拆出其中所有**形态合法**的邮箱。原文里的垃圾值（如 `N/A 站内Contact`）会被滤掉。 */
export function splitEmails(raw: unknown): string[] {
  return splitMultiValue(raw).filter((x) => EMAIL_RE.test(x));
}

/** 取第一个有效邮箱；没有则 null。发信收件人一律用它。 */
export function firstEmail(raw: unknown): string | null {
  return splitEmails(raw)[0] ?? null;
}

/** 是否为合法邮箱（单独值，非多值串） */
export function isEmailValue(v: string): boolean {
  return EMAIL_RE.test(v.trim());
}
