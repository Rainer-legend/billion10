import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let queue = Promise.resolve();

export function syncDatabaseToGit(databasePath) {
  if (process.env.FUND_SOURCE_DIR && process.env.FUND_DB_GIT_SYNC !== '1') return Promise.resolve(false);
  if (process.env.FUND_DB_GIT_SYNC === '0') return Promise.resolve(false);
  const task = queue.then(() => runSync(databasePath)).catch((error) => {
    console.warn(`[db-git-sync] 数据库同步到 Git 失败：${error.message}`);
    return false;
  });
  queue = task.then(() => undefined, () => undefined);
  return task;
}

function runSync(databasePath) {
  const relPath = path.relative(root, path.resolve(databasePath));
  if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath)) return false;

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'fund-db-git-'));
  try {
    const snapshotPath = path.join(tmpDir, 'snapshot.sqlite');
    const source = new DatabaseSync(path.resolve(databasePath), { readOnly: true });
    try {
      source.exec('PRAGMA busy_timeout = 15000;');
      source.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      source.close();
    }

    const git = (args, extraEnv = {}) => execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000,
      ...{ env: { ...process.env, ...extraEnv } },
    }).trim();

    const branch = git(['symbolic-ref', '--short', 'HEAD']);
    const head = git(['rev-parse', 'HEAD']);
    const blob = git(['hash-object', '-w', snapshotPath]);

    let previousBlob = '';
    try { previousBlob = git(['rev-parse', `HEAD:${relPath}`]); } catch { /* not tracked yet */ }

    const realIndex = git(['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    const tmpIndex = path.join(tmpDir, 'index');
    if (existsSync(realIndex)) copyFileSync(realIndex, tmpIndex);

    const indexEnv = { GIT_INDEX_FILE: tmpIndex };
    git(['read-tree', head], indexEnv);
    git(['update-index', '--add', '--cacheinfo', `100644,${blob},${relPath}`], indexEnv);

    let commit = head;
    if (blob !== previousBlob) {
      const tree = git(['write-tree'], indexEnv);
      commit = git([
        'commit-tree', tree, '-p', head,
        '-m', `chore(db): 同步数据库 ${new Date().toISOString()}`,
      ]);
      git(['update-ref', `refs/heads/${branch}`, commit, head]);
      git(['update-index', '--add', '--cacheinfo', `100644,${blob},${relPath}`]);
    }

    git(['push', 'origin', branch]);
    console.log(`[db-git-sync] 数据库已同步到 origin/${branch} (${commit.slice(0, 7)})`);
    return true;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}
