'use client';

import { IHistoryRankingEntry, matchesName } from '@letscok/shared-types';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { AdminGate } from '@/components/admin-gate';
import { AttendanceNoticeSheet, WaiverListSheet } from '@/components/attendance-notice-sheet';
import { PersonName, SameNameTagsProvider } from '@/components/badges';
import { ClearableInput } from '@/components/clearable-input';
import { HistoryTabs, historyHref } from '@/components/history-tabs';
import { CalendarIcon, SearchIcon } from '@/components/icons';
import { InstallPrompt } from '@/components/install-prompt';
import { Sheet } from '@/components/sheet';
import {
  WEEKDAYS,
  dayKey,
  dayLabel,
  monthCells,
  parseDateRange,
  rangeLabel,
  shiftMonth,
  todayKey,
  useMonthSwipe,
  type DateRange,
  type MonthView,
} from '@/lib/calendar';
import { useApiQuery } from '@/lib/use-api-query';

// 기간 필터 — months 값이 null이면 전체 누적
const PERIODS = [
  { label: '전체', months: null },
  { label: '1개월', months: 1 },
  { label: '3개월', months: 3 },
] as const;

type SortKey = 'sessions' | 'games';

const FOLD_OVER = 16; // 모임 날이 이보다 많으면(대략 한 달 넘는 기간) 목록을 접어 둔다

// N개월 버튼의 시작일 — 서버가 랭킹을 세는 경계와 같은 계산
function monthsSince(months: number): string {
  const since = new Date();
  since.setMonth(since.getMonth() - months);
  since.setUTCHours(24, 0, 0, 0);
  return since.toISOString().slice(0, 10);
}

export default function RankingPage() {
  return (
    <AdminGate title="지난 모임 기록">
      <Ranking />
    </AdminGate>
  );
}

