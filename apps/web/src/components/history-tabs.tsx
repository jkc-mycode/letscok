'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { parseDateRange, type DateRange } from '@/lib/calendar';

// 히스토리 허브 상단 탭 — /admin/history(모임 목록)와 /admin/history/ranking(참여 랭킹)을 오간다
export function HistoryTabs({ current }: { current: 'sessions' | 'ranking' }) {
  const tabs = [
    { key: 'sessions', label: '모임', href: '/admin/history' },
    { key: 'ranking', label: '랭킹', href: '/admin/history/ranking' },
  ] as const;

  return (
    <nav className="flex gap-2">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          className={`flex h-10 items-center rounded-lg border px-5 text-sm font-bold ${
            current === tab.key
              ? 'border-court bg-court/10 text-court'
              : 'border-line text-dim transition-colors hover:border-court/40'
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

// 상세로 들어가는 링크에 붙이는 출발 화면 — 뒤로 버튼 문구와 되돌아갈 곳을 정한다
export type HistoryFrom = 'list' | 'ranking' | 'session' | 'member';

const FROM_BACK: Record<HistoryFrom, { label: string; href: string }> = {
  list: { label: '모임 목록', href: '/admin/history' },
  ranking: { label: '랭킹', href: '/admin/history/ranking' },
  session: { label: '모임 상세', href: '/admin/history' },
  member: { label: '이전 전적', href: '/admin/history' },
};

// 랭킹에서 고른 기간 — 달력으로 고른 날짜 또는 최근 N개월. 개인 전적이 같은 기간의 기록만 보여 주게 주소로 넘긴다
export type HistoryPeriod = DateRange | { months: number };

// 기간은 since·until·months 로 적는다 — from 은 출발 화면이 이미 쓴다
export function historyHref(path: string, from: HistoryFrom, period?: HistoryPeriod | null) {
  const params = new URLSearchParams({ from });
  if (period && 'months' in period) params.set('months', String(period.months));
  else if (period) {
    params.set('since', period.from);
    params.set('until', period.to);
  }
  return `${path}?${params}`;
}

// 주소에 적힌 기간 — 없거나 값이 이상하면 null(전체 기록)
export function useHistoryPeriod(): HistoryPeriod | null {
  const params = useSearchParams();
  const range = parseDateRange(params.get('since'), params.get('until'));
  if (range) return range;
  const months = Number(params.get('months'));
  return Number.isInteger(months) && months >= 1 && months <= 24 ? { months } : null;
}

// 상세 화면의 뒤로 — 기록 안에서 들어왔으면 브라우저 뒤로와 같게 바로 전 화면으로(목록 쪽수·랭킹 기간·정렬은 그 화면 주소에 남아 있다)
// 주소로 바로 열어 전 화면이 없으면 링크로 간다
export function HistoryBackLink() {
  const router = useRouter();
  const raw = useSearchParams().get('from');
  const from = raw && raw in FROM_BACK ? (raw as HistoryFrom) : null;
  const back = from ? FROM_BACK[from] : FROM_BACK.list;

  return (
    <Link
      href={back.href}
      onClick={(e) => {
        if (!from || window.history.length <= 1) return;
        e.preventDefault();
        router.back();
      }}
      className="text-sm text-dim transition-opacity hover:opacity-70"
    >
      ← {back.label}
    </Link>
  );
}
