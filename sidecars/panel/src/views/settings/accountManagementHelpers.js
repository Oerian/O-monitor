/**
 * @fileoverview 多账号管理增强辅助函数：配额摘要、排序过滤、最优切换推荐、批量凭证解析与 Markdown 汇总导出。
 */

import { formatAccountTierBadge } from '../../components/widgets/QuotaPoolsWidget.js';

/**
 * 从配额池列表中提取核心可用度指标，供排序与最优切换推荐复用。
 *
 * @param {Array<Record<string, any>> | null | undefined} pools
 */
export function extractAccountQuotaSummary(pools) {
  const list = Array.isArray(pools) ? pools : [];
  let gemini5h = null;
  let geminiWeekly = null;
  let claude5h = null;
  let claudeWeekly = null;
  let min5h = null;
  let minWeekly = null;
  let sum5h = 0;
  let count5h = 0;
  let sumWk = 0;
  let countWk = 0;
  let earliestResetMs = Infinity;
  let earliestResetTime = '';

  for (const pool of list) {
    if (!pool || typeof pool !== 'object') continue;
    const key = String(pool.poolKey || pool.poolLabel || '').toLowerCase();
    const rem5h = Number(pool.remainingPct);
    const remWk = Number(pool.weeklyRemainingPct);

    if (Number.isFinite(rem5h)) {
      sum5h += rem5h;
      count5h += 1;
      if (min5h === null || rem5h < min5h) min5h = rem5h;
      if (key === 'gemini' || (gemini5h === null && key.includes('gemini') && !key.includes('argon') && !key.includes('carbon'))) {
        gemini5h = rem5h;
      }
      if (key.includes('claude') || key.includes('gpt')) {
        if (claude5h === null) claude5h = rem5h;
      }
    }

    if (Number.isFinite(remWk)) {
      sumWk += remWk;
      countWk += 1;
      if (minWeekly === null || remWk < minWeekly) minWeekly = remWk;
      if (key === 'gemini' || (geminiWeekly === null && key.includes('gemini') && !key.includes('argon') && !key.includes('carbon'))) {
        geminiWeekly = remWk;
      }
      if (key.includes('claude') || key.includes('gpt')) {
        if (claudeWeekly === null) claudeWeekly = remWk;
      }
    }

    for (const iso of [pool.resetTime, pool.weeklyResetTime]) {
      if (!iso) continue;
      const ms = Date.parse(iso);
      if (Number.isFinite(ms) && ms > Date.now() && ms < earliestResetMs) {
        earliestResetMs = ms;
        earliestResetTime = iso;
      }
    }
  }

  const avg5h = count5h > 0 ? sum5h / count5h : null;
  const avgWk = countWk > 0 ? sumWk / countWk : null;
  const primary5h = gemini5h !== null ? gemini5h : avg5h;
  const primaryWk = geminiWeekly !== null ? geminiWeekly : avgWk;

  // 综合评分：优先考虑 5 小时余量，其次周配额余量
  let score = -1;
  if (primary5h !== null && primaryWk !== null) {
    score = primary5h * 0.7 + primaryWk * 0.3;
  } else if (primary5h !== null) {
    score = primary5h;
  } else if (primaryWk !== null) {
    score = primaryWk;
  }

  const hasData = count5h > 0 || countWk > 0;
  const hasAvailableQuota =
    (primary5h !== null && primary5h > 0) ||
    (primaryWk !== null && primaryWk > 0) ||
    (count5h > 0 && sum5h > 0) ||
    (countWk > 0 && sumWk > 0);

  return {
    hasData,
    hasAvailableQuota,
    gemini5h,
    geminiWeekly,
    claude5h,
    claudeWeekly,
    min5h,
    minWeekly,
    primary5h,
    primaryWk,
    score,
    earliestResetTime,
  };
}

/**
 * 收集所有已配置的账号分组列表（去重并保持稳定排序）。
 *
 * @param {string[]} emails
 * @param {Record<string, { alias?: string, group?: string, pinned?: boolean }>} accountMeta
 * @returns {string[]}
 */
export function collectAccountGroups(emails, accountMeta = {}) {
  const seen = new Set();
  const groups = [];
  for (const email of Array.isArray(emails) ? emails : []) {
    const group = String(accountMeta?.[email]?.group || '').trim();
    if (group && !seen.has(group)) {
      seen.add(group);
      groups.push(group);
    }
  }
  return groups;
}

