import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';

const FUND_API = 'https://fundmobapi.eastmoney.com/FundMNewApi';
const GUBA_API = 'https://gbapi.eastmoney.com/webarticlelist/api/Article/Articlelist';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 FundCommentArchive/1.0';
let nextRequestAt = 0;

export class SourceError extends Error {
  constructor(message, { status = 0, url = '', rateLimited = false, pause = false } = {}) {
    super(message);
    this.name = 'SourceError';
    this.status = status;
    this.url = url;
    this.rateLimited = rateLimited;
    this.pause = pause || rateLimited || [401, 403, 429].includes(status);
  }
}

function blocked(url) {
  return new SourceError('源站要求身份核实或限制了访问，已暂停。未将验证页作为正文保存。', { url, pause: true });
}

const challenge = /身份核实|安全验证|访问验证|验证您的身份|请完成.{0,8}验证|访问过于频繁|访问受限|人机验证|登录后.{0,5}查看|请先登[录陆]|验证码|captcha|access denied/i;

function checkResponse(text, url, responseUrl) {
  if (responseUrl && /\/(?:captcha|verify|login|challenge)(?:[./?]|$)|^https?:\/\/passport\d*\./i.test(responseUrl)) throw blocked(url);
  if (!text.trimStart().startsWith('<')) return;
  const title = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
  if (challenge.test(title) || (!text.includes('zwconbody') && challenge.test(text.slice(0, 5000)))) throw blocked(url);
}

// 授权导出目录完全离线，缺少文件时不向外部接口回退。
async function sourceFile(name) {
  const file = path.join(process.env.FUND_SOURCE_DIR, name);
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new SourceError('无法读取授权数据文件 ' + name + (error.code === 'ENOENT' ? '（文件缺失）' : '（请检查格式和权限）'), { url: name });
  }
}

export function commentSource() {
  if (process.env.FUND_SOURCE_DIR) return 'offline';
  return process.env.FUND_GUBA_AUTHORIZED === '1' ? 'online' : 'unconfigured';
}

export function requireCommentSource() {
  if (commentSource() === 'unconfigured') {
    throw new SourceError('尚未配置获授权的评论数据源。可使用授权导出目录，本次未请求源站。', { pause: true });
  }
}

async function wait(milliseconds) {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function request(url, { timeout = 20000, interval = 350, scheduled = false, check } = {}) {
  const now = Date.now();
  if (nextRequestAt > now) await wait(nextRequestAt - now);
  check?.();
  nextRequestAt = Math.max(Date.now(), nextRequestAt) + interval;

  // 定时批次的上限按真实请求计，每项只请求一次。
  const attempts = scheduled ? 1 : 3;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json,text/html;q=0.9,*/*;q=0.8',
          Referer: url.includes('guba') || url.includes('gbapi') ? 'https://guba.eastmoney.com/' : 'https://fund.eastmoney.com/',
        },
        signal: controller.signal,
        redirect: scheduled ? 'manual' : 'follow',
      });
      if (response.status >= 300 && response.status < 400) {
        throw new SourceError('源站要求重定向，已暂停，请核对来源。', { url, status: response.status, pause: true });
      }
      if (response.status === 429) {
        throw new SourceError('源站返回 429 限流，任务已停止；请稍后再从断点继续。', { status: 429, url, rateLimited: true });
      }
      if ([401, 403].includes(response.status)) {
        throw new SourceError(`源站返回 ${response.status} 访问限制，未尝试绕过。`, { status: response.status, url });
      }
      if (response.status >= 500 && attempt + 1 < attempts) {
        await wait(1000 * (attempt + 1));
        continue;
      }
      if (!response.ok) {
        throw new SourceError(`请求失败：HTTP ${response.status}`, { status: response.status, url, pause: scheduled && response.status >= 500 });
      }
      const text = await response.text();
      checkResponse(text, url, response.url);
      return text;
    } catch (error) {
      if (error instanceof SourceError) throw error;
      if (attempt + 1 < attempts) {
        await wait(1000 * (attempt + 1));
        continue;
      }
      throw new SourceError(error.name === 'AbortError' ? '请求超时，请稍后重试。' : `网络请求失败：${error.message}`, { url, pause: scheduled });
    } finally {
      clearTimeout(timer);
    }
  }
  throw new SourceError('请求失败。', { url });
}

async function requestJson(url, options) {
  const text = await request(url, options);
  if (challenge.test(text.slice(0, 500)) && !/^[{\[]/.test(text.trimStart())) throw blocked(url);
  try {
    const data = JSON.parse(text);
    if (challenge.test(String(data?.me || data?.ErrMsg || data?.message || ''))) throw blocked(url);
    return data;
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError('源站返回了无法解析的数据，任务已保留断点。', { url, pause: true });
  }
}

export function fundSourceUrl(code) {
  return `https://fund.eastmoney.com/${code}.html`;
}

export function fundBarUrl(code) {
  return `https://guba.eastmoney.com/list,of${code}.html`;
}

export function postSourceUrl(barCode, postId) {
  return `https://guba.eastmoney.com/news,${barCode},${postId}.html`;
}

export async function fetchFundDirectory() {
  const url = 'https://fund.eastmoney.com/js/fundcode_search.js';
  const text = await request(url);
  // 只解析公开代码表的数组，绝不执行远程脚本。
  const body = text.trim().replace(/^var\s+r\s*=\s*/, '').replace(/;\s*$/, '');
  let data;
  try { data = JSON.parse(body); } catch { throw new SourceError('基金代码表格式已变化。', { url, pause: true }); }
  if (!Array.isArray(data) || !data.length || data.some(row => !Array.isArray(row) || !/^\d{6}$/.test(row[0]))) {
    throw new SourceError('基金代码表为空或代码无效。', { url, pause: true });
  }
  return [...new Set(data.map(row => String(row[0])))];
}

