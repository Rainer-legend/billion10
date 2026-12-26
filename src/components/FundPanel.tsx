import { useEffect, useRef } from 'react';
import { CircleAlert, ExternalLink, MessageSquareText, Play, Search, X } from 'lucide-react';
import type { Fund, Page, Post, PostDetail } from '../lib/api';
import { crawlStatus, datePart, formatInteger, formatYi, shortDateTime } from '../lib/format';
import { Pager } from './Pager';
import { PostDetailCard } from './PostDetail';
import { EmptyState, ErrorState, LoadingState } from './States';

export interface PostParams {
  query: string;
  fund: string;
  from: string;
  to: string;
  sort: string;
  content: string;
  page: number;
  pageSize: number;
}

interface FundPanelProps {
  open: boolean;
  fund: Fund | null;
  loading: boolean;
  error: string;
  posts: Page<Post>;
  postsLoading: boolean;
  postsError: string;
  params: PostParams;
  draft: PostParams;
  expandedPostId: number | null;
  pinnedPostId: number | null;
  detail: PostDetail | null;
  detailLoading: boolean;
  refreshing: boolean;
  syncDisabled: boolean;
  onClose: () => void;
  onRetryFund: () => void;
  onRetryPosts: () => void;
  onDraftChange: (draft: PostParams) => void;
  onApplyFilters: (next: PostParams) => void;
  onResetFilters: () => void;
  onPage: (page: number) => void;
  onTogglePost: (postId: number) => void;
  onClosePinned: () => void;
  onReplyPage: (page: number) => void;
  onRefreshPost: () => void;
  onSync: (mode: 'latest' | 'backfill') => void;
}

