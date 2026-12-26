import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { CircleAlert, ExternalLink, Play, Search, X } from 'lucide-react';
import type { Fund, Page, Post, PostDetail } from '../lib/api';
import { crawlStatus, datePart, formatInteger, postLabel, formatYi, shortDateTime } from '../lib/format';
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
  code: string;
  syncOpen: boolean;
  children: ReactNode;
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
  canWrite: boolean;
  syncDisabled: boolean;
  canRefresh: boolean;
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
  onSync: (mode: 'latest' | 'backfill' | 'repair') => void;
}

export function FundPanel(props: FundPanelProps) {
  const { code, fund, loading, error, onRetryFund, onClose, syncOpen, children } = props;
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="fund-drawer"
      aria-labelledby="drawer-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="panel" inert={syncOpen}>
        <header className="panel-head">
          <h2 id="drawer-title">
            <span className="code">{code}</span>
            {fund?.name || '基金评论'}
          </h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭评论抽屉"><X size={18} /></button>
        </header>
        {fund ? (
          <FundContent {...props} fund={fund} />
        ) : error && !loading ? (
          <ErrorState message={error} onRetry={onRetryFund} />
        ) : (
          <LoadingState text="正在读取基金档案…" />
        )}
        {fund && !props.postsError && props.posts.items.length > 0 && (
          <Pager page={props.posts.page} pageSize={props.posts.pageSize} total={props.posts.total} unit="条评论" onChange={props.onPage} />
        )}
      </div>
      {children}
    </dialog>
  );
}

function FundContent(props: FundPanelProps & { fund: Fund }) {
  const {
    fund, posts, postsLoading, postsError, params, draft,
    expandedPostId, pinnedPostId, detail, detailLoading, refreshing, canWrite, syncDisabled,
    onRetryPosts, onDraftChange, onApplyFilters, onResetFilters,
    onTogglePost, onClosePinned, onReplyPage, onRefreshPost, onSync,
  } = props;

  const status = crawlStatus(fund);
  const filtered = Boolean(params.query || params.from || params.to || params.content !== 'all');
  const update = (patch: Partial<PostParams>) => onApplyFilters({ ...draft, ...patch });
  const detailProps = { detail, loading: detailLoading, refreshing, onRefresh: canWrite && props.canRefresh ? onRefreshPost : undefined, onReplyPage };

  return (
    <div className="panel-body">
      <details className="fund-summary">
        <summary>基金档案<span>{[fund.fund_type, fund.company, fund.manager].filter(Boolean).join(' · ')}</span></summary>
        <dl className="facts">
          <div><dt>最新规模</dt><dd>{formatYi(fund.scale_yuan)}<small>亿元</small></dd></div>
          <div><dt>规模报告期</dt><dd>{fund.scale_report_date || '—'}</dd></div>
          <div><dt>已存主题</dt><dd>{formatInteger(fund.post_count)}<small>条</small></dd></div>
          <div><dt>源站列表标记</dt><dd>{formatInteger(fund.remote_count)}<small>条</small></dd></div>
          <div>
            <dt>已采覆盖区间</dt>
            <dd className="plain">{fund.oldest_seen_at ? datePart(fund.oldest_seen_at) + ' — ' + datePart(fund.newest_seen_at) : '—'}</dd>
          </div>
          <div><dt>历史采集</dt><dd className="plain"><span className={'status ' + status.tone}>{status.label}</span></dd></div>
        </dl>
      </details>

      <div className="panel-actions">
        {canWrite && <button className="btn btn-sm btn-primary" onClick={() => onSync('latest')} disabled={syncDisabled}>
          <Play size={12} />追加最新
        </button>}
        {canWrite && <button className="btn btn-sm" onClick={() => onSync('backfill')} disabled={syncDisabled || Boolean(fund.backfill_complete)}>续传历史</button>}
        <a className="btn btn-sm" href={fund.source_url} target="_blank" rel="noreferrer">天天基金档案<ExternalLink size={12} /></a>
        <a className="btn btn-sm" href={'https://guba.eastmoney.com/list,of' + fund.code + '.html'} target="_blank" rel="noreferrer">基金吧<ExternalLink size={12} /></a>
      </div>
      {fund.quality && fund.quality.toRepair > 0 && (
        <div className="panel-quality">
          <span>待补采 {formatInteger(fund.quality.toRepair)} 条，其中验证页 {formatInteger(fund.quality.blocked)} 条</span>
          {canWrite && <button className="btn btn-sm btn-link" disabled={syncDisabled} onClick={() => onSync('repair')}>补采本基金</button>}
        </div>
      )}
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
              <option value="ready">正文非空</option>
              <option value="repair">全部待补采</option>
              <option value="blocked">验证页</option>
              <option value="empty">空正文</option>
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
          <table className="table comment-table" aria-busy={postsLoading}>
            <thead>
              <tr>
                <th>发布时间</th>
                <th>标题</th>
                <th>作者</th>
                <th className="num" title="列表标记的回复数，仅采集原帖">回复</th>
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
                          {post.quality === 'blocked' ? '原帖 #' + post.post_id : post.title}
                        </button>
                        {postLabel(post) && <span className="tag">{postLabel(post)}</span>}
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
        ) : postsLoading ? (
          <LoadingState text="正在读取评论…" />
        ) : (
          <EmptyState
            title={filtered ? '没有匹配的评论' : '暂无已采评论'}
            text={filtered ? '可放宽关键词、日期或正文状态。' : canWrite ? '这只基金还没有抓取过评论，可追加最新或续传历史。' : '这只基金还没有归档的评论。'}
            action={filtered || !canWrite ? undefined : (
              <button className="btn btn-sm btn-primary" onClick={() => onSync('latest')} disabled={syncDisabled}>
                <Play size={12} />追加最新
              </button>
            )}
          />
        )}
      </section>
    </div>
  );
}
