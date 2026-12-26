import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { ArchiveStore, qualitySql } from '../server/db.mjs';

const launcher = process.env.TABBIT_CLI || `${process.env.HOME}/.local/bin/tabbit-cli`;
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
};

const dbPath = option('db') || process.env.FUND_DB_PATH || 'data/fund-comments.sqlite';
const maxPosts = Math.max(1, Math.min(100000, Number(option('max-posts') || 100)));
const batchSize = Math.max(1, Math.min(100, Number(option('batch-size') || 50)));
const intervalMs = Math.max(0, Math.min(5000, Number(option('interval-ms') || 80)));
const from = option('from') || '';
const taskName = option('task') || 'b10-post-repair';

process.env.FUND_DB_GIT_SYNC = '0';

async function pageExtract({ items, intervalMs }) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const norm = value => String(value || '')
    .replace(/\r/g, '')
    .replace(/[\t  ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const isBlocked = value => /^(身份核实|安全验证|访问验证|请先登录|人机验证)$/.test(String(value || '').trim()) ||
    /身份核实|安全验证|访问验证|验证您的身份|请完成.{0,8}验证|访问过于频繁|访问受限|人机验证/.test(String(value || ''));

  function textOf(root) {
    if (!root) return '';
    const c = root.cloneNode(true);
    c.querySelectorAll('script,style,noscript,.zwli,.zwlitext').forEach(e => e.remove());
    c.querySelectorAll('br').forEach(e => e.replaceWith('\n'));
    c.querySelectorAll('p').forEach(e => e.appendChild(document.createTextNode('\n')));
    return norm(c.textContent);
  }

  function embedded(html) {
    const m = /var\s+post_article\s*=\s*/.exec(html);
    if (!m) return null;
    const start = html.indexOf('{', m.index + m[0].length);
    if (start < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') inStr = !inStr;
      if (inStr) continue;
      if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        try { const p = JSON.parse(html.slice(start, i + 1)); return p.post_id ? p : p.post; } catch { return null; }
      }
    }
    return null;
  }

  const out = [];
  for (const item of items) {
    await sleep(intervalMs);
    try {
      const r = await fetch(item.source_url, { credentials: 'include' });
      const html = await r.text();
      if (r.status === 429 || r.status === 401 || r.status === 403) {
        return { blocked: true, reason: 'HTTP ' + r.status, url: item.source_url, items: out };
      }
      const doc = new DOMParser().parseFromString(html, 'text/html');
      if (isBlocked(doc.title)) return { blocked: true, reason: '验证页标题 ' + doc.title, url: item.source_url, items: out };
      const tn = doc.querySelector('#zwconttbt');
      tn?.querySelectorAll('.zwtitlepdf').forEach(e => e.remove());
      let title = norm(tn?.textContent || '').replace(/\s+/g, ' ').trim();
      let content = textOf(doc.querySelector('#zwconbody'));
      const emb = !content || !title ? embedded(html) : null;
      if (!content && emb?.post_content) {
        const fd = new DOMParser().parseFromString('<div>' + emb.post_content + '</div>', 'text/html');
        content = textOf(fd.querySelector('div'));
      }
      if (!title && emb?.post_title) title = norm(emb.post_title).replace(/\s+/g, ' ');
      if (emb?.post_id && String(emb.post_id) !== String(item.post_id)) {
        out.push({ postId: item.post_id, url: item.source_url, error: '内嵌帖子编号不一致' });
        continue;
      }
      if (isBlocked(title) || isBlocked(content)) {
        return { blocked: true, reason: '正文或标题命中验证特征', url: item.source_url, items: out };
      }
      if (!content) {
        out.push({ postId: item.post_id, url: item.source_url, error: '正文为空或页面已删除（HTTP ' + r.status + '）' });
        continue;
      }
      out.push({ postId: item.post_id, title: title || '（无标题）', content });
    } catch (error) {
      out.push({ postId: item.post_id, url: item.source_url, error: String(error) });
    }
  }
  return { blocked: false, items: out };
}

