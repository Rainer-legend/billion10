// 由部署脚本在应用容器中执行。标准输出只写入已校验的 SQLite 快照。
import { DatabaseSync } from 'node:sqlite';
import { createReadStream, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const dbPath = process.env.FUND_DB_PATH;
const temp = mkdtempSync(join(dirname(dbPath), '.snapshot-'));
const snapshot = join(temp, 'archive.sqlite');
try {
  const source = new DatabaseSync(dbPath, { readOnly: true });
  try {
    source.exec('PRAGMA busy_timeout = 15000');
    source.prepare('VACUUM INTO ?').run(snapshot);
  } finally {
    source.close();
  }
  const copy = new DatabaseSync(snapshot, { readOnly: true });
  try {
    if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') {
      throw new Error('备份未通过 SQLite 一致性检查。');
    }
  } finally {
    copy.close();
  }
  await pipeline(createReadStream(snapshot), process.stdout);
} finally {
  rmSync(temp, { force: true, recursive: true });
}
