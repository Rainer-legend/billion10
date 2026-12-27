import { ChevronLeft, ChevronRight, ExternalLink, RefreshCw } from 'lucide-react';
import type { PostDetail } from '../lib/api';
import { formatInteger, formatSourceTime, shortDateTime } from '../lib/format';
import { EmptyState, LoadingState } from './States';

interface PostDetailProps {
  detail: PostDetail | null;
  loading: boolean;
  refreshing: boolean;
  onRefresh?: () => void;
  onReplyPage: (page: number) => void;
}

/** 一条评论的正文与回复；由评论表格的行内展开和全库搜索结果共用。 */
export function PostDetailCard({ detail, loading, refreshing, onRefresh, onReplyPage }: PostDetailProps) {
  if (loading && !detail) return <LoadingState text="正在读取正文与回复…" />;
  if (!detail) return <EmptyState title="无法打开这条评论" text="请重新选择一条记录。" />;

  const start = (detail.replyPage - 1) * detail.replyPageSize;
  const replyPages = Math.max(1, Math.ceil(detail.replyTotal / detail.replyPageSize));

  return (
    <div className="post-detail">
      <h3>{detail.quality === 'blocked' ? '原帖 #' + detail.post_id : detail.title}</h3>
      <p className="post-detail-meta">
        <span>{detail.author_name || '匿名用户'}</span>
        <span>{detail.source_bar_name || detail.source_bar_code}</span>
        <span className="num">{formatSourceTime(detail.published_at)}</span>
      </p>
      <div className="post-detail-actions">
        <a className="btn btn-sm" href={detail.source_url} target="_blank" rel="noreferrer">查看原帖<ExternalLink size={12} /></a>
        {onRefresh && <button className="btn btn-sm" onClick={onRefresh} disabled={refreshing}>
          <RefreshCw size={12} />{refreshing ? '正在更新…' : '更新原帖正文'}
        </button>}
      </div>

      <section className="post-body">
        <h4>正文</h4>
        {detail.content ? (
          <p>{detail.content}</p>
        ) : (
          <p className="muted">{detail.quality === 'blocked' ? '此前读取到身份验证页，原帖标题和正文待补采。' : detail.quality === 'empty' ? '此前未取得有效正文，待补采。' : '这条记录只有列表元数据，尚未抓取正文。'}{onRefresh && '点击“更新原帖正文”可读取公开原帖。'}</p>
        )}
      </section>

      <section className="post-replies">
        <h4>历史回复<span className="num">{formatInteger(detail.replyTotal)} 条</span><small>源站标记 {formatInteger(detail.reply_count)} 条</small></h4>
        {detail.replies.length ? (
          <table className="reply-table">
            <thead>
              <tr><th>#</th><th>作者</th><th>时间</th><th>内容</th></tr>
            </thead>
            <tbody>
              {detail.replies.map((reply, index) => (
                <tr key={reply.reply_id}>
                  <td className="num"><a href={reply.source_url} target="_blank" rel="noreferrer" title="查看回复原文">{start + index + 1}</a></td>
                  <td className="ellipsis" title={reply.author_name}>{reply.author_name || '匿名用户'}</td>
                  <td className="num muted">{shortDateTime(reply.published_at)}</td>
                  <td className="reply-content">{reply.content || '（无文字内容）'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">当前仅采集原帖，没有已归档的历史回复。</p>
        )}
        {replyPages > 1 && (
          <div className="reply-pager">
            <span className="num">回复第 {detail.replyPage} / {replyPages} 页</span>
            <button className="btn btn-sm" onClick={() => onReplyPage(detail.replyPage - 1)} disabled={detail.replyPage <= 1}><ChevronLeft size={14} />上一页</button>
            <button className="btn btn-sm" onClick={() => onReplyPage(detail.replyPage + 1)} disabled={detail.replyPage >= replyPages}>下一页<ChevronRight size={14} /></button>
          </div>
        )}
      </section>
    </div>
  );
}
