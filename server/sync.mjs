import {
  SourceError,
  fetchFundProfile,
  fetchFundRankPage,
  fetchPostDetail,
  fetchPostListPage,
  fundSourceUrl,
  postSourceUrl,
} from './sources.mjs';
import { syncDatabaseToGit } from './db-git-sync.mjs';

let activeSync = null;

export function getActiveSync() { return activeSync; }

export function cancelActiveSync(runId) {
  if (activeSync?.runId === Number(runId)) activeSync.cancelRequested = true;
}

export function startSync(store, config) {
  if (activeSync || store.getActiveRun()) throw new Error('已有采集任务正在运行，请等待完成或先停止。');
  const normalized = normalizeConfig(config);
  const runId = store.createRun(normalized.mode, normalized.fundCode || 'all', normalized);
  activeSync = { runId, cancelRequested: false };
  queueMicrotask(async () => {
    try {
      await executeSync(store, runId, normalized, activeSync);
    } finally {
      activeSync = null;
    }
  });
  return runId;
}

export async function executeSync(store, runId, rawConfig, state = { runId, cancelRequested: false }) {
  const config = normalizeConfig({ ...rawConfig, mode: store.getRun(runId)?.mode || rawConfig.mode });
  let status = 'completed';
  try {
    if (config.mode === 'funds' || config.refreshFunds) {
      await refreshFunds(store, runId, config, state);
    }
    if (config.mode !== 'funds') {
      await syncPosts(store, runId, config, state);
    }
    if (isCancelled(store, runId, state)) status = 'cancelled';
  } catch (error) {
    const cancelled = isCancelled(store, runId, state) || error.cancelled;
    status = cancelled ? 'cancelled' : error.rateLimited || [401, 403].includes(error.status) ? 'paused' : 'failed';
    if (!cancelled) {
      store.recordError(runId, config.fundCode, error.url, error.status, error.message);
      store.updateRun(runId, { message: `${error.message} 可从当前断点继续。` });
      console.error(`[sync ${runId}]`, error);
    }
  } finally {
    const run = store.getRun(runId);
    const message = status === 'cancelled'
      ? `已安全停止。新增 ${run.new_posts} 条主题、${run.new_replies} 条回复；下次从原断点继续。`
      : run?.message?.includes('断点继续')
        ? run.message
        : `任务完成。新增 ${run.new_posts} 条主题、${run.new_replies} 条回复，记录 ${run.error_count} 个错误。`;
    store.updateRun(runId, { status, finished_at: store.now(), current_fund_code: null, current_page: null, message });
    await syncDatabaseToGit(store.databasePath);
  }
  return store.getRun(runId);
}

async function refreshFunds(store, runId, config, state) {
  let total = 0;
  for (const direction of ['desc', 'asc']) {
    let page = 1;
    let done = false;
    while (!done) {
      throwIfCancelled(store, runId, state);
      const { items, total: remoteTotal } = await fetchFundRankPage(page, direction);
      total = Math.max(total, remoteTotal);
      const eligible = items.filter((item) => Number(item.ENDNAV) > 1_000_000_000);
      store.transaction(() => {
        const statement = store.db.prepare(`
          INSERT INTO funds(code,name,scale_yuan,source_url,rank_synced_at)
          VALUES(?,?,?,?,?)
          ON CONFLICT(code) DO UPDATE SET name=excluded.name,scale_yuan=excluded.scale_yuan,
            source_url=excluded.source_url,rank_synced_at=excluded.rank_synced_at,eligible=1
        `);
        for (const item of eligible) {
          statement.run(String(item.FCODE), String(item.SHORTNAME || item.FCODE), Number(item.ENDNAV), fundSourceUrl(String(item.FCODE)), store.now());
        }
      });
      const processed = store.db.prepare('SELECT COUNT(*) AS n FROM funds WHERE eligible=1').get().n;
      store.updateRun(runId, {
        total_funds: total,
        processed_funds: processed,
        current_page: page,
        message: `正在更新基金规模（${direction === 'desc' ? '倒序' : '正序'}补漏）：已去重保存 ${processed} / ${total} 只…`,
      });
      done = items.length === 0 || (total > 0 && page >= Math.ceil(total / 30));
      page += 1;
    }
  }

  const profileLimit = config.profileLimit;
  if (profileLimit > 0) {
    const cutoff = new Date(Date.now() - 7 * 86400_000).toISOString();
    const profiles = store.db.prepare(`SELECT code FROM funds
      WHERE eligible=1 AND (profile_synced_at IS NULL OR profile_synced_at < ?)
      ORDER BY (profile_synced_at IS NULL) DESC, scale_yuan DESC LIMIT ?`).all(cutoff, profileLimit);
    let index = 0;
    for (const { code } of profiles) {
      throwIfCancelled(store, runId, state);
      store.updateRun(runId, { current_fund_code: code, message: `正在补充基金档案：${index + 1} / ${profiles.length}…` });
      try {
        await updateFundProfile(store, code);
      } catch (error) {
        store.recordError(runId, code, error.url, error.status, error.message);
        if (shouldStop(error)) throw error;
      }
      index += 1;
    }
  }
}

