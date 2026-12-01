import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAccountListSort,
  normalizeAccountMeta,
} from '../shared/settings-normalization.mjs';
import {
  detectLowQuotaAlert,
  resolveAccountDisplayAlias,
} from '../src/core/accountAlerts.js';
import {
  buildAccountsQuotaMarkdown,
  collectAccountGroups,
  computeMultiAccountStats,
  extractAccountQuotaSummary,
  filterAndSortBackupAccounts,
  findBestSwitchRecommendation,
  parseBatchCredentialInputs,
} from '../src/views/settings/accountManagementHelpers.js';

test('normalizeAccountListSort & normalizeAccountMeta sanitize invalid entries', () => {
  assert.equal(normalizeAccountListSort('quota_desc'), 'quota_desc');
  assert.equal(normalizeAccountListSort('INVALID'), 'default');

  const meta = normalizeAccountMeta({
    ' Work@Example.COM ': {
      alias: '主力号'.repeat(20),
      group: '工作',
      pinned: true,
    },
    'invalid-email': { alias: 'bad' },
    'empty@example.com': { alias: '   ', group: '', pinned: false },
  });

  assert.deepEqual(Object.keys(meta), ['work@example.com']);
  assert.equal(meta['work@example.com'].alias.length, 32);
  assert.equal(meta['work@example.com'].group, '工作');
  assert.equal(meta['work@example.com'].pinned, true);
});

test('filterAndSortBackupAccounts respects pin priority, group filter, search query, and quota sort', () => {
  const entries = [
    { email: 'a@example.com', isActive: false, isSaved: true },
    { email: 'b@example.com', isActive: false, isSaved: true },
    { email: 'c@example.com', isActive: false, isSaved: true },
  ];
  const accountMeta = {
    'a@example.com': { alias: '低配额置顶', group: '工作', pinned: true },
    'b@example.com': { alias: '主力备号', group: '个人', pinned: false },
    'c@example.com': { group: '工作', pinned: false },
  };
  const savedQuotas = new Map([
    ['a@example.com', { pools: [{ poolKey: 'gemini', remainingPct: 12, weeklyRemainingPct: 40 }] }],
    ['b@example.com', { pools: [{ poolKey: 'gemini', remainingPct: 95, weeklyRemainingPct: 88 }] }],
    ['c@example.com', { pools: [{ poolKey: 'gemini', remainingPct: 50, weeklyRemainingPct: 60 }] }],
  ]);

  assert.deepEqual(collectAccountGroups(['a@example.com', 'b@example.com', 'c@example.com'], accountMeta), [
    '工作',
    '个人',
  ]);

  const sorted = filterAndSortBackupAccounts(entries, {
    accountMeta,
    sortBy: 'quota_desc',
    savedQuotas,
  });
  // a@example.com 置顶优先，其次 b (95%) > c (50%)
  assert.deepEqual(sorted.map((item) => item.email), [
    'a@example.com',
    'b@example.com',
    'c@example.com',
  ]);

  const workOnly = filterAndSortBackupAccounts(entries, {
    accountMeta,
    groupFilter: '工作',
    savedQuotas,
  });
  assert.deepEqual(workOnly.map((item) => item.email), ['a@example.com', 'c@example.com']);

  const searched = filterAndSortBackupAccounts(entries, {
    accountMeta,
    searchQuery: '主力备号',
    savedQuotas,
  });
  assert.deepEqual(searched.map((item) => item.email), ['b@example.com']);

  const zeroQuotaEntries = [
    { email: 'zero@example.com', isActive: false, isSaved: true },
    ...entries,
  ];
  const zeroMap = new Map(savedQuotas);
  zeroMap.set('zero@example.com', { pools: [{ poolKey: 'gemini', remainingPct: 0, weeklyRemainingPct: 0 }] });
  const availOnly = filterAndSortBackupAccounts(zeroQuotaEntries, {
    accountMeta,
    onlyAvailable: true,
    savedQuotas: zeroMap,
  });
  assert.equal(availOnly.some((item) => item.email === 'zero@example.com'), false);
  assert.equal(availOnly.length, 3);
});

