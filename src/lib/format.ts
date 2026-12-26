import type { Fund, Post, SyncRun } from './api';

export type Tone = 'complete' | 'active' | 'pending' | 'warning' | 'error';

export function formatInteger(value?: number | null): string {
  return value === undefined || value === null ? '—' : new Intl.NumberFormat('zh-CN').format(value);
}

/** 元 → 亿元，保留两位小数。 */
export function formatYi(value?: number | null): string {
  if (!value) return '—';
  return new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100000000);
}

export function formatBytes(value?: number): string {
  if (!value) return '0 MB';
  return (value / 1024 / 1024).toFixed(value > 100 * 1024 * 1024 ? 0 : 1) + ' MB';
}

export function datePart(value?: string | null): string {
  return value ? value.slice(0, 10) : '—';
}

export function timePart(value?: string | null): string {
  return value && value.length >= 16 ? value.slice(11, 16) : '';
}

/** 源站时间截到分钟，如 2026-12-26 18:59。 */
export function shortDateTime(value?: string | null): string {
  return value ? value.replace('T', ' ').slice(0, 16) : '—';
}

export function formatSourceTime(value?: string | null): string {
  return value ? value.replace('T', ' ').slice(0, 19) : '时间未知';
}

export function formatLocalTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function postLabel(post: Post): string {
  if (post.quality === 'blocked') return '验证页';
  if (post.quality === 'empty') return '空正文';
  if (post.quality === 'pending') return '仅列表';
  return '';
}

export function modeLabel(mode: SyncRun['mode']): string {
  if (mode === 'repair') return '补采原帖';
  return mode === 'latest' ? '追加最新' : mode === 'backfill' ? '续传历史' : '更新基金名单';
}

export function runStatusLabel(status: SyncRun['status']): string {
  const labels: Record<SyncRun['status'], string> = {
    running: '运行中',
    cancelling: '停止中',
    completed: '已完成',
    cancelled: '已停止',
    failed: '失败',
    paused: '已暂停',
    partial: '部分完成',
    interrupted: '已中断',
  };
  return labels[status];
}

export function runStatusTone(status: SyncRun['status']): Tone {
  if (status === 'completed') return 'complete';
  if (status === 'running' || status === 'cancelling') return 'active';
  if (status === 'cancelled') return 'pending';
  return 'warning';
}

export function crawlStatus(fund: Fund): { label: string; tone: Tone } {
  if (fund.last_error) return { label: '上次采集报错', tone: 'error' };
  if (fund.backfill_complete) return { label: '列表已到末页', tone: 'complete' };
  if (fund.last_synced_at) return { label: '断点第 ' + (fund.next_page || 1) + ' 页', tone: 'active' };
  return { label: '未采集', tone: 'pending' };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '发生未知错误。';
}

export function queryString(values: object): string {
  const params = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== '' && value !== undefined && value !== null) params.set(key, String(value));
  });
  return params.toString();
}
