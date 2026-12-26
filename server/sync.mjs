import {
  SourceError,
  fetchCatalog,
  fetchFundDirectory,
  requireCommentSource,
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
  if (normalized.mode !== 'funds') requireCommentSource();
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
  if (state.scheduled) {
    state.requestOptions = {
      scheduled: true,
      interval: state.interval,
      check() {
        throwIfCancelled(store, runId, state);
        state.checkWindow();
      },
    };
  }
  let status = 'completed';
  let problem = '';
  try {
    if (config.mode !== 'funds') requireCommentSource();
    if (config.mode === 'funds' || config.refreshFunds) await refreshFunds(store, runId, config, state);
    if (config.mode === 'repair') await repairPosts(store, runId, config, state);
    else if (config.mode !== 'funds') await syncPosts(store, runId, config, state);
    if (isCancelled(store, runId, state)) status = 'cancelled';
    else if (store.getRun(runId).error_count) status = 'partial';
  } catch (error) {
    const cancelled = isCancelled(store, runId, state) || error.cancelled;
    status = cancelled ? 'cancelled' : error.windowExpired ? 'partial' : shouldStop(error) ? 'paused' : 'failed';
    if (!cancelled) {
      const fund = store.getRun(runId).current_fund_code || config.fundCode;
      store.recordError(runId, fund, error.url, error.status, error.message);
      problem = error.message;
    }
  } finally {
    const run = store.getRun(runId);
    const message = status === 'cancelled' ? '已安全停止，可继续未完成的任务。'
      : problem || (run.message || '') + (run.error_count ? ` 仍有 ${run.error_count} 项异常，请核查或补采。` : '');
    store.updateRun(runId, { status, finished_at: store.now(), current_fund_code: null, current_page: null,
      message: state.scheduled ? '定时任务 · ' + message : message });
    if (!state.scheduled && (config.mode !== 'repair' || process.env.FUND_DB_GIT_SYNC === '1')) {
      await syncDatabaseToGit(store.databasePath);
    }
  }
  return store.getRun(runId);
}

const threshold = 1_000_000_000;

function saveProfile(store, code, profile) {
  const scale = Number(profile?.ENDNAV);
  const date = String(profile?.FEGMRQ || '').split(/[ T]/)[0];
  if (!/^\d{6}$/.test(code) || profile?.FCODE !== code || typeof profile.SHORTNAME !== 'string' || !profile.SHORTNAME.trim() ||
      !/^\d+(\.\d+)?$/.test(String(profile.ENDNAV)) || !Number.isFinite(scale) || scale <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date || date > store.now().slice(0, 10)) {
    throw new SourceError('档案的代码、名称、规模或报告期无效，保留原有档案。', { url: fundSourceUrl(code) });
  }
  const now = store.now();
  const { changes } = store.db.prepare(`
    INSERT INTO funds(code,name,fund_type,scale_yuan,scale_report_date,company,manager,source_url,rank_synced_at,profile_synced_at,eligible)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(code) DO UPDATE SET
      name=excluded.name, fund_type=coalesce(excluded.fund_type,funds.fund_type),
      scale_yuan=excluded.scale_yuan, scale_report_date=excluded.scale_report_date,
      company=coalesce(excluded.company,funds.company), manager=coalesce(excluded.manager,funds.manager),
      profile_synced_at=excluded.profile_synced_at, eligible=excluded.eligible
    WHERE funds.scale_report_date IS NULL OR funds.scale_report_date<=excluded.scale_report_date
  `).run(code, profile.SHORTNAME, nullable(profile.FTYPE), scale, date, nullable(profile.JJGS), nullable(profile.JJJL),
    fundSourceUrl(code), now, now, Number(scale > threshold));
  if (!changes) throw new SourceError('报告期早于本地档案，保留较新记录。', { url: fundSourceUrl(code) });
}