test('findBestSwitchRecommendation and computeMultiAccountStats pick highest available backup account', () => {
  const backupEntries = [
    { email: 'empty@example.com', isActive: false, isSaved: true },
    { email: 'high@example.com', isActive: false, isSaved: true },
    { email: 'low@example.com', isActive: false, isSaved: true },
  ];
  const savedQuotas = new Map([
    ['empty@example.com', { pools: [{ poolKey: 'gemini', remainingPct: 0, weeklyRemainingPct: 0 }] }],
    ['high@example.com', { pools: [{ poolKey: 'gemini', remainingPct: 85, weeklyRemainingPct: 90 }] }],
    ['low@example.com', { pools: [{ poolKey: 'gemini', remainingPct: 20, weeklyRemainingPct: 50 }] }],
  ]);
  const accountMeta = {
    'high@example.com': { alias: '高余量备号', group: '备用' },
  };

  const best = findBestSwitchRecommendation(backupEntries, savedQuotas, accountMeta);
  assert.equal(best?.email, 'high@example.com');
  assert.equal(best?.alias, '高余量备号');
  assert.equal(best?.primary5h, 85);

  const stats = computeMultiAccountStats({
    activeEmail: 'active@example.com',
    activeQuotas: { pools: [{ poolKey: 'gemini', remainingPct: 10, weeklyRemainingPct: 30 }] },
    backupEmails: backupEntries.map((e) => e.email),
    savedQuotas,
  });
  assert.equal(stats.totalAccounts, 4);
  assert.equal(stats.knownQuotaCount, 4);
  assert.equal(stats.availableCount, 3);
  assert.equal(stats.best5h, 85);

  const summary = extractAccountQuotaSummary([]);
  assert.equal(summary.hasData, false);
  assert.equal(summary.score, -1);
});

test('parseBatchCredentialInputs supports single token, multi-line tokens, JSON arrays, and comments', () => {
  assert.deepEqual(parseBatchCredentialInputs('1//token-a\n# comment\n\n1//token-b\n1//token-a'), [
    '1//token-a',
    '1//token-b',
  ]);

  const jsonArray = JSON.stringify([
    { refresh_token: '1//r1', client_id: 'cid1' },
    '1//r2',
  ]);
  const parsed = parseBatchCredentialInputs(jsonArray);
  assert.equal(parsed.length, 2);
  assert.equal(JSON.parse(parsed[0]).refresh_token, '1//r1');
  assert.equal(parsed[1], '1//r2');
});

test('buildAccountsQuotaMarkdown formats multi-account summary table cleanly', () => {
  const md = buildAccountsQuotaMarkdown({
    activeEmail: 'main@example.com',
    activeQuotas: {
      pools: [
        { poolKey: 'gemini', remainingPct: 40, weeklyRemainingPct: 70 },
        { poolKey: 'claude', remainingPct: 90, weeklyRemainingPct: 95 },
      ],
    },
    activeTierBadge: 'Pro',
    backupEmails: ['backup@example.com'],
    savedQuotas: new Map([
      [
        'backup@example.com',
        {
          tierName: 'Free',
          pools: [{ poolKey: 'gemini', remainingPct: 100, weeklyRemainingPct: 100 }],
        },
      ],
    ]),
    accountMeta: {
      'main@example.com': { alias: '主力|测试', group: '工作\n组' },
    },
    labels: { active: '当前', backup: '备用' },
  });

  assert.equal(md.includes('主力 测试 (main@example.com)'), true);
  assert.equal(md.includes('| 工作 组 | Pro | 当前 | 40% / 70% | 90% / 95% |'), true);
  assert.equal(md.includes('| backup@example.com | - | Free | 备用 | 100% / 100% | - |'), true);
});

test('resolveAccountDisplayAlias & detectLowQuotaAlert work accurately', () => {
  const settings = {
    accountMeta: {
      'main@example.com': { alias: '主力号', group: '工作', pinned: true },
    },
  };
  const account = { status: 'signedIn', email: 'Main@Example.com' };
  assert.equal(resolveAccountDisplayAlias(account, settings), '主力号');
  assert.equal(resolveAccountDisplayAlias({ status: 'signedOut' }, settings), '');

  const alert = detectLowQuotaAlert({
    account,
    settings,
    quotas: {
      pools: [
        { poolKey: 'gemini', poolLabel: 'Gemini', remainingPct: 12 },
        { poolKey: 'claude', poolLabel: 'Claude & GPT', remainingPct: 80 },
      ],
    },
  });
  assert.equal(alert?.poolKey, 'gemini');
  assert.equal(alert?.remainingPct, 12);
  assert.equal(alert?.alias, '主力号');

  const noAlert = detectLowQuotaAlert({
    account,
    settings,
    quotas: { pools: [{ poolKey: 'gemini', remainingPct: 60 }] },
  });
  assert.equal(noAlert, null);
});