export async function fetchCatalog() {
  const data = await sourceFile('funds.json');
  if (!Array.isArray(data) || data.length === 0) throw new SourceError('基金档案文件为空或格式不符。');
  return data;
}

export async function fetchFundRankPage(page, sort = 'desc') {
  const params = new URLSearchParams({
    FundType: '0', SortColumn: 'ENDNAV', Sort: sort, pageIndex: String(page), pageSize: '30',
    plat: 'Android', appType: 'ttjj', product: 'EFund', Version: '1', deviceid: 'local-comment-archive',
    ENDNAV: '3,4,5',
  });
  const url = `${FUND_API}/FundMNRank?${params}`;
  const payload = await requestJson(url);
  if (!payload.Success || !Array.isArray(payload.Datas)) throw new SourceError(payload.ErrMsg || '基金排行接口返回异常。', { url });
  return { items: payload.Datas, total: Number(payload.TotalCount || 0), url };
}

export async function fetchFundProfile(code) {
  const params = new URLSearchParams({
    FCODE: code, plat: 'Android', appType: 'ttjj', product: 'EFund', Version: '1', deviceid: 'local-comment-archive',
  });
  const url = `${FUND_API}/FundMNDetailInformation?${params}`;
  const payload = await requestJson(url);
  if (payload.ErrCode !== 0 || !payload.Datas) throw new SourceError(payload.ErrMsg || '基金档案暂不可用。', { url });
  return { profile: payload.Datas, url };
}

export async function fetchPostListPage(fundCode, page, options) {
  requireCommentSource();
  if (!/^\d{6}$/.test(fundCode) || !Number.isSafeInteger(page) || page < 1) throw new SourceError('基金或页码错误。');
  if (process.env.FUND_SOURCE_DIR) {
    const name = 'lists/' + fundCode + '-' + page + '.json';
    const list = await sourceFile(name);
    return validateList(list?.items, list?.total, name);
  }
  const params = new URLSearchParams({
    sorttype: '0', ps: '30', from: 'CommonBaGuba', plat: 'Web', product: 'Fund', version: '200',
    code: `of${fundCode}`, p: String(page),
  });
  const url = `${GUBA_API}?${params}`;
  const payload = await requestJson(url, options);
  if (payload.rc !== 1 || !Array.isArray(payload.re)) throw new SourceError(payload.me || '评论列表接口返回异常。', { url, pause: options?.scheduled });
  return validateList(payload.re, payload.count, url);
}

