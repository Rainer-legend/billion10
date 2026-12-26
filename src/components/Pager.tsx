import { ChevronLeft, ChevronRight } from 'lucide-react';
import { formatInteger } from '../lib/format';

interface PagerProps {
  page: number;
  pageSize: number;
  total: number;
  unit: string;
  onChange: (page: number) => void;
}

export function Pager({ page, pageSize, total, unit, onChange }: PagerProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="list-foot">
      <span>
        共 <b className="num">{formatInteger(total)}</b> {unit} · 第 <b className="num">{page}</b> / <span className="num">{pages}</span> 页
      </span>
      <div className="pager">
        <button className="btn btn-sm" onClick={() => onChange(page - 1)} disabled={page <= 1}>
          <ChevronLeft size={14} />上一页
        </button>
        <button className="btn btn-sm" onClick={() => onChange(page + 1)} disabled={page >= pages}>
          下一页<ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}