/**
 * 对备用账号列表执行分组筛选、关键词搜索和排序（置顶始终优先）。
 *
 * @param {Array<{ email: string, isActive: boolean, isSaved: boolean }>} entries
 * @param {object} options
 */
export function filterAndSortBackupAccounts(
  entries,
  {
    accountMeta = {},
    searchQuery = '',
    groupFilter = 'all',
    onlyAvailable = false,
    sortBy = 'default',
    savedQuotas = new Map(),
  } = {}
) {
  const query = String(searchQuery || '').trim().toLowerCase();
  const filter = String(groupFilter || 'all').trim();

  const filtered = (Array.isArray(entries) ? entries : []).filter((entry) => {
    const meta = accountMeta?.[entry.email] || {};
    const group = String(meta.group || '').trim();
    if (filter === '__ungrouped__') {
      if (group) return false;
    } else if (filter && filter !== 'all') {
      if (group !== filter) return false;
    }

    if (onlyAvailable) {
      const cached = savedQuotas instanceof Map ? savedQuotas.get(entry.email) : savedQuotas?.[entry.email];
      const summary = extractAccountQuotaSummary(cached?.pools);
      if (summary.hasData && !summary.hasAvailableQuota) return false;
    }

    if (query) {
      const emailMatch = entry.email.toLowerCase().includes(query);
      const aliasMatch = String(meta.alias || '').toLowerCase().includes(query);
      const groupMatch = group.toLowerCase().includes(query);
      if (!emailMatch && !aliasMatch && !groupMatch) return false;
    }
    return true;
  });

  if (sortBy === 'default') {
    return filtered
      .map((entry, idx) => ({ entry, idx, pinned: Boolean(accountMeta?.[entry.email]?.pinned) }))
      .sort((a, b) => (a.pinned === b.pinned ? a.idx - b.idx : a.pinned ? -1 : 1))
      .map((item) => item.entry);
  }

  return filtered
    .map((entry, idx) => {
      const meta = accountMeta?.[entry.email] || {};
      const cached = savedQuotas instanceof Map ? savedQuotas.get(entry.email) : savedQuotas?.[entry.email];
      const summary = extractAccountQuotaSummary(cached?.pools);
      const displayName = (meta.alias || entry.email).toLowerCase();
      return {
        entry,
        idx,
        pinned: Boolean(meta.pinned),
        score: summary.score,
        displayName,
      };
    })
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortBy === 'quota_desc') {
        if (b.score !== a.score) return b.score - a.score;
      } else if (sortBy === 'quota_asc') {
        const aScore = a.score < 0 ? Infinity : a.score;
        const bScore = b.score < 0 ? Infinity : b.score;
        if (aScore !== bScore) return aScore - bScore;
      } else if (sortBy === 'name') {
        const cmp = a.displayName.localeCompare(b.displayName);
        if (cmp !== 0) return cmp;
      }
      return a.idx - b.idx;
    })
    .map((item) => item.entry);
}

/**
 * 从备用账号中推荐综合余量最高的可用切换目标。
 *
 * @param {Array<{ email: string }>} backupEntries
 * @param {Map<string, any>} savedQuotas
 * @param {Record<string, { alias?: string, group?: string, pinned?: boolean }>} accountMeta
 */
export function findBestSwitchRecommendation(backupEntries, savedQuotas, accountMeta = {}) {
  let best = null;
  for (const entry of Array.isArray(backupEntries) ? backupEntries : []) {
    const cached = savedQuotas instanceof Map ? savedQuotas.get(entry.email) : null;
    const summary = extractAccountQuotaSummary(cached?.pools);
    if (!summary.hasData || !summary.hasAvailableQuota || summary.score <= 0) continue;
    const meta = accountMeta?.[entry.email] || {};
    if (
      !best ||
      summary.score > best.score ||
      (summary.score === best.score && meta.pinned && !best.pinned)
    ) {
      best = {
        email: entry.email,
        alias: meta.alias || '',
        group: meta.group || '',
        pinned: Boolean(meta.pinned),
        primary5h: summary.primary5h,
        primaryWk: summary.primaryWk,
        score: summary.score,
      };
    }
  }
  return best;
}

/**
 * 计算多账号总体统计信息。
 */