async function updateFundProfile(store, code) {
  const { profile } = await fetchFundProfile(code);
  const scale = Number(profile.ENDNAV);
  if (!(scale > 1_000_000_000)) {
    store.db.prepare('UPDATE funds SET scale_yuan=?,scale_report_date=?,profile_synced_at=?,eligible=0 WHERE code=?')
      .run(scale || 0, nullable(profile.FEGMRQ), store.now(), code);
    return;
  }
  store.db.prepare(`UPDATE funds SET name=?,fund_type=?,scale_yuan=?,scale_report_date=?,company=?,manager=?,profile_synced_at=?,eligible=1 WHERE code=?`)
    .run(String(profile.SHORTNAME || code), nullable(profile.FTYPE), scale, nullable(profile.FEGMRQ), nullable(profile.JJGS), nullable(profile.JJJL), store.now(), code);
}

async function syncPosts(store, runId, config, state) {
  const funds = config.fundCode
    ? store.db.prepare('SELECT * FROM funds WHERE code=?').all(config.fundCode)
    : store.db.prepare('SELECT * FROM funds WHERE eligible=1 ORDER BY scale_yuan DESC LIMIT ? OFFSET ?').all(config.maxFunds, config.fundOffset);
  if (config.fundCode && !funds.length) throw new Error('未找到该基金，请先更新基金名单。');
  store.updateRun(runId, { total_funds: funds.length, processed_funds: 0, message: `准备采集 ${funds.length} 只基金…` });
  let processedFunds = 0;
  for (const fund of funds) {
    throwIfCancelled(store, runId, state);
    store.updateRun(runId, {
      processed_funds: processedFunds,
      current_fund_code: fund.code,
      current_page: null,
      message: `正在处理 ${fund.name}（${fund.code}）…`,
    });
    try {
      if (config.mode === 'backfill') await backfillFund(store, runId, fund, config, state);
      else await latestFund(store, runId, fund, config, state);
      store.db.prepare('UPDATE crawl_checkpoints SET last_synced_at=?,last_error=NULL WHERE fund_code=?').run(store.now(), fund.code);
    } catch (error) {
      if (error.cancelled) throw error;
      store.recordError(runId, fund.code, error.url, error.status, error.message);
      store.db.prepare(`INSERT INTO crawl_checkpoints(fund_code,last_error) VALUES(?,?)
        ON CONFLICT(fund_code) DO UPDATE SET last_error=excluded.last_error`).run(fund.code, error.message);
      if (shouldStop(error)) throw error;
    }
    processedFunds += 1;
    store.updateRun(runId, { processed_funds: processedFunds });
  }
  store.updateRun(runId, { message: `已处理 ${processedFunds} / ${funds.length} 只基金。` });
}

async function latestFund(store, runId, fund, config, state) {
  const hadCheckpoint = Boolean(store.db.prepare('SELECT fund_code FROM crawl_checkpoints WHERE fund_code=?').get(fund.code));
  for (let page = 1; page <= config.maxPages; page += 1) {
    throwIfCancelled(store, runId, state);
    store.updateRun(runId, { current_page: page, message: `${fund.name}：追加最新，第 ${page} 页…` });
    const list = await fetchPostListPage(fund.code, page);
    if (!list.items.length) break;
    const result = savePostPage(store, runId, fund.code, list.items);
    if (config.fetchDetails) await fetchDetailsForPage(store, runId, list.items, state);
    updateListCheckpoint(store, fund.code, list.total, false);
    if (hadCheckpoint && result.newLinks === 0) break;
    if (!hadCheckpoint) break;
  }
}

