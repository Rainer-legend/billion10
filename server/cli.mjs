import { DatabaseSync } from 'node:sqlite';
import { ArchiveStore, defaultPath, repairCandidates } from './db.mjs';
import { commentSource, requireCommentSource } from './sources.mjs';
import { executeSync, normalizeConfig } from './sync.mjs';

const args = process.argv.slice(2);
const mode = option('mode') || 'latest';
if (args.some(arg => arg.startsWith('--preview=')) || (args.includes('--preview') && mode !== 'repair')) {
  console.error('只读预览请使用 --mode repair --preview。');
  process.exit(1);
}
if (args.includes('--from') && !option('from')) {
  console.error('请在 --from 后填写起始日期 YYYY-MM-DD。');
  process.exit(1);
}
if (args.includes('--fund') && !option('fund')) {
  console.error('请在 --fund 后指定六位基金代码。');
  process.exit(1);
}
const config = normalizeConfig({
  mode,
  from: option('from'),
  fundCode: option('fund') || '',
  maxPosts: option('max-posts'),
  maxPages: Number(option('pages') || (mode === 'backfill' ? 5 : 3)),
  maxFunds: Number(option('max-funds') || 100000),
  fundOffset: Number(option('offset') || 0),
  fetchDetails: !args.includes('--no-details'),
  refreshFunds: args.includes('--refresh-funds'),
  profileLimit: Number(option('profiles') || (mode === 'funds' || args.includes('--refresh-funds') ? 100000 : 0)),
});

if (args.includes('--preview')) {
  // 只读预览不初始化业务库或行情缓存，不建任务、不访问帖子。
  const db = new DatabaseSync(process.env.FUND_DB_PATH || defaultPath, { readOnly: true });
  try {
    const candidates = repairCandidates(db, config.fundCode, -1, config.from);
    console.log(JSON.stringify({
      preview: true, source: commentSource(), fund: config.fundCode || 'all', from: config.from,
      missing: candidates.length, batch: Math.min(config.maxPosts, candidates.length),
      postIds: candidates.slice(0, config.maxPosts).map(row => row.post_id),
    }, null, 2));
  } finally { db.close(); }
  process.exit(0);
}

if (mode !== 'funds') {
  try { requireCommentSource(); } catch (error) { console.error(error.message); process.exit(1); }
}

const store = new ArchiveStore();
if (store.getActiveRun()) {
  console.error('数据库中已有运行中的任务。请从应用界面停止或续传。');
  process.exit(1);
}
const runId = store.createRun(config.mode, config.fundCode || 'all', config);
const state = { runId, cancelRequested: false };
const timer = setInterval(() => {
  const run = store.getRun(runId);
  process.stdout.write(`\r${run.message || '正在采集…'}  [${mode === 'repair' ? '主题' : '基金'} ${run.processed_funds}/${run.total_funds}，新主题 ${run.new_posts}，错误 ${run.error_count}]    `);
}, 1000);

process.on('SIGINT', () => {
  state.cancelRequested = true;
  store.requestCancel(runId);
  console.log('\n正在安全停止，请等待当前请求结束…');
});

try {
  const result = await executeSync(store, runId, config, state);
  clearInterval(timer);
  console.log(`\n${JSON.stringify(result, null, 2)}`);
  if (result.status !== 'completed') process.exitCode = 1;
} finally {
  clearInterval(timer);
  store.close();
}

function option(name) {
  const index = args.indexOf(`--${name}`);
  if (index >= 0) return args[index + 1];
  return args.find((item) => item.startsWith(`--${name}=`))?.split('=')[1];
}
