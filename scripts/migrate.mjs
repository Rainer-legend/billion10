import { spawn } from 'node:child_process';
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ArchiveStore } from '../server/db.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultSource = path.resolve(scriptDir, '..');
const args = process.argv.slice(2);
const source = path.resolve(option('source') || defaultSource);
const destination = path.resolve(option('destination') || '/Users/rainer/Desktop/projects/billion10');
const dryRun = args.includes('--dry-run');
const noStart = args.includes('--no-start');

if (source === destination || destination.startsWith(`${source}${path.sep}`)) {
  throw new Error('目标目录不能等于源目录或位于源目录内部。');
}
if (!existsSync(path.join(source, 'data/fund-comments.sqlite'))) {
  throw new Error(`源数据库不存在：${path.join(source, 'data/fund-comments.sqlite')}`);
}
if (existsSync(destination) && readdirSync(destination).length > 0) {
  throw new Error(`目标目录非空，为避免覆盖已有文件已停止：${destination}`);
}

const databasePath = path.join(source, 'data/fund-comments.sqlite');
if (dryRun) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  const activeRuns = db.prepare("SELECT id,mode,scope,status,processed_funds,total_funds,config_json FROM sync_runs WHERE status IN ('running','cancelling') ORDER BY id DESC").all();
  const fundCount = db.prepare('SELECT COUNT(*) AS n FROM funds WHERE eligible=1').get().n;
  db.close();
  console.log(JSON.stringify({ dryRun: true, source, destination, databaseBytes: statSync(databasePath).size, fundCount, activeRuns, startAfterMigration: !noStart }, null, 2));
  process.exit(0);
}

const store = new ArchiveStore(databasePath);
let originalRun = store.db.prepare("SELECT * FROM sync_runs WHERE status IN ('running','cancelling') ORDER BY id DESC LIMIT 1").get();

try {
  if (store.getActiveRun()) {
    const count = store.db.prepare("UPDATE sync_runs SET status='cancelling', message='项目迁移中，正在安全停止；完成后从原断点继续。' WHERE status='running'").run().changes;
    console.log(`正在请求安全停止 ${Number(count)} 个运行中任务…`);
    const deadline = Date.now() + 180_000;
    while (store.getActiveRun()) {
      if (Date.now() > deadline) throw new Error('等待任务停止超过 3 分钟，尚未复制，请稍后重试。');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  originalRun = originalRun ? store.getRun(originalRun.id) : null;
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
} finally {
  store.close();
}

mkdirSync(destination, { recursive: true });
for (const entry of readdirSync(source)) {
  cpSync(path.join(source, entry), path.join(destination, entry), { recursive: true, errorOnExist: true, force: false });
}

// 数据库已完成 checkpoint；删除 WAL/SHM 临时副本，首次打开会重新生成。
for (const suffix of ['-wal', '-shm']) {
  rmSync(path.join(destination, `data/fund-comments.sqlite${suffix}`), { force: true });
}

let resumedProcess = null;
const resumedArgs = originalRun ? buildResumeArgs(originalRun) : null;
if (!noStart && resumedArgs) {
  const logPath = path.join(destination, 'data/preload.log');
  const logFd = openSync(logPath, 'a');
  const child = spawn(process.execPath, ['server/cli.mjs', ...resumedArgs], {
    cwd: destination,
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  closeSync(logFd);
  resumedProcess = { pid: child.pid, log: logPath, args: resumedArgs };
}

console.log(JSON.stringify({
  migrated: true,
  source,
  destination,
  database: path.join(destination, 'data/fund-comments.sqlite'),
  previousRun: originalRun ? {
    id: originalRun.id,
    processedFunds: originalRun.processed_funds,
    totalFunds: originalRun.total_funds,
  } : null,
  resumedProcess,
  newPreviewUrl: 'http://localhost:7101/',
  nextSteps: [
    `cd ${JSON.stringify(destination)}`,
    'npm run dev -- --host 127.0.0.1 --port 7101',
  ],
}, null, 2));

function buildResumeArgs(run) {
  const config = JSON.parse(run.config_json || '{}');
  if (!['latest', 'backfill'].includes(run.mode)) return null;
  const result = ['--mode', run.mode, '--pages', String(config.maxPages || 1)];
  if (config.fundCode) {
    result.push('--fund', config.fundCode);
  } else if (run.scope === 'all') {
    result.push('--offset', String(Math.max(0, Number(run.processed_funds || 0))));
  } else {
    return null;
  }
  if (config.fetchDetails === false) result.push('--no-details');
  return result;
}

function option(name) {
  const index = args.indexOf(`--${name}`);
  if (index >= 0) return args[index + 1];
  return args.find((item) => item.startsWith(`--${name}=`))?.split('=')[1];
}