export function computeMultiAccountStats({ activeEmail, activeQuotas, backupEmails, savedQuotas }) {
  const allEmails = [];
  if (activeEmail) allEmails.push(activeEmail);
  for (const addr of Array.isArray(backupEmails) ? backupEmails : []) {
    if (addr && addr !== activeEmail && !allEmails.includes(addr)) {
      allEmails.push(addr);
    }
  }

  let availableCount = 0;
  let knownQuotaCount = 0;
  let best5h = null;

  for (const addr of allEmails) {
    const pools = addr === activeEmail ? activeQuotas?.pools : savedQuotas?.get(addr)?.pools;
    const summary = extractAccountQuotaSummary(pools);
    if (!summary.hasData) continue;
    knownQuotaCount += 1;
    if (summary.hasAvailableQuota) availableCount += 1;
    if (summary.primary5h !== null && (best5h === null || summary.primary5h > best5h)) {
      best5h = summary.primary5h;
    }
  }

  return {
    totalAccounts: allEmails.length,
    knownQuotaCount,
    availableCount,
    best5h,
  };
}

/**
 * 解析单个或批量粘贴的凭证输入（支持单条 JSON、JSON 数组、或多行 Refresh Token / 单行 JSON）。
 *
 * @param {unknown} rawInput
 * @returns {string[]}
 */
export function parseBatchCredentialInputs(rawInput) {
  const text = String(rawInput || '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];

  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        const items = [];
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) {
            items.push(item.trim());
          } else if (item && typeof item === 'object' && !Array.isArray(item)) {
            items.push(JSON.stringify(item));
          }
        }
        return Array.from(new Set(items));
      }
    } catch {
      // 回退到按行解析
    }
  }

  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return [text];
      }
    } catch {
      // 可能是多行单行 JSON，继续按行解析
    }
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('//'));

  return Array.from(new Set(lines));
}

function fmtPctText(val) {
  return Number.isFinite(val) ? `${+Number(val).toFixed(1)}%` : '-';
}

function escapeMdCell(val) {
  return String(val ?? '').replace(/[\r\n|]+/g, ' ').trim();
}

/**
 * 生成多账号配额汇总 Markdown 文本（不含任何凭证机密）。
 */
export function buildAccountsQuotaMarkdown({
  activeEmail,
  activeQuotas,
  activeTierBadge,
  backupEmails,
  savedQuotas,
  accountMeta = {},
  labels = {},
}) {
  const rows = [];
  const allEmails = [];
  if (activeEmail) allEmails.push(activeEmail);
  for (const addr of Array.isArray(backupEmails) ? backupEmails : []) {
    if (addr && addr !== activeEmail && !allEmails.includes(addr)) {
      allEmails.push(addr);
    }
  }

  for (const addr of allEmails) {
    const isActive = addr === activeEmail;
    const meta = accountMeta?.[addr] || {};
    const cached = isActive ? null : savedQuotas?.get(addr);
    const pools = isActive ? activeQuotas?.pools : cached?.pools;
    const summary = extractAccountQuotaSummary(pools);
    const tier = isActive
      ? activeTierBadge || '-'
      : cached?.tierName || cached?.tierId
        ? formatAccountTierBadge({
            tierId: cached.tierId,
            tierName: cached.tierName,
            tierMultiplier: cached.tierMultiplier,
          }) || '-'
        : '-';
    const safeAlias = escapeMdCell(meta.alias);
    const safeGroup = escapeMdCell(meta.group);
    const nameCell = safeAlias ? `${safeAlias} (${addr})` : addr;
    const groupCell = safeGroup || '-';
    const stateCell = isActive ? labels.active || 'Active' : labels.backup || 'Backup';
    const geminiCell =
      summary.gemini5h !== null || summary.geminiWeekly !== null
        ? `${fmtPctText(summary.gemini5h)} / ${fmtPctText(summary.geminiWeekly)}`
        : '-';
    const claudeCell =
      summary.claude5h !== null || summary.claudeWeekly !== null
        ? `${fmtPctText(summary.claude5h)} / ${fmtPctText(summary.claudeWeekly)}`
        : '-';

    rows.push(`| ${nameCell} | ${groupCell} | ${tier} | ${stateCell} | ${geminiCell} | ${claudeCell} |`);
  }

  const header = [
    `# ${labels.title || 'Antigravity Multi-Account Quota Summary'}`,
    '',
    `| ${labels.colAccount || 'Account'} | ${labels.colGroup || 'Group'} | ${labels.colTier || 'Tier'} | ${labels.colState || 'State'} | ${labels.colGemini || 'Gemini (5h / 7d)'} | ${labels.colClaude || 'Claude & GPT (5h / 7d)'} |`,
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...rows,
  ];
  return header.join('\n');
}
