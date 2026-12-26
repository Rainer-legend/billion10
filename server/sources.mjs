import * as cheerio from 'cheerio';

const FUND_API = 'https://fundmobapi.eastmoney.com/FundMNewApi';
const GUBA_API = 'https://gbapi.eastmoney.com/webarticlelist/api/Article/Articlelist';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 FundCommentArchive/1.0';
let nextRequestAt = 0;

export class SourceError extends Error {
  constructor(message, { status = 0, url = '', rateLimited = false } = {}) {
    super(message);
    this.name = 'SourceError';
    this.status = status;
    this.url = url;
    this.rateLimited = rateLimited;
  }
}

async function wait(milliseconds) {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function request(url, { timeout = 20000, interval = 350 } = {}) {
  const now = Date.now();
  if (nextRequestAt > now) await wait(nextRequestAt - now);
  nextRequestAt = Math.max(Date.now(), nextRequestAt) + interval;

  for (let attempt = 0; attempt < 3; attempt += 1) {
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
      });
      if (response.status === 429) {
        throw new SourceError('源站返回 429 限流，任务已停止；请稍后再从断点继续。', { status: 429, url, rateLimited: true });
      }
      if ([401, 403].includes(response.status)) {
        throw new SourceError(`源站返回 ${response.status} 访问限制，未尝试绕过。`, { status: response.status, url });
      }
      if (response.status >= 500 && attempt < 2) {
        await wait(1000 * (attempt + 1));
        continue;
      }
      if (!response.ok) {
        throw new SourceError(`请求失败：HTTP ${response.status}`, { status: response.status, url });
      }
      return await response.text();
    } catch (error) {
      if (error instanceof SourceError) throw error;
      if (attempt < 2) {
        await wait(1000 * (attempt + 1));
        continue;
      }
      throw new SourceError(error.name === 'AbortError' ? '请求超时，请稍后重试。' : `网络请求失败：${error.message}`, { url });
    } finally {
      clearTimeout(timer);
    }
  }
  throw new SourceError('请求失败。', { url });
}

async function requestJson(url) {
  const text = await request(url);
  try { return JSON.parse(text); } catch { throw new SourceError('源站返回了无法解析的数据，任务已保留断点。', { url }); }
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

export async function fetchPostListPage(fundCode, page) {
  const params = new URLSearchParams({
    sorttype: '0', ps: '30', from: 'CommonBaGuba', plat: 'Web', product: 'Fund', version: '200',
    code: `of${fundCode}`, p: String(page),
  });
  const url = `${GUBA_API}?${params}`;
  const payload = await requestJson(url);
  if (payload.rc !== 1 || !Array.isArray(payload.re)) throw new SourceError(payload.me || '评论列表接口返回异常。', { url });
  return { items: payload.re, total: Number(payload.count || 0), url };
}

export async function fetchPostDetail({ sourceUrl, replyCount = 0, maxReplyPages = 1000 }) {
  const firstHtml = await request(sourceUrl);
  const first = parsePostPage(firstHtml, sourceUrl);
  if (!first.content && !first.title) throw new SourceError('帖子正文为空或页面结构已变化。', { url: sourceUrl });
  const replies = [...first.replies];
  const expectedPages = Math.min(maxReplyPages, Math.max(1, Math.ceil(Number(replyCount || 0) / 30)));
  const base = sourceUrl.replace(/\.html$/, '');
  for (let page = 2; page <= expectedPages; page += 1) {
    if (first.replyCount > 0 && replies.length >= first.replyCount) break;
    const pageUrl = `${base},${page}.html`;
    const html = await request(pageUrl);
    const parsed = parsePostPage(html, pageUrl);
    if (!parsed.replies.length) break;
    replies.push(...parsed.replies);
  }
  return { ...first, replies };
}

function parsePostPage(html, sourceUrl) {
  const $ = cheerio.load(html);
  const title = normalizeText($('#zwconttbt').first().text()) || normalizeText($('title').text().split('_')[0]);
  const content = extractText($, $('#zwconbody').first());
  const replyCountText = $('.comment_num').first().text();
  const replyCount = Number(replyCountText.match(/[\d,]+/)?.[0]?.replaceAll(',', '') || 0);
  const replies = [];
  $('.zwli[data-huifuid]').each((_, element) => {
    const item = $(element);
    const replyId = Number(item.attr('data-huifuid'));
    if (!replyId) return;
    let authorName = '';
    const dataJson = item.children('.data').attr('data-json');
    if (dataJson) {
      try { authorName = JSON.parse(dataJson).user_nickname || ''; } catch { /* fallback below */ }
    }
    authorName ||= normalizeText(item.find('.zwnick').first().text());
    const timeText = normalizeText(item.find('.zwlitime').first().text());
    const publishedAt = timeText.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)?.[0] || null;
    const contentRoot = item.find('.zwlitext .short_text').first().length ? item.find('.zwlitext .short_text').first() : item.find('.zwlitext').first();
    const replyContent = extractText($, contentRoot);
    if (!replyContent && !authorName) return;
    const hash = sourceUrl.match(/news,[^,]+,\d+\.html/)?.[0];
    replies.push({
      replyId,
      authorName,
      content: replyContent,
      publishedAt,
      sourceUrl: hash ? `https://guba.eastmoney.com/${hash}#zwli${replyId}` : `${sourceUrl}#zwli${replyId}`,
    });
  });
  return { title, content, replies, replyCount };
}

function extractText($, root) {
  if (!root.length) return '';
  const clone = root.clone();
  clone.find('script,style,noscript').remove();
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
