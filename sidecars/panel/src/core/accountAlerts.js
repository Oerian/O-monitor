/**
 * @fileoverview 轻量级账号别名解析与低配额自动告警纯函数（供顶栏胶囊、配额卡片与实时监控视图共用）。
 */

/**
 * 解析当前活跃账号的自定义别名（未设置时返回空字符串）。
 *
 * @param {Record<string, any> | null | undefined} account
 * @param {Record<string, any> | null | undefined} settings
 * @returns {string}
 */
export function resolveAccountDisplayAlias(account, settings) {
  if (!account || account.status !== 'signedIn') return '';
  const email = typeof account.email === 'string' ? account.email.trim().toLowerCase() : '';
  if (!email) return '';
  const alias = settings?.accountMeta?.[email]?.alias;
  return typeof alias === 'string' ? alias.trim() : '';
}

/**
 * 检测当前活跃账号是否存在低于阈值的 5 小时配额池，用于低配额告警与一键跳转切换。
 *
 * @param {object} params
 * @returns {{ poolKey: string, poolLabel: string, remainingPct: number, email: string, alias: string } | null}
 */
export function detectLowQuotaAlert({ account, quotas, settings, thresholdPct = 15 } = {}) {
  if (!account || account.status !== 'signedIn') return null;
  const pools = Array.isArray(quotas?.pools) ? quotas.pools : [];
  let lowest = null;

  for (const pool of pools) {
    if (!pool || typeof pool !== 'object') continue;
    const rem = Number.isFinite(Number(pool.remainingPct))
      ? Number(pool.remainingPct)
      : Number.isFinite(Number(pool.usedPct))
        ? Math.max(0, 100 - Number(pool.usedPct))
        : null;
    if (rem === null || rem > thresholdPct) continue;
    if (!lowest || rem < lowest.remainingPct) {
      lowest = {
        poolKey: String(pool.poolKey || pool.poolLabel || ''),
        poolLabel: String(pool.poolLabel || pool.poolKey || 'Gemini'),
        remainingPct: Math.max(0, +rem.toFixed(1)),
      };
    }
  }

  if (!lowest) return null;
  const email = typeof account.email === 'string' ? account.email.trim().toLowerCase() : '';
  return {
    ...lowest,
    email,
    alias: resolveAccountDisplayAlias(account, settings),
  };
}