/** 右侧固定面板：一只基金的档案、评论表格，以及点开后的正文与回复。 */
export function FundPanel(props: FundPanelProps) {
  const {
    open, fund, loading, error, posts, postsLoading, postsError, params, draft,
    expandedPostId, pinnedPostId, detail, detailLoading, refreshing, syncDisabled,
    onClose, onRetryFund, onRetryPosts, onDraftChange, onApplyFilters, onResetFilters,
    onPage, onTogglePost, onClosePinned, onReplyPage, onRefreshPost, onSync,
  } = props;

  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [fund?.code]);

  if (!fund) {
    return (
      <aside className={open ? 'panel open' : 'panel'} aria-label="基金评论详情">
        {loading ? (
          <LoadingState text="正在读取基金档案…" />
        ) : error ? (
          <>
            <header className="panel-head">
              <span className="panel-label">基金档案</span>
              <button className="icon-button" onClick={onClose} aria-label="关闭面板"><X size={16} /></button>
            </header>
            <ErrorState message={error} onRetry={onRetryFund} />
          </>
        ) : (
          <div className="panel-placeholder">
            <MessageSquareText size={22} aria-hidden="true" />
            <h3>未选择基金</h3>
            <p>点击左侧列表中的任一基金行，这里会显示该基金的档案与评论明细。</p>
          </div>
        )}
      </aside>
    );
  }

  const status = crawlStatus(fund);
  const filtered = Boolean(params.query || params.from || params.to || params.content !== 'all');
  const update = (patch: Partial<PostParams>) => onApplyFilters({ ...draft, ...patch });
  const detailProps = { detail, loading: detailLoading, refreshing, onRefresh: onRefreshPost, onReplyPage };

  return (
    <aside className={open ? 'panel open' : 'panel'} aria-label="基金评论详情">
      <header className="panel-head">
        <span className="panel-label">基金档案<b>{fund.code}</b></span>
        <button className="icon-button" onClick={onClose} aria-label="关闭面板"><X size={16} /></button>
      </header>

      <div className="panel-body" ref={bodyRef}>
        <section className="fund-summary">
          <h2>{fund.name}</h2>
          <p>{[fund.fund_type, fund.company, fund.manager].filter(Boolean).join(' · ') || '基金档案待补全'}</p>
        </section>

        <dl className="facts">
          <div><dt>最新规模</dt><dd>{formatYi(fund.scale_yuan)}<small>亿元</small></dd></div>
          <div><dt>规模报告期</dt><dd>{fund.scale_report_date || '—'}</dd></div>
          <div><dt>本地评论</dt><dd>{formatInteger(fund.post_count)}<small>条</small></dd></div>
          <div><dt>源站列表标记</dt><dd>{formatInteger(fund.remote_count)}<small>条</small></dd></div>
          <div>
            <dt>本地覆盖区间</dt>
            <dd className="plain range">{fund.oldest_seen_at ? <><span>{datePart(fund.oldest_seen_at)}</span> — <span>{datePart(fund.newest_seen_at)}</span></> : '—'}</dd>
          </div>
          <div><dt>历史采集</dt><dd className="plain"><span className={'status ' + status.tone}>{status.label}</span></dd></div>
        </dl>

        <div className="panel-actions">
          <button className="btn btn-sm btn-primary" onClick={() => onSync('latest')} disabled={syncDisabled}>
            <Play size={12} />追加最新
          </button>
          <button className="btn btn-sm" onClick={() => onSync('backfill')} disabled={syncDisabled || Boolean(fund.backfill_complete)}>续传历史</button>
          <a className="btn btn-sm" href={fund.source_url} target="_blank" rel="noreferrer">天天基金档案<ExternalLink size={12} /></a>
          <a className="btn btn-sm" href={'https://guba.eastmoney.com/list,of' + fund.code + '.html'} target="_blank" rel="noreferrer">基金吧<ExternalLink size={12} /></a>
        </div>
        {fund.last_error && <p className="inline-warning"><CircleAlert size={14} aria-hidden="true" />{fund.last_error}</p>}

        <section className="comments">
          <div className="section-title">
            <h3>评论明细<span className="num">{formatInteger(posts.total)} 条</span></h3>
            {postsLoading && <span className="inline-loading">读取中…</span>}
          </div>

          <form className="comment-toolbar" onSubmit={(event) => { event.preventDefault(); onApplyFilters(draft); }}>
            <label className="search">
              <Search size={14} aria-hidden="true" />
              <input
                value={draft.query}
                onChange={(event) => onDraftChange({ ...draft, query: event.target.value })}
                placeholder="在本基金评论中搜索标题、正文或作者"
                aria-label="搜索本基金评论"
              />
            </label>
            <button className="btn btn-sm" type="submit">查询</button>
            <button className="btn btn-sm btn-link" type="button" onClick={onResetFilters} disabled={!filtered}>重置</button>
          </form>

          <div className="comment-filters">
            <label>
              <span>排序</span>
              <select className="select" value={draft.sort} onChange={(event) => update({ sort: event.target.value })}>
                <option value="newest">最新发帖</option>
                <option value="oldest">最早发帖</option>
                <option value="replies">回复最多</option>
              </select>
            </label>
            <label>
              <span>正文</span>
              <select className="select" value={draft.content} onChange={(event) => update({ content: event.target.value })}>
                <option value="all">全部记录</option>
                <option value="ready">已抓正文</option>
                <option value="pending">仅有列表</option>
              </select>
            </label>
            <label className="date">
              <span>日期</span>
              <input className="input" type="date" value={draft.from} onChange={(event) => update({ from: event.target.value })} aria-label="开始日期" />
              <span className="date-sep">至</span>
              <input className="input" type="date" value={draft.to} onChange={(event) => update({ to: event.target.value })} aria-label="结束日期" />
            </label>
          </div>

          {pinnedPostId && (
            <div className="pinned">
              <div className="pinned-head">
                <span>全库搜索结果</span>
                <button className="btn btn-sm btn-link" onClick={onClosePinned}><X size={12} />收起</button>
              </div>
              <PostDetailCard {...detailProps} />
            </div>
          )}

          {postsError ? (
            <ErrorState message={postsError} onRetry={onRetryPosts} />
          ) : posts.items.length ? (
            <>
              <table className="table comment-table" aria-busy={postsLoading}>
                <thead>
                  <tr>
                    <th>发布时间</th>
                    <th>标题</th>
                    <th>作者</th>
                    <th className="num">回复</th>
                    <th className="num">阅读</th>
                  </tr>
                </thead>
                <tbody>
                  {posts.items.map((post) => {
                    const expanded = post.post_id === expandedPostId;
                    // 用带 key 的数组代替 Fragment：开发插件会给 Fragment 注入额外属性并触发 React 警告。
                    return [
                      <tr key={post.post_id} className={expanded ? 'selected' : undefined} onClick={() => onTogglePost(post.post_id)}>
                        <td className="num muted">{shortDateTime(post.published_at)}</td>
                        <td>
                          <div className="cell-flex">
                            <button
                              className="cell-button"
                              title={post.title}
                              aria-expanded={expanded}
                              onClick={(event) => { event.stopPropagation(); onTogglePost(post.post_id); }}
                            >
                              {post.title}
                            </button>
                            {!post.detail_fetched_at && <span className="tag">仅列表</span>}
                          </div>
                        </td>
                        <td className="ellipsis" title={post.author_name}>{post.author_name || '匿名用户'}</td>
                        <td className="num">{formatInteger(post.reply_count)}</td>
                        <td className="num muted">{formatInteger(post.read_count)}</td>
                      </tr>,
                      expanded ? (
                        <tr key={post.post_id + '-detail'} className="detail-row">
                          <td colSpan={5}><PostDetailCard {...detailProps} /></td>
                        </tr>
                      ) : null,
                    ];
                  })}
                </tbody>
              </table>
              <Pager page={posts.page} pageSize={posts.pageSize} total={posts.total} unit="条评论" onChange={onPage} />
            </>
          ) : postsLoading ? (
            <LoadingState text="正在读取评论…" />
          ) : (
            <EmptyState
              title={filtered ? '没有匹配的评论' : '暂无本地评论'}
              text={filtered ? '可放宽关键词、日期或正文状态。' : '这只基金还没有抓取过评论，可追加最新或续传历史。'}
              action={filtered ? undefined : (
                <button className="btn btn-sm btn-primary" onClick={() => onSync('latest')} disabled={syncDisabled}>
                  <Play size={12} />追加最新
                </button>
              )}
            />
          )}
        </section>
      </div>
    </aside>
  );
}