function validateList(items, total, url) {
  if (!Array.isArray(items) || !/^\d+$/.test(String(total)) || !Number.isSafeInteger(Number(total)) ||
      items.some(item => !Number.isSafeInteger(Number(item?.post_id)) || Number(item.post_id) <= 0 ||
        !/^\d+$/.test(String(item.post_comment_count ?? 0)) || !Number.isSafeInteger(Number(item.post_comment_count ?? 0)) ||
        (item.stockbar_code && !/^[\w.-]+$/.test(item.stockbar_code)))) {
    throw new SourceError('列表总数、帖子编号或回复数无效，已保留断点。', { url, pause: true });
  }
  if (items.some(item => /^(身份核实|安全验证|访问验证|请先登录)$/.test(String(item.post_title).trim()))) throw blocked(url);
  return { items, total: Number(total), url };
}

export async function fetchPostDetail({ sourceUrl, postId }, options) {
  requireCommentSource();
  const match = sourceUrl.match(/^https:\/\/guba\.eastmoney\.com\/news,[\w.-]+,(\d+)\.html$/);
  if (!match || match[1] !== String(postId)) throw new SourceError('帖子来源地址或编号不符合预期。', { url: sourceUrl });
  if (process.env.FUND_SOURCE_DIR) {
    const name = 'details/' + match[1] + '.json';
    const data = await sourceFile(name);
    if (String(data?.postId) !== match[1] ||
        typeof data.title !== 'string' || typeof data.content !== 'string') {
      throw new SourceError('详情文件格式或帖子编号错误。', { url: name });
    }
    if (challenge.test(data.title) || /^(身份核实|请先登录|安全验证)$/.test(data.content.trim())) throw blocked(name);
    if (!data.content.trim()) throw new SourceError('正文为空。', { url: name });
    return { title: data.title.trim(), content: data.content.trim() };
  }
  const html = await request(sourceUrl, options);
  const $ = cheerio.load(html);
  const embedded = extractEmbeddedPost(html);
  if (embedded?.post_id && String(embedded.post_id) !== String(postId)) {
    throw new SourceError('页面内嵌帖子编号不一致，已保留原记录。', { url: sourceUrl });
  }
  const titleNode = $('#zwconttbt').first().clone();
  titleNode.find('.zwtitlepdf').remove();
  let title = normalizeText(titleNode.text());
  let content = extractText($, $('#zwconbody').first());
  if (!content && typeof embedded?.post_content === 'string' && embedded.post_content.trim()) {
    const fragment = cheerio.load('<div>' + embedded.post_content + '</div>');
    content = extractText(fragment, fragment('div').first());
    title = normalizeText(embedded.post_title || title);
  } else if (!title && embedded?.post_title) {
    title = normalizeText(embedded.post_title);
  }
  if (challenge.test(title) || /^(身份核实|请先登录|安全验证)$/.test(content)) throw blocked(sourceUrl);
  if (!content) {
    if (challenge.test($('title').text()) || challenge.test($('body').text().slice(0, 500))) throw blocked(sourceUrl);
    throw new SourceError('未识别到有效帖子正文，已保留原记录。', { url: sourceUrl });
  }
  return { title, content };
}

function extractEmbeddedPost(html) {
  const match = /var\s+post_article\s*=\s*/.exec(html);
  if (!match) return null;
  const start = html.indexOf('{', match.index + match[0].length);
  if (start < 0 || html.slice(match.index + match[0].length, start).trim()) return null;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}' && --depth === 0) {
      try {
        const parsed = JSON.parse(html.slice(start, i + 1));
        const post = parsed?.post_id ? parsed : parsed?.post;
        return post && typeof post === 'object' ? post : null;
      } catch { return null; }
    }
  }
  return null;
}

function extractText($, root) {
  if (!root.length) return '';
  const clone = root.clone();
  clone.find('script,style,noscript,.zwli,.zwlitext').remove();
  clone.find('br').replaceWith('\n');
  clone.find('p').each((_, element) => { $(element).append('\n'); });
  return normalizeText(clone.text());
}

function normalizeText(value) {
  return String(value || '')
    .replace(/\r/g, '')
    .replace(/[\t\u00a0 ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