async function backfillFund(store, runId, fund, config, state) {
  const checkpoint = store.db.prepare('SELECT * FROM crawl_checkpoints WHERE fund_code=?').get(fund.code);
  if (checkpoint?.backfill_complete) return;
  let page = Math.max(1, checkpoint?.next_page || 1);
  const lastPage = page + config.maxPages - 1;
  for (; page <= lastPage; page += 1) {
    throwIfCancelled(store, runId, state);
    store.updateRun(runId, { current_page: page, message: `${fund.name}：续传历史，第 ${page} 页…` });
    const list = await fetchPostListPage(fund.code, page);
    if (!list.items.length) {
      store.db.prepare(`INSERT INTO crawl_checkpoints(fund_code,next_page,remote_count,backfill_complete)
        VALUES(?,?,?,1) ON CONFLICT(fund_code) DO UPDATE SET next_page=excluded.next_page,
        remote_count=excluded.remote_count,backfill_complete=1`).run(fund.code, page, list.total);
      break;
    }
    savePostPage(store, runId, fund.code, list.items);
    if (config.fetchDetails) await fetchDetailsForPage(store, runId, list.items, state);
    updateListCheckpoint(store, fund.code, list.total, true, page + 1);
  }
}

function savePostPage(store, runId, fundCode, items) {
  return store.transaction(() => {
    const now = store.now();
    let newPosts = 0;
    let newLinks = 0;
    for (const item of items) {
      const postId = Number(item.post_id);
      if (!postId) continue;
      const barCode = String(item.stockbar_code || `of${fundCode}`);
      const sourceUrl = postSourceUrl(barCode, postId);
      const exists = store.db.prepare('SELECT post_id FROM posts WHERE post_id=?').get(postId);
      if (!exists) newPosts += 1;
      store.db.prepare(`
        INSERT INTO posts(post_id,title,author_name,source_bar_code,source_bar_name,published_at,last_source_at,
          read_count,reply_count,source_url,first_fetched_at,last_fetched_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(post_id) DO UPDATE SET title=excluded.title,author_name=excluded.author_name,
          source_bar_code=excluded.source_bar_code,source_bar_name=excluded.source_bar_name,
          last_source_at=excluded.last_source_at,read_count=excluded.read_count,reply_count=excluded.reply_count,
          source_url=excluded.source_url,last_fetched_at=excluded.last_fetched_at
      `).run(
        postId, String(item.post_title || '（无标题）'), String(item.user_nickname || ''), barCode,
        String(item.stockbar_name || ''), String(item.post_publish_time || item.post_display_time || ''),
        nullable(item.post_last_time), Number(item.post_click_count || 0), Number(item.post_comment_count || 0),
        sourceUrl, now, now,
      );
      const link = store.db.prepare('INSERT OR IGNORE INTO fund_posts(fund_code,post_id,first_seen_at,last_seen_at) VALUES(?,?,?,?)')
        .run(fundCode, postId, now, now);
      newLinks += Number(link.changes);
      store.db.prepare('UPDATE fund_posts SET last_seen_at=? WHERE fund_code=? AND post_id=?').run(now, fundCode, postId);
    }
    store.db.prepare('UPDATE sync_runs SET new_posts=new_posts+?,new_links=new_links+? WHERE id=?').run(newPosts, newLinks, runId);
    return { newPosts, newLinks };
  });
}

async function fetchDetailsForPage(store, runId, items, state) {
  for (const item of items) {
    throwIfCancelled(store, runId, state);
    const postId = Number(item.post_id);
    const post = store.db.prepare('SELECT source_url,reply_count,detail_fetched_at FROM posts WHERE post_id=?').get(postId);
    if (!post) continue;
    try {
      await fetchAndStoreDetail(store, runId, postId);
    } catch (error) {
      store.recordError(runId, null, error.url || post.source_url, error.status, error.message);
      if (shouldStop(error)) throw error;
    }
  }
}

