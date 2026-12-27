import type { MouseEvent } from 'react';
import type { Post } from '../lib/api';
import { formatInteger, postLabel, shortDateTime } from '../lib/format';

interface PostSearchTableProps {
  posts: Post[];
  activePostId: number | null;
  onOpen: (post: Post) => void;
}

export function PostSearchTable({ posts, activePostId, onOpen }: PostSearchTableProps) {
  const open = (post: Post, event: MouseEvent) => {
    event.stopPropagation();
    onOpen(post);
  };
  return (
    <table className="table search-table">
      <thead>
        <tr>
          <th>发布时间</th>
          <th>标题</th>
          <th>归档基金</th>
          <th>作者</th>
          <th className="num" title="列表标记的回复数，仅采集原帖">回复</th>
        </tr>
      </thead>
      <tbody>
        {posts.map((post) => {
          const active = post.post_id === activePostId;
          return (
            <tr key={post.post_id} className={active ? 'selected' : undefined} onClick={() => onOpen(post)}>
              <td className="num muted">{shortDateTime(post.published_at)}</td>
              <td>
                <div className="cell-flex">
                  <button className="cell-button" title={post.title} aria-current={active ? 'true' : undefined} onClick={(event) => open(post, event)}>
                    {post.quality === 'blocked' ? '原帖 #' + post.post_id : post.title}
                  </button>
                  {postLabel(post) && <span className="tag">{postLabel(post)}</span>}
                </div>
              </td>
              <td className="ellipsis muted" title={post.funds || post.source_bar_name}>{post.funds || post.source_bar_name || '—'}</td>
              <td className="ellipsis" title={post.author_name}>{post.author_name || '匿名用户'}</td>
              <td className="num">{formatInteger(post.reply_count)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