function runBrowserBatch(items) {
  const program = `
    if (!new URL(page.url()).hostname.endsWith('guba.eastmoney.com')) {
      await page.goto('https://guba.eastmoney.com/news,of010626,1425077405.html', { waitUntil: 'domcontentloaded' });
    }
    return await page.evaluate(${pageExtract.toString()}, ${JSON.stringify({ items, intervalMs })});
  `;
  const stdout = execFileSync(launcher, ['nodejs', '--task', taskName, '--timeout-ms', '120000'], {
    input: program, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const jsonLine = stdout.split('\n').filter(line => line.startsWith('{')).pop();
  if (!jsonLine) throw new Error('Tabbit 未返回 JSON 结果');
  const parsed = JSON.parse(jsonLine);
  if (parsed.status !== 'succeeded') {
    throw new Error('Tabbit 执行失败：' + JSON.stringify(parsed).slice(0, 400));
  }
  const value = parsed.result?.path ? JSON.parse(readFileSync(parsed.result.path, 'utf8')) : parsed.result?.value;
  if (!value || !Array.isArray(value.items)) {
    throw new Error('Tabbit 返回结果格式异常：' + JSON.stringify(parsed.result).slice(0, 300));
  }
  return value;
}

const store = new ArchiveStore(dbPath);
const stale = store.interruptRunningRuns();
if (stale) console.log(`清理 ${stale} 个已结束进程遗留的运行标记`);
if (store.getActiveRun()) {
  store.close();
  throw new Error('数据库已有运行中的采集任务，请先停止。');
}
const runId = store.createRun('repair', 'tabbit', { via: 'tabbit', maxPosts, batchSize, intervalMs, from });
const db = store.db;
const attemptedIds = [];
let processed = 0, repaired = 0, failed = 0;
let finalStatus = 'completed';
let stopMessage = '';

store.updateRun(runId, { total_funds: maxPosts, message: 'Tabbit 补采准备中…' });

try {
  while (processed < maxPosts) {
    const limit = Math.min(batchSize, maxPosts - processed);
    const exclude = attemptedIds.length ? `AND p.post_id NOT IN (${attemptedIds.map(() => '?').join(',')})` : '';
    const candidates = db.prepare(`
      SELECT p.post_id, p.source_url
      FROM posts p JOIN fund_posts fp ON fp.post_id=p.post_id JOIN funds f ON f.code=fp.fund_code
      WHERE f.eligible=1 AND (${qualitySql}) <> 'ready' ${exclude}
      ${from ? 'AND p.published_at >= ?' : ''}
      GROUP BY p.post_id ORDER BY p.post_id DESC LIMIT ?
    `).all(...attemptedIds, ...(from ? [from + ' 00:00:00'] : []), limit);

    if (!candidates.length) {
      stopMessage = `无剩余候选帖子。累计处理 ${processed} 条，补入正文 ${repaired} 条，异常 ${failed} 条。`;
      finalStatus = failed > 0 ? 'partial' : 'completed';
      break;
    }

    for (const c of candidates) attemptedIds.push(c.post_id);
    const result = runBrowserBatch(candidates);
    const updatePost = db.prepare('UPDATE posts SET title=?, content=?, detail_fetched_at=?, last_fetched_at=? WHERE post_id=?');
    const now = store.now();
    store.transaction(() => {
      for (const item of result.items) {
        if (item.error) {
          failed += 1;
          store.recordError(runId, null, item.url, null, item.error);
        } else {
          updatePost.run(item.title, item.content, now, now, item.postId);
          repaired += 1;
        }
      }
    });
    processed += result.items.length;
    store.updateRun(runId, { processed_funds: processed, message: `Tabbit 补采中：已处理 ${processed} 条，成功补入正文 ${repaired} 条，异常 ${failed} 条。` });
    console.log(`[run ${runId}] processed=${processed} repaired=${repaired} failed=${failed}`);

    if (result.blocked) {
      finalStatus = 'paused';
      stopMessage = `源站要求验证，已暂停：${result.reason} ${result.url || ''}`;
      break;
    }
    if (result.items.length === 0) {
      stopMessage = '源站未返回可处理结果，提前停止。';
      finalStatus = 'partial';
      break;
    }
  }
  if (processed >= maxPosts && finalStatus === 'completed') {
    stopMessage = `达到本批上限 ${maxPosts} 条：成功补入正文 ${repaired} 条，异常 ${failed} 条。`;
    if (failed > 0) finalStatus = 'partial';
  }
} catch (error) {
  finalStatus = 'failed';
  stopMessage = error.message;
  console.error(error);
} finally {
  if (!stopMessage) stopMessage = `Tabbit 补采结束：处理 ${processed} 条，补入正文 ${repaired} 条，异常 ${failed} 条。`;
  store.updateRun(runId, { status: finalStatus, finished_at: store.now(), processed_funds: processed, message: stopMessage });
  const quality = db.prepare(`
    SELECT SUM(CASE WHEN length(trim(p.content)) > 0 AND trim(p.title) NOT IN ('身份核实','安全验证') THEN 1 ELSE 0 END) AS ready
    FROM posts p
  `).get();
  console.log(JSON.stringify({ runId, status: finalStatus, processed, repaired, failed, message: stopMessage, postsWithBody: quality.ready }, null, 2));
  store.close();
  try {
    execFileSync(launcher, ['finish', '--task', taskName], { encoding: 'utf8', stdio: 'ignore' });
  } catch { /* ignore finish errors */ }
}

if (finalStatus !== 'completed' && finalStatus !== 'partial') process.exitCode = 1;
