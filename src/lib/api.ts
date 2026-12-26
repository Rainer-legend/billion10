export type RunStatus = 'running' | 'cancelling' | 'completed' | 'cancelled' | 'failed' | 'paused' | 'interrupted';

export interface SyncRun {
  id: number;
  mode: 'latest' | 'backfill' | 'funds';
  scope: string;
  status: RunStatus;
  started_at: string;
  finished_at?: string;
  total_funds: number;
  processed_funds: number;
  new_posts: number;
  new_links: number;
  new_replies: number;
  error_count: number;
  current_fund_code?: string;
  current_page?: number;
  message?: string;
  config_json: string;
  last_error?: string;
}

export interface Overview {
  funds: number;
  posts: number;
  links: number;
  replies: number;
  detailedPosts: number;
  completedFunds: number;
  fundsWithPosts: number;
  latestPostAt?: string;
  lastRun?: SyncRun;
  activeRun?: SyncRun;
  databaseBytes: number;
  searchMode: string;
}

export interface Fund {
  code: string;
  name: string;
  fund_type?: string;
  scale_yuan: number;
  scale_report_date?: string;
  company?: string;
  manager?: string;
  source_url: string;
  rank_synced_at: string;
  profile_synced_at?: string;
  post_count: number;
  latest_post_at?: string;
  next_page?: number;
  remote_count?: number;
  oldest_seen_at?: string;
  newest_seen_at?: string;
  backfill_complete?: number;
  last_synced_at?: string;
  last_error?: string;
}

export interface Post {
  post_id: number;
  title: string;
  content: string;
  author_name: string;
  source_bar_code: string;
  source_bar_name: string;
  published_at: string;
  last_source_at?: string;
  read_count: number;
  reply_count: number;
  source_url: string;
  first_fetched_at?: string;
  last_fetched_at?: string;
  detail_fetched_at?: string;
  funds?: string;
  fund_codes?: string;
}

export interface Reply {
  reply_id: number;
  post_id: number;
  author_name: string;
  content: string;
  published_at?: string;
  source_url: string;
}

export interface PostDetail extends Post {
  replies: Reply[];
  replyTotal: number;
  replyPage: number;
  replyPageSize: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `请求失败（${response.status}）`);
  return payload as T;
}