function Ranking() {
  // 기간·정렬·게스트 제외는 주소(?months=&from=&to=&sort=&guest=)에 적는다 — 사람 전적에서 뒤로 왔을 때 보던 그대로 (게이트 통과 뒤에만 그려져 window를 바로 읽는다)
  // 달력으로 고른 기간(range)이 있으면 개월 버튼은 꺼진다 — 둘을 같이 쓰지 않는다
  const [range, setRange] = useState<DateRange | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return parseDateRange(params.get('from'), params.get('to'));
  });
  const [months, setMonths] = useState<number | null>(() => {
    const value = Number(new URLSearchParams(window.location.search).get('months'));
    return PERIODS.some((p) => p.months === value) ? value : null;
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [waiversOpen, setWaiversOpen] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>(() =>
    new URLSearchParams(window.location.search).get('sort') === 'games' ? 'games' : 'sessions',
  );
  // 게스트 빼고 보기 — 모임원끼리의 순위만 볼 때. 받은 목록에서 화면이 걸러 내고 순위도 남은 사람끼리 다시 매긴다
  const [hideGuests, setHideGuests] = useState(() => new URLSearchParams(window.location.search).get('guest') === 'off');
  // 이름 검색(초성 포함) — 순위는 검색 전 그대로 보여 준다
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  useEffect(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set('q', search.trim());
    if (range) {
      params.set('from', range.from);
      params.set('to', range.to);
    } else if (months) params.set('months', String(months));
    if (sortKey === 'games') params.set('sort', 'games');
    if (hideGuests) params.set('guest', 'off');
    const query = params.toString();
    const path = '/admin/history/ranking';
    const write = () => {
      // 다른 화면으로 떠나는 뒤로가기에서는 그 화면의 주소를 덮어쓰지 않는다
      if (window.location.pathname === path) window.history.replaceState(window.history.state, '', `${path}${query ? `?${query}` : ''}`);
    };
    write();
    // 달력 팝업이 닫히면 열 때 쌓은 기록을 한 칸 되돌린다 — 방금 적은 주소가 그 칸과 함께 사라지므로 되돌린 뒤에 다시 적는다
    window.addEventListener('popstate', write);
    return () => window.removeEventListener('popstate', write);
  }, [range, months, sortKey, hideGuests, search]);

  const { data: entries, error } = useApiQuery<IHistoryRankingEntry[]>(
    `/history/ranking${range ? `?from=${range.from}&to=${range.to}` : months ? `?months=${months}` : ''}`,
    '랭킹을 불러오지 못했습니다.',
  );
  // 달력에 점으로 찍을 모임 날짜 — 못 받아도 날짜는 고를 수 있다(점만 없다)
  const { data: sessionDates } = useApiQuery<string[]>('/history/session-dates', '모임 날짜를 불러오지 못했습니다.');
  const sessionDaySet = useMemo(() => new Set(sessionDates ?? []), [sessionDates]);
  // 지금 고른 기간에 모임이 열린 날 — 오래된 순
  const periodDays = useMemo(() => {
    const from = range?.from ?? (months ? monthsSince(months) : '');
    return (sessionDates ?? []).filter((day) => day >= from && (!range || day <= range.to));
  }, [sessionDates, range, months]);

  // 동명이인 꼬리표 — 서버가 전체 명단 기준으로 매겨 준 값을 이름 묶음이 읽는 표로 옮긴다
  const sameNameTags = useMemo(
    () => new Map((entries ?? []).flatMap((entry) => (entry.sameNameTag ? [[entry.memberId, entry.sameNameTag] as const] : []))),
    [entries],
  );

  // 정렬 전환은 데이터가 통째로 와 있으므로 재요청 없이 클라이언트에서
  const sorted = useMemo(() => {
    if (!entries) return null;
    const shown = hideGuests ? entries.filter((entry) => !entry.isGuest) : entries;
    if (sortKey === 'sessions') return shown; // 서버 기본 정렬 = 출석순
    return [...shown].sort(
      (a, b) =>
        b.totalGames - a.totalGames ||
        b.totalSessions - a.totalSessions ||
        a.name.localeCompare(b.name, 'ko'),
    );
  }, [entries, sortKey, hideGuests]);
  const keyword = search.trim();
  const visible = useMemo(
    () => sorted?.map((entry, index) => ({ entry, rank: index + 1 })).filter(({ entry }) => matchesName(entry.name, keyword)) ?? null,
    [sorted, keyword],
  );

  return (
    <main className="fade-in mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-4 p-6">
      <InstallPrompt app="admin" />
      <header>
        <Link href="/admin" className="text-sm text-dim transition-opacity hover:opacity-70">
          ← 운영 화면
        </Link>
        <div className="mt-1 flex items-center justify-between gap-2">
          <h1 className="text-2xl font-bold">참여 랭킹</h1>
          {/* 매달 초 단톡방에 올리는 이달의 출석 글 만들기, 그 글로 준 콕 면제권 현황 */}
          <div className="flex shrink-0 gap-1.5">
            <button
              onClick={() => setNoticeOpen(true)}
              className="tap h-8 rounded-lg border border-line px-3 text-xs font-medium whitespace-nowrap text-dim"
            >
              출석 공지
            </button>
            <button
              onClick={() => setWaiversOpen(true)}
              className="tap h-8 rounded-lg border border-line px-3 text-xs font-medium whitespace-nowrap text-dim"
            >
              면제권
            </button>
          </div>
        </div>
        <p className="mt-1 text-xs text-faint">승패가 아니라 출석·게임 수 기준이에요</p>
      </header>

      <HistoryTabs current="ranking" />

      <div className="flex flex-wrap items-center gap-1.5">
        {PERIODS.map((period) => (
          <button
            key={period.label}
            onClick={() => {
              setRange(null);
              setMonths(period.months);
            }}
            className={`tap h-8 rounded-lg border px-3 text-xs font-medium ${
              !range && months === period.months ? 'border-court text-court' : 'border-line text-dim'
            }`}
          >
            {period.label}
          </button>
        ))}
        {/* 날짜 고르기 — 고른 뒤에는 버튼에 그 기간이 적힌다. 다시 누르면 바꾸고, 다른 기간 버튼을 누르면 풀린다 */}
        <button
          onClick={() => setPickerOpen(true)}
          className={`tap flex h-8 items-center gap-1 rounded-lg border px-3 text-xs font-medium ${
            range ? 'border-court text-court' : 'border-line text-dim'
          }`}
        >
          <CalendarIcon size={14} />
          {range ? rangeLabel(range) : '날짜 선택'}
        </button>
        {/* 폰에서는 이 둘이 함께 다음 줄 오른쪽으로 넘어간다 */}
        <div className="ml-auto flex gap-1.5">
          <button
            onClick={() => setHideGuests((hide) => !hide)}
            aria-pressed={hideGuests}
            className={`tap h-8 rounded-lg border px-3 text-xs font-medium whitespace-nowrap ${
              hideGuests ? 'border-court text-court' : 'border-line text-dim'
            }`}
          >
            게스트 제외
          </button>
          <button
            onClick={() => setSortKey((k) => (k === 'sessions' ? 'games' : 'sessions'))}
            className="tap h-8 rounded-lg bg-amber/10 px-3 text-xs font-medium whitespace-nowrap text-amber"
          >
            {sortKey === 'sessions' ? '출석순 ↓' : '게임순 ↓'}
          </button>
        </div>
      </div>

      <div className="relative">
        <span className="pointer-events-none absolute top-1/2 left-3.5 z-10 -translate-y-1/2 text-faint">
          <SearchIcon />
        </span>
        <ClearableInput
          autoComplete="off"
          enterKeyHint="search"
          aria-label="모임원 이름 검색"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="이름으로 검색"
          className="h-11 rounded-xl border border-line bg-panel pl-11 text-sm outline-none placeholder:text-faint focus:border-court"
          onClear={() => setSearch('')}
        />
      </div>

      {periodDays.length > 0 && <PeriodDays key={`${range?.from}-${range?.to}-${months}`} days={periodDays} />}

      {error && <p className="py-10 text-center text-sm text-coral">{error}</p>}
      {!error && sorted === null && (
        <p className="py-10 text-center text-sm text-dim">불러오는 중...</p>
      )}
      {sorted?.length === 0 && (
        <p className="py-10 text-center text-sm text-faint">
          {range ? '이 기간에는 출석 기록이 없어요' : '등록된 모임원이 없어요'}
        </p>
      )}

      {keyword && sorted && sorted.length > 0 && visible?.length === 0 && (
        <p className="py-10 text-center text-sm text-faint">검색 결과가 없어요</p>
      )}

      <SameNameTagsProvider value={sameNameTags}>
        <div className="flex flex-col gap-2">
          {visible?.map(({ entry, rank }) => (
            <Link
              key={entry.memberId}
              href={historyHref(`/admin/history/members/${entry.memberId}`, 'ranking', range ?? (months ? { months } : null))}
              className={`flex items-center gap-2 rounded-xl border bg-panel p-3 transition-colors hover:bg-panel2 ${
                entry.totalSessions === 0 ? 'border-line opacity-60' : 'border-line'
              }`}
            >
              <span
                // 100명부터는 세 자리 순위가 좁은 칸에서 줄바꿈된다 — 목록이 길 때만 칸을 넓혀 이름 자리를 아낀다
                className={`${(sorted?.length ?? 0) >= 100 ? 'w-8' : 'w-6'} shrink-0 text-center font-mono text-sm font-bold whitespace-nowrap ${
                  rank <= 3 && entry.totalSessions > 0 ? 'text-court' : 'text-faint'
                }`}
              >
                {rank}
              </span>
              <PersonName person={{ ...entry, id: entry.memberId }} nameClassName="min-w-0 truncate font-medium" crown guest="auto" />
              <span className="tabular ml-auto shrink-0 text-right font-mono text-xs text-dim">
                출석 {entry.totalSessions}회 · 게임 {entry.totalGames}판
                {entry.lastAttendedDate && (
                  <span className="block text-caption text-faint">
                    최근 {entry.lastAttendedDate}
                  </span>
                )}
              </span>
            </Link>
          ))}
        </div>
      </SameNameTagsProvider>

      {pickerOpen && (
        <DateRangeSheet
          initial={range}
          sessionDays={sessionDaySet}
          onApply={(picked) => {
            setRange(picked);
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
      {noticeOpen && <AttendanceNoticeSheet onClose={() => setNoticeOpen(false)} />}
      {waiversOpen && <WaiverListSheet onClose={() => setWaiversOpen(false)} />}
    </main>
  );
}

// 고른 기간에 모임이 열린 날 — 출석 횟수가 어느 날들을 센 것인지 요일과 함께 보여 준다
function PeriodDays({ days }: { days: string[] }) {
  const [open, setOpen] = useState<boolean | null>(null); // 직접 누르기 전에는 날 수에 따라 펴거나 접는다
  const shown = open ?? days.length <= FOLD_OVER;
  const byMonth = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const day of days) {
      const [year, month, date] = day.split('-').map(Number);
      const label = `${String(year).slice(2)}.${month}`;
      const text = `${date}(${WEEKDAYS[new Date(year, month - 1, date).getDay()]})`;
      groups.set(label, [...(groups.get(label) ?? []), text]);
    }
    return [...groups];
  }, [days]);

  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel px-3 py-2.5">
      <button
        onClick={() => setOpen(!shown)}
        aria-expanded={shown}
        className="flex items-center justify-between text-xs font-medium text-dim"
      >
        <span>이 기간 모임 {days.length}일</span>
        <span className="text-faint">{shown ? '접기' : '날짜 보기'}</span>
      </button>
      {shown &&
        byMonth.map(([label, texts]) => (
          <p key={label} className="flex gap-2 text-caption">
            <span className="tabular w-9 shrink-0 font-mono text-faint">{label}</span>
            <span className="tabular flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 text-dim">
              {texts.map((text) => (
                <span key={text} className="whitespace-nowrap">
                  {text}
                </span>
              ))}
            </span>
          </p>
        ))}
    </div>
  );
}

