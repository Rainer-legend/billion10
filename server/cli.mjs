import { ArchiveStore } from './db.mjs';
import { executeSync } from './sync.mjs';

const args = process.argv.slice(2);
const mode = option('mode') || 'latest';
const config = {
  mode,
  fundCode: option('fund') || '',
  maxPages: Number(option('pages') || (mode === 'backfill' ? 5 : 3)),
  maxFunds: Number(option('max-funds') || 100000),
  fundOffset: Number(option('offset') || 0),
  fetchDetails: !args.includes('--no-details'),
  refreshFunds: args.includes('--refresh-funds'),
  profileLimit: Number(option('profiles') || (mode === 'funds' ? 100000 : 0)),
};

const store = new ArchiveStore();
if (store.getActiveRun()) {
  console.error('数据库中已有运行中的任务。请从应用界面停止或续传。');
  process.exit(1);
}
const runId = store.createRun(config.mode, config.fundCode || 'all', config);
const state = { runId, cancelRequested: false };
const timer = setInterval(() => {
  const run = store.getRun(runId);
  process.stdout.write(`\r${run.message || '正在采集…'}  [基金 ${run.processed_funds}/${run.total_funds}，新主题 ${run.new_posts}，回复 ${run.new_replies}，错误 ${run.error_count}]    `);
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
  if (result.status === 'failed') process.exitCode = 1;
} finally {
  clearInterval(timer);
  store.close();
}

function option(name) {
  const index = args.indexOf(`--${name}`);
  if (index >= 0) return args[index + 1];
  return args.find((item) => item.startsWith(`--${name}=`))?.split('=')[1];
}