export async function refreshPostDetail(store, postId) {
  const post = store.db.prepare('SELECT post_id FROM posts WHERE post_id=?').get(postId);
  if (!post) throw new Error('评论不存在。');
  const runId = null;
  const result = await fetchAndStoreDetail(store, runId, postId);
  await syncDatabaseToGit(store.databasePath);
  return result;
}

async function fetchAndStoreDetail(store, runId, postId) {
  const post = store.db.prepare('SELECT * FROM posts WHERE post_id=?').get(postId);
  const detail = await fetchPostDetail({ sourceUrl: post.source_url, replyCount: post.reply_count });
  let newReplies = 0;
  store.transaction(() => {
    const now = store.now();
    store.db.prepare(`UPDATE posts SET title=?,content=?,reply_count=?,detail_fetched_at=?,last_fetched_at=? WHERE post_id=?`)
      .run(detail.title || post.title, detail.content, Math.max(post.reply_count, detail.replyCount), now, now, postId);
    for (const reply of detail.replies) {
      const exists = store.db.prepare('SELECT reply_id FROM replies WHERE reply_id=?').get(reply.replyId);
      if (!exists) newReplies += 1;
      store.db.prepare(`INSERT INTO replies(reply_id,post_id,author_name,content,published_at,source_url,fetched_at)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(reply_id) DO UPDATE SET author_name=excluded.author_name,content=excluded.content,
          published_at=excluded.published_at,source_url=excluded.source_url,fetched_at=excluded.fetched_at`)
        .run(reply.replyId, postId, reply.authorName, reply.content, reply.publishedAt, reply.sourceUrl, now);
    }
    if (runId) store.db.prepare('UPDATE sync_runs SET new_replies=new_replies+? WHERE id=?').run(newReplies, runId);
  });
  return { newReplies, replies: detail.replies.length, contentLength: detail.content.length };
}

function updateListCheckpoint(store, fundCode, remoteCount, backfill, nextPage = null) {
  const range = store.db.prepare(`SELECT MIN(p.published_at) AS oldest,MAX(p.published_at) AS newest
    FROM fund_posts fp JOIN posts p ON p.post_id=fp.post_id WHERE fp.fund_code=?`).get(fundCode);
  store.db.prepare(`
    INSERT INTO crawl_checkpoints(fund_code,next_page,remote_count,oldest_seen_at,newest_seen_at,last_synced_at)
    VALUES(?,?,?,?,?,?)
    ON CONFLICT(fund_code) DO UPDATE SET remote_count=excluded.remote_count,
      oldest_seen_at=excluded.oldest_seen_at,newest_seen_at=excluded.newest_seen_at,last_synced_at=excluded.last_synced_at
      ${backfill ? ',next_page=excluded.next_page,backfill_complete=0' : ''}
  `).run(fundCode, nextPage || 1, remoteCount, range.oldest, range.newest, store.now());
}

function normalizeConfig(config = {}) {
  const mode = ['latest', 'backfill', 'funds'].includes(config.mode) ? config.mode : 'latest';
  return {
    mode,
    fundCode: /^[0-9]{6}$/.test(config.fundCode || '') ? config.fundCode : '',
    refreshFunds: Boolean(config.refreshFunds),
    fetchDetails: config.fetchDetails !== false,
    maxPages: intInRange(config.maxPages, 1, mode === 'backfill' ? 100 : 20, mode === 'backfill' ? 5 : 3),
    maxFunds: intInRange(config.maxFunds, 1, 100000, 100000),
    fundOffset: intInRange(config.fundOffset, 0, 100000, 0),
    profileLimit: intInRange(config.profileLimit, 0, 100000, mode === 'funds' ? 100000 : 100),
  };
}

function intInRange(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function nullable(value) { return value && value !== '--' ? String(value) : null; }
function shouldStop(error) { return error instanceof SourceError && (error.rateLimited || [401, 403].includes(error.status)); }
function isCancelled(store, runId, state) {
  return Boolean(state.cancelRequested || store.getRun(runId)?.status === 'cancelling');
}
function throwIfCancelled(store, runId, state) {
  if (isCancelled(store, runId, state)) {
    const error = new Error('用户停止任务。');
    error.cancelled = true;
    throw error;
  }
}