// 기간 고르기 달력 — 날짜를 두 번 눌러 시작일과 끝일을 정한다. 같은 날을 두 번 누르면 하루만
function DateRangeSheet({
  initial,
  sessionDays,
  onApply,
  onClose,
}: {
  initial: DateRange | null;
  sessionDays: Set<string>; // 모임이 있던 날 — 점으로 표시
  onApply: (range: DateRange) => void;
  onClose: () => void;
}) {
  const today = useMemo(todayKey, []);
  const [from, setFrom] = useState<string | null>(initial?.from ?? null);
  const [to, setTo] = useState<string | null>(initial?.to ?? null);
  // 고른 기간이 있으면 끝일이 있는 달부터, 없으면 이번 달부터 보여 준다
  const [view, setView] = useState<MonthView>(() => {
    const [year, month] = (initial?.to ?? today).split('-').map(Number);
    return { year, month };
  });
  const moveMonth = (delta: number) => setView((v) => shiftMonth(v, delta));
  const swipe = useMonthSwipe(moveMonth);

  // 첫 번째 누름 = 시작일, 두 번째 = 끝일(시작일보다 앞이면 둘을 바꾼다). 다 고른 뒤 또 누르면 처음부터
  const pick = (key: string) => {
    if (!from || to) {
      setFrom(key);
      setTo(null);
    } else if (key < from) {
      setTo(from);
      setFrom(key);
    } else {
      setTo(key);
    }
  };

  // 고른 기간 안의 모임 수 — 점이 찍힌 날을 센다
  const sessionCount = useMemo(() => {
    if (!from || !to) return 0;
    let count = 0;
    for (const day of sessionDays) if (day >= from && day <= to) count++;
    return count;
  }, [sessionDays, from, to]);

  return (
    <Sheet
      ariaLabel="기간 고르기"
      onClose={onClose}
      header={<h2 className="shrink-0 text-lg font-bold whitespace-nowrap text-court">기간 고르기</h2>}
      footer={
        <button
          onClick={() => from && to && onApply({ from, to })}
          disabled={!from || !to}
          className="h-13 w-full rounded-2xl bg-court text-body font-bold text-bg disabled:opacity-40"
        >
          {from && to ? '이 기간으로 보기' : '날짜를 골라주세요'}
        </button>
      }
    >
      <div className="flex items-center justify-between">
        <button onClick={() => moveMonth(-1)} aria-label="이전 달" className="h-11 w-11 rounded-xl bg-panel2 text-dim">
          ‹
        </button>
        <button
          onClick={() => {
            const [year, month] = today.split('-').map(Number);
            setView({ year, month });
          }}
          title="이번 달로"
          className="h-11 px-3 text-body font-bold"
        >
          {view.year}년 {view.month}월
        </button>
        <button onClick={() => moveMonth(1)} aria-label="다음 달" className="h-11 w-11 rounded-xl bg-panel2 text-dim">
          ›
        </button>
      </div>

      <div {...swipe} className="grid touch-pan-y grid-cols-7 gap-y-1 text-center">
        {WEEKDAYS.map((w, i) => (
          <span key={w} className={`pb-1 text-caption ${i === 0 ? 'text-coral' : i === 6 ? 'text-sky' : 'text-faint'}`}>
            {w}
          </span>
        ))}
        {monthCells(view).map((day, i) => {
          if (day === null) return <span key={`blank-${i}`} className="h-11" />;
          const key = dayKey(view.year, view.month, day);
          const future = key > today; // 아직 오지 않은 날은 기록이 없다
          const isEdge = key === from || key === to;
          const inRange = !!from && !!to && key > from && key < to;
          return (
            <button
              key={key}
              onClick={() => pick(key)}
              disabled={future}
              aria-pressed={isEdge}
              className={`relative flex h-11 items-center justify-center text-body-sm tabular ${
                isEdge
                  ? 'rounded-xl bg-court font-bold text-bg'
                  : inRange
                    ? 'bg-court/15 text-ink'
                    : future
                      ? 'text-faint opacity-50'
                      : key === today
                        ? 'font-bold text-amber'
                        : 'text-ink'
              }`}
            >
              {day}
              {sessionDays.has(key) && (
                <span className={`absolute bottom-1.5 h-1 w-1 rounded-full ${isEdge ? 'bg-bg' : 'bg-court'}`} aria-hidden />
              )}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col gap-1 rounded-xl bg-panel2 px-4 py-3">
        <p className="text-body-sm font-bold">
          {!from ? '시작일을 눌러주세요' : !to ? `${dayLabel(from)}부터` : rangeLabel({ from, to })}
        </p>
        <p className="text-caption text-dim">
          {!from
            ? '점이 찍힌 날이 모임이 있던 날이에요'
            : !to
              ? '끝일을 눌러주세요. 같은 날을 한 번 더 누르면 하루만 골라요'
              : sessionCount > 0
                ? `이 기간에 모임이 ${sessionCount}일 있었어요`
                : '이 기간에는 모임이 없었어요'}
        </p>
      </div>
    </Sheet>
  );
}
