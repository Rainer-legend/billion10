import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const defaultPath = path.resolve(here, '../data/fund-comments.sqlite');

// 读时判定旧数据，时间戳本身不作成功凭据。列表、报表和补采共用同一口径。
const bodySql = "length(trim(p.content, char(9,10,13,32,160,12288))) > 0";
export const repliesSql = "(SELECT COUNT(*) FROM replies r WHERE r.post_id=p.post_id AND length(trim(r.content, char(9,10,13,32,160,12288))) > 0)";
export const qualitySql = `CASE
  WHEN trim(p.title) IN ('身份核实','安全验证','访问验证','请先登录','人机验证') OR trim(p.content) IN ('身份核实','安全验证','请先登录') THEN 'blocked'
  WHEN p.detail_fetched_at IS NULL THEN 'pending'
  WHEN NOT (${bodySql}) THEN 'empty'
  ELSE 'ready' END`;

export function qualityCounts(db, fundCode = '') {
  const counts = { ready: 0, blocked: 0, empty: 0, pending: 0 };
  const join = fundCode ? 'JOIN fund_posts fp ON fp.post_id=p.post_id AND fp.fund_code=?' : '';
  const rows = db.prepare(`SELECT ${qualitySql} AS quality, COUNT(*) AS n FROM posts p ${join} GROUP BY quality`)
    .all(...(fundCode ? [fundCode] : []));
  for (const { quality, n } of rows) counts[quality] = n;
  const { mismatch } = db.prepare(`SELECT COUNT(*) AS mismatch FROM posts p ${join} WHERE p.reply_count <> ${repliesSql}`)
    .get(...(fundCode ? [fundCode] : []));
  return { ...counts, mismatch, toRepair: counts.blocked + counts.empty + counts.pending };
}

export function repairCandidates(db, fundCode, limit, from = '') {
  // 将前一批失败的记录排到未尝试的记录之后，避免单条坏数据阻塞后续批次。
  const filters = [];
  const params = [];
  if (fundCode) { filters.push('AND fp.fund_code=?'); params.push(fundCode); }
  if (from) { filters.push('AND p.published_at>=?'); params.push(from); }
  return db.prepare(`
    SELECT p.post_id,p.source_url, MIN(fp.fund_code) AS fund_code
    FROM posts p JOIN fund_posts fp ON fp.post_id=p.post_id JOIN funds f ON f.code=fp.fund_code
    LEFT JOIN (SELECT url,MAX(id) AS last_error FROM fetch_errors GROUP BY url) e ON e.url=p.source_url
    WHERE f.eligible=1 AND (${qualitySql})<>'ready' ${filters.join(' ')}
    GROUP BY p.post_id ORDER BY e.last_error ASC NULLS FIRST, p.post_id DESC LIMIT ?
  `).all(...params, limit);
}