async function refreshFunds(store, runId, config, state) {
  const offline = Boolean(process.env.FUND_SOURCE_DIR);
  const profiles = new Map();
  let codes;
  if (offline) {
    for (const profile of await fetchCatalog()) {
      const code = profile?.FCODE;
      if (!/^\d{6}$/.test(code) || profiles.has(code)) throw new SourceError('基金档案存在无效或重复代码。');
      profiles.set(code, profile);
    }
    codes = [...profiles.keys()];
    store.saveFundReturns(profiles.values());
  } else {
    const ranked = new Map();
    const seenCodes = new Set();
    let expected;
    for (const direction of ['desc', 'asc']) {
      for (let page = 1; ; page++) {
        throwIfCancelled(store, runId, state);
        const { items, total } = await fetchFundRankPage(page, direction);
        if (!Number.isSafeInteger(total) || total <= 0) throw new SourceError('基金排行缺少有效总数。');
        expected ??= total;
        if (total !== expected) throw new SourceError('基金排行总数在读取期间发生变化，请重新更新名单。');
        for (const item of items) {
          if (!/^\d{6}$/.test(item.FCODE)) continue;
          seenCodes.add(item.FCODE);
          if (Number.isFinite(Number(item.ENDNAV)) && Number(item.ENDNAV) > threshold) {
            ranked.set(item.FCODE, item);
          }
        }
        store.updateRun(runId, { current_page: page, message: `正在核对规模排行，已识别 ${ranked.size} 个候选代码…` });
        // 排行深分页可能返回空页，从规模两端向中间读取，重叠份额按代码去重。
        if (!items.length || seenCodes.size >= total || page * 30 >= (direction === 'desc' ? total / 2 : total)) break;
      }
    }
    if (seenCodes.size !== expected) throw new SourceError(`基金排行仅核对到 ${seenCodes.size} / ${expected} 个代码，保留原有数据。`);
    store.saveFundReturns(ranked.values());
    if (config.profileLimit === 0) {
      // 兼容明确指定的仅排行模式，不能把新规模套用到旧报告期上。
      const save = store.db.prepare(`INSERT INTO funds(code,name,scale_yuan,source_url,rank_synced_at)
        VALUES(?,?,?,?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name,
        scale_yuan=excluded.scale_yuan,rank_synced_at=excluded.rank_synced_at
        WHERE funds.scale_report_date IS NULL`);
      store.transaction(() => {
        for (const [code, item] of ranked) save.run(code, item.SHORTNAME || code, Number(item.ENDNAV), fundSourceUrl(code), store.now());
      });
      store.updateRun(runId, { total_funds: ranked.size, processed_funds: ranked.size, message: '仅同步规模排行，未核验全市场名单和报告期。' });
      return;
    }
    const directory = await fetchFundDirectory();
    const cutoff = new Date(Date.now() - 7 * 86400_000).toISOString();
    const existing = store.db.prepare('SELECT code,scale_report_date,profile_synced_at FROM funds').all();
    const recent = new Set(existing.filter(f => f.scale_report_date && f.profile_synced_at >= cutoff).map(f => f.code));
    // 包含已退出排行的旧代码，仅以新档案的真实规模决定是否退出。
    codes = [...new Set([...ranked.keys(), ...directory, ...existing.map(f => f.code)])].filter(code => !recent.has(code));
    // 小批次反复执行时，暂时缺失档案的代码不能一直占用第一批。
    const failed = new Set(store.db.prepare('SELECT DISTINCT fund_code FROM fetch_errors e JOIN sync_runs s ON s.id=e.run_id WHERE s.mode=? AND e.created_at>=?').all('funds',cutoff).map(row => row.fund_code));
    codes.sort((a,b) => Number(failed.has(a)) - Number(failed.has(b)));
  }

  const batch = codes.slice(0, config.profileLimit);
  store.updateRun(runId, { total_funds: batch.length, processed_funds: 0, current_page: null });
  let done = 0;
  for (const code of batch) {
    throwIfCancelled(store, runId, state);
    store.updateRun(runId, { current_fund_code: code, message: `核验基金档案 ${code}，已处理 ${done} / ${batch.length}…` });
    try {
      const profile = offline ? profiles.get(code) : (await fetchFundProfile(code)).profile;
      saveProfile(store, code, profile);
    } catch (error) {
      if (shouldStop(error) || !(error instanceof SourceError)) throw error;
      store.recordError(runId, code, error.url, error.status, error.message);
    }
    store.updateRun(runId, { processed_funds: ++done });
  }
  store.updateRun(runId, { message: `本批处理 ${done} 份档案，另有 ${codes.length - done} 个候选代码未核验。` });
}

