import type { ReactNode } from 'react';
import { CircleAlert, Inbox } from 'lucide-react';

export function LoadingState({ text }: { text: string }) {
  return (
    <div className="state" role="status">
      <span className="spinner" aria-hidden="true" />
      <p>{text}</p>
    </div>
  );
}

export function EmptyState({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <div className="state">
      <Inbox size={22} aria-hidden="true" />
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="state error" role="alert">
      <CircleAlert size={18} aria-hidden="true" />
      <div>
        <strong>读取失败</strong>
        <p>{message}</p>
      </div>
      <button className="btn btn-sm" onClick={onRetry}>重试</button>
    </div>
  );
}