export function openDatabase(databasePath = process.env.FUND_DB_PATH || defaultPath) {
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY;');
  migrate(db);
  return { db, databasePath };
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS funds (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      fund_type TEXT,
      scale_yuan REAL NOT NULL,
      scale_report_date TEXT,
      company TEXT,
      manager TEXT,
      source_url TEXT NOT NULL,
      rank_synced_at TEXT NOT NULL,
      profile_synced_at TEXT,
      eligible INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_funds_scale ON funds(scale_yuan DESC);

    CREATE TABLE IF NOT EXISTS posts (
      post_id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      author_name TEXT NOT NULL DEFAULT '',
      source_bar_code TEXT NOT NULL,
      source_bar_name TEXT NOT NULL DEFAULT '',
      published_at TEXT NOT NULL,
      last_source_at TEXT,
      read_count INTEGER NOT NULL DEFAULT 0,
      reply_count INTEGER NOT NULL DEFAULT 0,
      source_url TEXT NOT NULL UNIQUE,
      first_fetched_at TEXT NOT NULL,
      last_fetched_at TEXT NOT NULL,
      detail_fetched_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_posts_published ON posts(published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_posts_detail ON posts(detail_fetched_at);

    CREATE TABLE IF NOT EXISTS fund_posts (
      fund_code TEXT NOT NULL REFERENCES funds(code) ON DELETE CASCADE,
      post_id INTEGER NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY(fund_code, post_id)
    );
    CREATE INDEX IF NOT EXISTS idx_fund_posts_fund ON fund_posts(fund_code, post_id DESC);

    CREATE TABLE IF NOT EXISTS replies (
      reply_id INTEGER PRIMARY KEY,
      post_id INTEGER NOT NULL REFERENCES posts(post_id) ON DELETE CASCADE,
      author_name TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      published_at TEXT,
      source_url TEXT NOT NULL,
      fetched_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_replies_post ON replies(post_id, published_at, reply_id);

    CREATE TABLE IF NOT EXISTS crawl_checkpoints (
      fund_code TEXT PRIMARY KEY REFERENCES funds(code) ON DELETE CASCADE,
      next_page INTEGER NOT NULL DEFAULT 1,
      remote_count INTEGER,
      oldest_seen_at TEXT,
      newest_seen_at TEXT,
      backfill_complete INTEGER NOT NULL DEFAULT 0,
      last_synced_at TEXT,
      last_error TEXT
    );

    CREATE TABLE IF NOT EXISTS sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mode TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'all',
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      total_funds INTEGER NOT NULL DEFAULT 0,
      processed_funds INTEGER NOT NULL DEFAULT 0,
      new_posts INTEGER NOT NULL DEFAULT 0,
      new_links INTEGER NOT NULL DEFAULT 0,
      new_replies INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      current_fund_code TEXT,
      current_page INTEGER,
      message TEXT,
      config_json TEXT NOT NULL DEFAULT '{}',
      owner_pid INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_runs_started ON sync_runs(id DESC);

    CREATE TABLE IF NOT EXISTS fetch_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER,
      fund_code TEXT,
      url TEXT,
      status INTEGER,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_errors_run ON fetch_errors(run_id, id DESC);

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  try {
    db.exec('ALTER TABLE sync_runs ADD COLUMN owner_pid INTEGER');
  } catch { /* column already exists */ }

  try {
    const hasIndex = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('posts_fts','posts_ai','posts_ad','posts_au')").get().n === 4;
    if (hasIndex && db.prepare("SELECT value FROM app_meta WHERE key='fts'").get()?.value === 'trigram') return;
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
        title, content, author_name, content='posts', content_rowid='post_id', tokenize='trigram'
      );
      CREATE TRIGGER IF NOT EXISTS posts_ai AFTER INSERT ON posts BEGIN
        INSERT INTO posts_fts(rowid, title, content, author_name)
        VALUES (new.post_id, new.title, new.content, new.author_name);
      END;
      CREATE TRIGGER IF NOT EXISTS posts_ad AFTER DELETE ON posts BEGIN
        INSERT INTO posts_fts(posts_fts, rowid, title, content, author_name)
        VALUES ('delete', old.post_id, old.title, old.content, old.author_name);
      END;
      CREATE TRIGGER IF NOT EXISTS posts_au AFTER UPDATE OF title, content, author_name ON posts BEGIN
        INSERT INTO posts_fts(posts_fts, rowid, title, content, author_name)
        VALUES ('delete', old.post_id, old.title, old.content, old.author_name);
        INSERT INTO posts_fts(rowid, title, content, author_name)
        VALUES (new.post_id, new.title, new.content, new.author_name);
      END;
    `);
    db.exec("INSERT INTO posts_fts(posts_fts) VALUES('rebuild')");
    db.prepare("INSERT INTO app_meta(key, value) VALUES('fts', 'trigram') ON CONFLICT(key) DO UPDATE SET value='trigram'").run();
  } catch {
    db.prepare("INSERT INTO app_meta(key, value) VALUES('fts', 'like') ON CONFLICT(key) DO UPDATE SET value='like'").run();
  }

}

export class ArchiveStore {
  constructor(databasePath) {
    const { db, databasePath: resolved } = openDatabase(databasePath);
    this.db = db;
    this.databasePath = resolved;
    // 行情可从排行重建，单独缓存，避免改动已有的评论档案和备份。
    db.prepare('ATTACH DATABASE ? AS market').run(resolved === ':memory:' ? ':memory:' : resolved + '.returns.local');
    db.exec(`CREATE TABLE IF NOT EXISTS market.annual_returns (
      code TEXT PRIMARY KEY, nav_date TEXT NOT NULL, return_pct REAL NOT NULL
    )`);
  }

  close() { this.db.close(); }
  now() { return new Date().toISOString(); }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  overview() {
    const scalar = (sql) => this.db.prepare(sql).get().n;
    const quality = qualityCounts(this.db);
    const lastRun = this.db.prepare('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 1').get();
    const activeRun = this.db.prepare("SELECT * FROM sync_runs WHERE status IN ('running','cancelling') ORDER BY id DESC LIMIT 1").get();
    let databaseBytes = 0;
    try { databaseBytes = statSync(this.databasePath).size; } catch { /* new database */ }
    return {
      funds: scalar('SELECT COUNT(*) AS n FROM funds WHERE eligible=1'),
      posts: scalar('SELECT COUNT(*) AS n FROM posts'),
      links: scalar('SELECT COUNT(*) AS n FROM fund_posts'),
      replies: scalar('SELECT COUNT(*) AS n FROM replies'),
      quality,
      detailedPosts: quality.ready,
      missingReportDates: scalar("SELECT COUNT(*) AS n FROM funds WHERE eligible=1 AND (date(scale_report_date) IS NULL OR date(scale_report_date)<>scale_report_date)"),
      completedFunds: scalar('SELECT COUNT(*) AS n FROM crawl_checkpoints WHERE backfill_complete=1'),
      fundsWithPosts: scalar('SELECT COUNT(DISTINCT fund_code) AS n FROM fund_posts'),
      latestPostAt: this.db.prepare('SELECT MAX(published_at) AS value FROM posts').get().value,
      lastRun,
      activeRun,
      databaseBytes,
      searchMode: this.db.prepare("SELECT value FROM app_meta WHERE key='fts'").get()?.value || 'like',
    };
  }

  saveFundReturns(rows) {
    const upsert = this.db.prepare(`
      INSERT INTO market.annual_returns(code, nav_date, return_pct) VALUES(?,?,?)
      ON CONFLICT(code) DO UPDATE SET nav_date=excluded.nav_date, return_pct=excluded.return_pct
      WHERE excluded.nav_date >= annual_returns.nav_date
    `);
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format();
    this.transaction(() => {
      for (const { FCODE, FSRQ, SYL_1N } of rows) {
        // SYL_1N 已经是百分数，SYL_JN 才是今年以来。
        if (!/^\d{6}$/.test(FCODE) || !/^\d{4}-\d{2}-\d{2}$/.test(FSRQ) || FSRQ > today ||
            !Number.isFinite(Date.parse(FSRQ)) || new Date(FSRQ).toISOString().slice(0, 10) !== FSRQ ||
            !/^[+-]?\d+(\.\d+)?$/.test(SYL_1N) || !Number.isFinite(Number(SYL_1N))) continue;
        upsert.run(FCODE, FSRQ, Number(SYL_1N));
      }
    });
  }

  listFunds({ query = '', page = 1, pageSize = 30, sort = 'scale', order = 'desc', posts = '' } = {}) {
    page = clampInt(page, 1, 100000, 1);
    pageSize = clampInt(pageSize, 10, 100, 30);
    const sortColumns = { scale: 'f.scale_yuan', annual: 'r.return_pct', comments: 'post_count', monthly: 'monthly_posts', recent: 'latest_post_at', name: 'f.name', code: 'f.code' };
    const sortColumn = sortColumns[sort] || sortColumns.scale;
    const direction = order === 'asc' ? 'ASC' : 'DESC';
    const conditions = ['f.eligible=1'];
    const params = [];
    if (query) {
      conditions.push('(f.code LIKE ? OR f.name LIKE ? OR f.company LIKE ?)');
      params.push(`%${query}%`, `%${query}%`, `%${query}%`);
    }
    if (posts === '1') conditions.push('EXISTS (SELECT 1 FROM fund_posts fp_has WHERE fp_has.fund_code=f.code)');
    const where = `WHERE ${conditions.join(' AND ')}`;
    const stats = `LEFT JOIN (
      SELECT fund_code, COUNT(*) AS post_count, MAX(published_at) AS latest_post_at,
        COUNT(post_month) AS dated_posts, COUNT(DISTINCT post_month) AS active_months
      FROM (
        SELECT fp.fund_code, p.published_at,
          CASE WHEN NOT (p.source_bar_code='jjdt' AND trim(p.title)='天天基金社区管理规则')
            THEN strftime('%Y-%m', p.published_at) END AS post_month
        FROM fund_posts fp JOIN posts p ON p.post_id=fp.post_id
      ) GROUP BY fund_code
    ) s ON s.fund_code=f.code`;
    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM funds f ${where}`).get(...params).n;
    const items = this.db.prepare(`
      SELECT f.*, COALESCE(s.post_count,0) AS post_count, s.latest_post_at,
        s.dated_posts, s.active_months, 1.0 * s.dated_posts / NULLIF(s.active_months, 0) AS monthly_posts,
        r.return_pct AS return_1y, r.nav_date AS return_1y_date,
        c.next_page, c.remote_count, c.backfill_complete, c.last_synced_at, c.last_error
      FROM funds f ${stats}
      LEFT JOIN market.annual_returns r ON r.code=f.code
      LEFT JOIN crawl_checkpoints c ON c.fund_code=f.code
      ${where}
      ORDER BY ${sortColumn} ${direction} NULLS LAST, f.code ASC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, (page - 1) * pageSize);
    return { items, total, page, pageSize };
  }

  getFund(code) {
    const fund = this.db.prepare(`
      SELECT f.*, COALESCE(s.post_count,0) AS post_count, s.latest_post_at,
        c.next_page, c.remote_count, c.oldest_seen_at, c.newest_seen_at,
        c.backfill_complete, c.last_synced_at, c.last_error
      FROM funds f
      LEFT JOIN (SELECT fp.fund_code, COUNT(*) AS post_count, MAX(p.published_at) AS latest_post_at
        FROM fund_posts fp JOIN posts p ON p.post_id=fp.post_id WHERE fp.fund_code=? GROUP BY fp.fund_code) s ON s.fund_code=f.code
      LEFT JOIN crawl_checkpoints c ON c.fund_code=f.code
      WHERE f.code=?
    `).get(code, code);
    return fund && { ...fund, quality: qualityCounts(this.db, code) };
  }

  replyCount(postId) {
    return this.db.prepare(`SELECT ${repliesSql} AS n FROM posts p WHERE p.post_id=?`).get(postId).n;
  }

  repairCandidates(fundCode, limit, from = '') {
    return repairCandidates(this.db, fundCode, limit, from);
  }

  listPosts({ fund = '', query = '', from = '', to = '', page = 1, pageSize = 30, sort = 'newest', content = 'all' } = {}) {
    page = clampInt(page, 1, 100000, 1);
    pageSize = clampInt(pageSize, 10, 100, 30);
    const conditions = [];
    const params = [];
    let joins = '';
    if (fund) {
      joins += ' JOIN fund_posts fp_filter ON fp_filter.post_id=p.post_id AND fp_filter.fund_code=? ';
      params.push(fund);
    }
    const useFts = query && [...query].length >= 3 && this.overviewSearchMode() === 'trigram';
    if (useFts) {
      joins += ' JOIN posts_fts ON posts_fts.rowid=p.post_id ';
      conditions.push('posts_fts MATCH ?');
      params.push(`"${query.replaceAll('"', '""')}"`);
    } else if (query) {
      conditions.push('(p.title LIKE ? OR p.content LIKE ? OR p.author_name LIKE ?)');
      const q = `%${query}%`;
      params.push(q, q, q);
    }
    if (from) { conditions.push('p.published_at >= ?'); params.push(`${from} 00:00:00`); }
    if (to) { conditions.push('p.published_at <= ?'); params.push(`${to} 23:59:59`); }
    if (content === 'mismatch') conditions.push(`p.reply_count <> ${repliesSql}`);
    if (content === 'repair') conditions.push(`(${qualitySql})<>'ready'`);
    if (['blocked', 'empty', 'pending', 'ready'].includes(content)) {
      conditions.push(`(${qualitySql})=?`);
      params.push(content);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderBy = sort === 'oldest' ? 'p.published_at ASC, p.post_id ASC' : sort === 'replies' ? 'p.reply_count DESC, p.published_at DESC' : 'p.published_at DESC, p.post_id DESC';
    const base = `FROM posts p ${joins} ${where}`;
    const total = this.db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...params).n;
    const items = this.db.prepare(`
      SELECT p.post_id,p.title,p.content,p.author_name,p.source_bar_code,p.source_bar_name,
        p.published_at,p.read_count,p.reply_count,p.source_url,p.detail_fetched_at, ${qualitySql} AS quality,
        (SELECT GROUP_CONCAT(f.code || ' ' || f.name, '、') FROM fund_posts fp JOIN funds f ON f.code=fp.fund_code WHERE fp.post_id=p.post_id) AS funds,
        (SELECT GROUP_CONCAT(fp.fund_code) FROM fund_posts fp WHERE fp.post_id=p.post_id) AS fund_codes
      ${base} ORDER BY ${orderBy} LIMIT ? OFFSET ?
    `).all(...params, pageSize, (page - 1) * pageSize);
    return { items, total, page, pageSize };
  }

  overviewSearchMode() {
    return this.db.prepare("SELECT value FROM app_meta WHERE key='fts'").get()?.value || 'like';
  }

  getPost(postId, replyPage = 1, replyPageSize = 50) {
    const post = this.db.prepare(`
      SELECT p.*, ${qualitySql} AS quality, (SELECT GROUP_CONCAT(f.code || ' ' || f.name, '、') FROM fund_posts fp JOIN funds f ON f.code=fp.fund_code WHERE fp.post_id=p.post_id) AS funds
      FROM posts p WHERE p.post_id=?
    `).get(postId);
    if (!post) return null;
    replyPage = clampInt(replyPage, 1, 100000, 1);
    replyPageSize = clampInt(replyPageSize, 10, 100, 50);
    const replyTotal = this.db.prepare('SELECT COUNT(*) AS n FROM replies WHERE post_id=?').get(postId).n;
    const replies = this.db.prepare('SELECT * FROM replies WHERE post_id=? ORDER BY published_at ASC, reply_id ASC LIMIT ? OFFSET ?')
      .all(postId, replyPageSize, (replyPage - 1) * replyPageSize);
    return { ...post, replies, replyTotal, replyPage, replyPageSize, validReplies: this.replyCount(postId) };
  }

  createRun(mode, scope, config) {
    const result = this.db.prepare(`INSERT INTO sync_runs(mode,scope,status,started_at,message,config_json,owner_pid)
      SELECT ?,?,'running',?,?,?,?
      WHERE NOT EXISTS (SELECT 1 FROM sync_runs WHERE status IN ('running','cancelling'))`)
      .run(mode, scope, this.now(), '正在准备任务…', JSON.stringify(config), process.pid);
    if (!result.changes) throw new Error('已有采集任务正在运行，请等待完成或先停止。');
    return Number(result.lastInsertRowid);
  }

  updateRun(id, fields) {
    const allowed = ['status','finished_at','total_funds','processed_funds','new_posts','new_links','new_replies','error_count','current_fund_code','current_page','message'];
    const entries = Object.entries(fields).filter(([key]) => allowed.includes(key));
    if (!entries.length) return;
    this.db.prepare(`UPDATE sync_runs SET ${entries.map(([key]) => `${key}=?`).join(',')} WHERE id=?`)
      .run(...entries.map(([, value]) => value), id);
  }

  listRuns(limit = 20) {
    return this.db.prepare(`SELECT r.*,
      (SELECT message FROM fetch_errors e WHERE e.run_id=r.id ORDER BY e.id DESC LIMIT 1) AS last_error
      FROM sync_runs r ORDER BY r.id DESC LIMIT ?`).all(clampInt(limit, 1, 100, 20));
  }

  recordError(runId, fundCode, url, status, message) {
    this.db.prepare('INSERT INTO fetch_errors(run_id,fund_code,url,status,message,created_at) VALUES(?,?,?,?,?,?)')
      .run(runId, fundCode || null, url || null, status || null, String(message).slice(0, 1000), this.now());
    this.db.prepare('UPDATE sync_runs SET error_count=error_count+1 WHERE id=?').run(runId);
  }

  getRun(id) { return this.db.prepare('SELECT * FROM sync_runs WHERE id=?').get(id); }

  getActiveRun() {
    return this.db.prepare("SELECT * FROM sync_runs WHERE status IN ('running','cancelling') ORDER BY id DESC LIMIT 1").get();
  }

  interruptRunningRuns({ exclusive = false } = {}) {
    // 云端每个数据卷只运行一个服务，容器重启时 PID 可能与上一次相同。
    const candidates = this.db.prepare("SELECT id,owner_pid FROM sync_runs WHERE status IN ('running','cancelling')").all();
    let changed = 0;
    const update = this.db.prepare("UPDATE sync_runs SET status='interrupted', finished_at=?, message='任务所属进程已结束，可从原断点继续。' WHERE id=?");
    for (const candidate of candidates) {
      if (exclusive || (candidate.owner_pid !== null && !pidIsRunning(candidate.owner_pid))) {
        changed += Number(update.run(this.now(), candidate.id).changes);
      }
    }
    return changed;
  }

  requestCancel(id) {
    this.db.prepare("UPDATE sync_runs SET status='cancelling', message='正在完成当前请求，随后安全停止…' WHERE id=? AND status='running'").run(id);
  }
}

function pidIsRunning(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}