async function syncPosts(store, runId, config, state) {
  const funds = state.funds ?? (config.fundCode
    ? store.db.prepare('SELECT * FROM funds WHERE code=?').all(config.fundCode)
    : store.db.prepare('SELECT * FROM funds WHERE eligible=1 ORDER BY scale_yuan DESC LIMIT ? OFFSET ?').all(config.maxFunds, config.fundOffset));
  if (config.fundCode && !funds.length) throw new Error('未找到该基金，请先更新基金名单。');
  store.updateRun(runId, { total_funds: funds.length, processed_funds: 0, message: `准备采集 ${funds.length} 只基金…` });
  let processedFunds = 0;
  state.attempted = new Set();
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
      if (!(error instanceof SourceError)) throw error;
      store.db.prepare(`INSERT INTO crawl_checkpoints(fund_code,last_error) VALUES(?,?)
        ON CONFLICT(fund_code) DO UPDATE SET last_error=excluded.last_error`).run(fund.code, error.message);
      if (shouldStop(error)) throw error;
      store.recordError(runId, fund.code, error.url, error.status, error.message);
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
    const list = await fetchPostListPage(fund.code, page, state.requestOptions);
    throwIfCancelled(store, runId, state);
    if (!list.items.length) {
      if (list.total > (page - 1) * 30) throw new SourceError('列表提前返回空页，保留断点。', { url: list.url });
      break;
    }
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
  const pageKey = 'backfill-page:' + fund.code;
  let previous = store.db.prepare('SELECT value FROM app_meta WHERE key=?').get(pageKey)?.value;
  for (; page <= lastPage; page += 1) {
    throwIfCancelled(store, runId, state);
    store.updateRun(runId, { current_page: page, message: `${fund.name}：续传历史，第 ${page} 页…` });
    const list = await fetchPostListPage(fund.code, page, state.requestOptions);
    throwIfCancelled(store, runId, state);
    if (!list.items.length) {
      const saved = store.db.prepare('SELECT COUNT(*) AS n FROM fund_posts WHERE fund_code=?').get(fund.code).n;
      if (list.total > (page - 1) * 30 || saved < list.total || (list.total === 0 && saved > 0)) {
        throw new SourceError('列表提前返回空页或数量不足，暂不能确认末页。', { url: list.url });
      }
      store.db.prepare(`INSERT INTO crawl_checkpoints(fund_code,next_page,remote_count,backfill_complete)
        VALUES(?,?,?,1) ON CONFLICT(fund_code) DO UPDATE SET next_page=excluded.next_page,
        remote_count=excluded.remote_count,backfill_complete=1`).run(fund.code, page, list.total);
      break;
    }
    const ids = [...new Set(list.items.map(row => Number(row.post_id)))].sort((a,b) => a-b).join(',');
    if (previous === (page - 1) + ':' + ids) {
      throw new SourceError('源站连续两页返回相同主题，已暂停并保留当前页。', { url: list.url, pause: true });
    }
    savePostPage(store, runId, fund.code, list.items);
    if (config.fetchDetails) await fetchDetailsForPage(store, runId, list.items, state);
    previous = page + ':' + ids;
    store.transaction(() => {
      updateListCheckpoint(store, fund.code, list.total, true, page + 1);
      store.db.prepare('INSERT INTO app_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(pageKey, previous);
    });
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
        ON CONFLICT(post_id) DO UPDATE SET
          title=CASE WHEN length(trim(posts.content))>0 OR excluded.title='（无标题）' THEN posts.title ELSE excluded.title END,
          author_name=coalesce(nullif(excluded.author_name,''),posts.author_name),
          source_bar_code=excluded.source_bar_code,source_bar_name=excluded.source_bar_name,
          last_source_at=excluded.last_source_at,read_count=excluded.read_count,reply_count=max(posts.reply_count,excluded.reply_count),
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

async function processDetail(store, runId, post, state) {
  const code = post.fund_code || store.getRun(runId).current_fund_code;
  try {
    await fetchAndStoreDetail(store, post.post_id, state);
    return true;
  } catch (error) {
    if (shouldStop(error) || !(error instanceof SourceError)) throw error;
    store.recordError(runId, code, post.source_url, error.status, error.message);
    return false;
  }
}

async function repairPosts(store, runId, config, state) {
  const batch = store.repairCandidates(config.fundCode, config.maxPosts, config.from);
  let complete = 0;
  let processed = 0;
  store.updateRun(runId, { total_funds: batch.length, processed_funds: 0 });
  for (const post of batch) {
    throwIfCancelled(store, runId, state);
    store.updateRun(runId, { current_fund_code: post.fund_code, message: `补采主题 ${post.post_id}，已处理 ${processed} / ${batch.length} 条…` });
    if (await processDetail(store, runId, post, state)) complete++;
    store.updateRun(runId, { processed_funds: ++processed });
  }
  store.updateRun(runId, { message: `已补齐 ${complete} / ${processed} 条主题，保留历史翻页断点。` });
}

async function fetchDetailsForPage(store, runId, items, state) {
  for (const item of items) {
    throwIfCancelled(store, runId, state);
    const postId = Number(item.post_id);
    if (state.attempted.has(postId)) continue;
    state.attempted.add(postId);
    const post = store.db.prepare('SELECT post_id,source_url FROM posts WHERE post_id=?').get(postId);
    await processDetail(store, runId, post, state);
  }
}

export async function refreshPostDetail(store, postId) {
  if (activeSync || store.getActiveRun()) throw new Error('已有采集任务正在运行，请稍后再更新详情。');
  requireCommentSource();
  const post = store.db.prepare('SELECT post_id FROM posts WHERE post_id=?').get(postId);
  if (!post) throw new Error('评论不存在。');
  const runId = store.createRun('repair', '原帖 #' + postId, { postId });
  activeSync = { runId, cancelRequested: false };
  store.updateRun(runId, { total_funds: 1, message: '正在更新原帖正文…' });
  try {
    const result = await fetchAndStoreDetail(store, postId, activeSync);
    store.updateRun(runId, { status: 'completed', finished_at: store.now(), processed_funds: 1, message: '原帖正文已更新。' });
    await syncDatabaseToGit(store.databasePath);
    return result;
  } catch (error) {
    const status = shouldStop(error) ? 'paused' : error.cancelled ? 'cancelled' : 'failed';
    if (!error.cancelled) store.recordError(runId, null, error.url, error.status, error.message);
    store.updateRun(runId, { status, finished_at: store.now(), message: error.message });
    throw error;
  } finally {
    activeSync = null;
  }
}

async function fetchAndStoreDetail(store, postId, state) {
  const post = store.db.prepare('SELECT title,source_url FROM posts WHERE post_id=?').get(postId);
  const detail = await fetchPostDetail({ sourceUrl: post.source_url, postId }, state?.requestOptions);
  if (state) throwIfCancelled(store, state.runId, state);
  if (!detail.content?.trim()) throw new SourceError('详情缺少正文，保留原有记录。', { url: post.source_url });
  const now = store.now();
  const title = detail.title || (/^(身份核实|安全验证|访问验证|请先登录|人机验证)$/.test(post.title.trim()) ? '（无标题）' : post.title);
  store.db.prepare(`UPDATE posts SET title=?,content=?,detail_fetched_at=?,last_fetched_at=? WHERE post_id=?`)
    .run(title, detail.content, now, now, postId);
  return { newReplies: 0, complete: true, contentLength: detail.content.length };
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

export function normalizeConfig(config = {}) {
  const mode = config.mode || 'latest';
  if (!['latest', 'backfill', 'funds', 'repair'].includes(mode)) throw new Error('采集模式无效。');
  if (config.from !== undefined && (mode !== 'repair' || typeof config.from !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(config.from) || !Number.isFinite(Date.parse(config.from)) ||
      new Date(config.from).toISOString().slice(0, 10) !== config.from)) {
    throw new Error('起始日只用于补采原帖，请填写有效日期 YYYY-MM-DD。');
  }
  if (config.fundCode && (typeof config.fundCode !== 'string' || !/^\d{6}$/.test(config.fundCode))) throw new Error('基金代码必须为六位数字。');
  if (mode === 'repair' && config.maxPosts != null && (!Number.isInteger(Number(config.maxPosts)) || Number(config.maxPosts) < 1 || Number(config.maxPosts) > 500)) {
    throw new Error('单次补采上限应为 1 到 500 条。');
  }
  return {
    mode,
    from: config.from,
    fundCode: /^[0-9]{6}$/.test(config.fundCode || '') ? config.fundCode : '',
    refreshFunds: mode !== 'repair' && Boolean(config.refreshFunds),
    maxPosts: intInRange(config.maxPosts, 1, 500, 50),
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
function shouldStop(error) { return error instanceof SourceError && error.pause; }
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
