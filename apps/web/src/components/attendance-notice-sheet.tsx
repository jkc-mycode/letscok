'use client';

import { IHistoryMonthlyAttendance } from '@letscok/shared-types';
import { useEffect, useMemo, useState } from 'react';
import { Sheet } from '@/components/sheet';
import { WEEKDAYS, shiftMonth, type MonthView } from '@/lib/calendar';
import { useApiQuery } from '@/lib/use-api-query';
import { useCopy } from '@/lib/use-copy';

const DEFAULT_MIN_COUNT = 10; // 다회 출석자 기준 횟수 — 모임이 적은 달에는 화면에서 낮춘다

const pad = (n: number) => String(n).padStart(2, '0');
const weekdayOf = (year: number, month: number, day: number) => WEEKDAYS[new Date(year, month - 1, day).getDay()];

type Row = { name: string; count: number };

// 단톡방에 올리는 글 — 달, 명단, 면제권 사용 기간만 바뀌고 나머지 문구는 고정이다
function noticeText(view: MonthView, mvps: Row[], regulars: Row[], eventIncluded: boolean): string {
  const next = shiftMonth(view, 1);
  const lastDay = new Date(next.year, next.month, 0).getDate();
  const useDay = (day: number) =>
    `${pad(next.year % 100)}년 ${pad(next.month)}월 ${pad(day)}일 (${weekdayOf(next.year, next.month, day)})`;
  const lines = (rows: Row[]) => (rows.length ? rows.map((row) => `@${row.name}  ${row.count}회`).join('\n') : '해당자 없음');
  return `🏸 ${pad(view.year % 100)}'${pad(view.month)} 이달의 출석🏸

안녕하세요!
${next.month === 12 ? '한 해의 마지막 달인 ' : ''}${next.month}월에도 활기찬 활동을 위해 ${view.month}월 다회 출석왕 및 혜택 공지합니다!

${view.month}월 한 달간 체육관을 열정으로 채워주신 회원들을 소개합니다!

🏆 MVP (셔틀콕 1회 면제권)
${lines(mvps)}
(ex. 기존 남 3개 / 여 2개 제출 → 0개 제출)

🔥 다회 출석자 (셔틀콕 1개 면제권)
${lines(regulars)}
(ex. 기존 남 3개 / 여 2개 제출 → 남 2개 / 여 1개 제출)

📌 출석 집계 기준 안내
정규 정모 기준 집계 
(수요일 비정기벙 및 야간벙은 출석 횟수에서 제외됩니다.)

이벤트 모임 안내 : 여복/남복데이 등 이벤트성 정모는 ${
    eventIncluded
      ? `기존 출석 집계에서 제외되나, ${view.month}월 출석 집계에 한해 포함하여 산정했습니다!`
      : '출석 횟수에서 제외됩니다.'
  }

📌 면제권 사용 안내
사용 기간 : ${useDay(1)} ~ ${useDay(lastDay)}

사용 방법 : 정모 참석 후 콕 제출 시 운영진에게 말씀해 주시면 차감해 드립니다. 
*기간 내 미사용 시 자동 소멸

${next.month}월도 많은 참여와 관심 부탁드립니다
파이팅!🤍`;
}

// 이달의 출석 공지 — 지난달 출석으로 MVP와 다회 출석자를 뽑아 단톡방에 붙여 넣을 글을 만든다
export function AttendanceNoticeSheet({ onClose }: { onClose: () => void }) {
  // 공지는 매달 초에 지난달 것을 올린다 — 지난달부터 보여 주고 이번 달까지만 넘길 수 있다
  const thisMonth = useMemo<MonthView>(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  }, []);
  const [view, setView] = useState<MonthView>(() => shiftMonth(thisMonth, -1));
  const isThisMonth = view.year === thisMonth.year && view.month === thisMonth.month;
  const { data, error } = useApiQuery<IHistoryMonthlyAttendance>(
    `/history/monthly-attendance?month=${view.year}-${pad(view.month)}`,
    '출석 기록을 불러오지 못했습니다.',
  );

  // 집계에서 뺀 모임(비정기벙·야간벙) — 앱은 모임 종류를 기록하지 않아 여기서 직접 고른다
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [minCount, setMinCount] = useState(DEFAULT_MIN_COUNT);
  const moveMonth = (delta: number) => {
    setView((v) => shiftMonth(v, delta));
    setExcluded(new Set());
  };
  const toggle = (id: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const generated = useMemo(() => {
    if (!data) return '';
    const counted = data.sessions.filter((session) => !excluded.has(session.id));
    const dateOf = new Map(counted.map((session) => [session.id, session.date]));
    // 면제권은 모임원 혜택이라 게스트는 뺀다. 같은 날 두 모임에 다 나와도 하루 1회(랭킹과 같은 기준)
    const rows = data.members
      .filter((member) => !member.isGuest)
      .map((member) => ({
        name: member.sameNameTag ? `${member.name} ${member.sameNameTag}` : member.name,
        count: new Set(member.sessionIds.flatMap((id) => dateOf.get(id) ?? [])).size,
      }))
      .filter((row) => row.count > 0)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko'));
    const mvps = rows.filter((row) => row.count === rows[0].count); // 1위가 동률이면 모두 MVP
    const regulars = rows.filter((row) => row.count >= minCount && row.count < rows[0].count);
    return noticeText(view, mvps, regulars, counted.some((session) => session.label));
  }, [data, excluded, minCount, view]);

  // 글 상자에서 고친 내용 — 달, 모임, 기준을 바꿔 글이 새로 만들어지면 버린다
  const [edited, setEdited] = useState<string | null>(null);
  useEffect(() => setEdited(null), [generated]);
  const text = edited ?? generated;
  const { copied, copy } = useCopy(text);

  return (
    <Sheet
      ariaLabel="이달의 출석 공지"
      onClose={onClose}
      dismissible={false}
      header={<h2 className="shrink-0 text-lg font-bold whitespace-nowrap text-court">이달의 출석 공지</h2>}
      footer={
        <div className="flex flex-col gap-1.5">
          {copied === 'failed' && (
            <p className="text-center text-caption text-coral">자동 복사가 막혔어요. 글 상자를 길게 눌러 전체 선택한 뒤 복사해 주세요</p>
          )}
          <button
            onClick={() => void copy()}
            disabled={!text}
            className="h-13 w-full rounded-2xl bg-court text-body font-bold text-bg disabled:opacity-40"
          >
            {copied === 'done' ? '복사했어요' : '공지 글 복사'}
          </button>
        </div>
      }
    >
      <div className="flex shrink-0 items-center justify-between">
        <button onClick={() => moveMonth(-1)} aria-label="이전 달" className="h-11 w-11 rounded-xl bg-panel2 text-dim">
          ‹
        </button>
        <p className="text-body font-bold">
          {view.year}년 {view.month}월
        </p>
        <button
          onClick={() => moveMonth(1)}
          disabled={isThisMonth}
          aria-label="다음 달"
          className="h-11 w-11 rounded-xl bg-panel2 text-dim disabled:opacity-40"
        >
          ›
        </button>
      </div>

      {error && <p className="py-6 text-center text-sm text-coral">{error}</p>}
      {!error && !data && <p className="py-6 text-center text-sm text-dim">불러오는 중...</p>}
      {data?.sessions.length === 0 && <p className="py-6 text-center text-sm text-faint">이 달에는 출석 기록이 없어요</p>}

      {data && data.sessions.length > 0 && (
        <>
          <div className="flex shrink-0 flex-col gap-1.5">
            <p className="text-caption text-dim">
              집계할 모임 {data.sessions.length - excluded.size}개 · 비정기벙이나 야간벙은 눌러서 빼 주세요
            </p>
            <div className="flex flex-wrap gap-1.5">
              {data.sessions.map((session) => {
                const [year, month, day] = session.date.split('-').map(Number);
                const on = !excluded.has(session.id);
                return (
                  <button
                    key={session.id}
                    onClick={() => toggle(session.id)}
                    aria-pressed={on}
                    className={`tap h-9 rounded-lg border px-2.5 text-xs font-medium whitespace-nowrap tabular ${
                      on ? 'border-court text-court' : 'border-line text-faint line-through'
                    }`}
                  >
                    {day}일({weekdayOf(year, month, day)}){session.label ? ` ${session.label}` : session.part ? ` ${session.part}부` : ''}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <p className="mr-auto text-body-sm">다회 출석자 기준</p>
            <button
              onClick={() => setMinCount((count) => Math.max(1, count - 1))}
              aria-label="기준 횟수 줄이기"
              className="h-9 w-9 rounded-lg bg-panel2 text-dim"
            >
              −
            </button>
            <span className="w-14 text-center text-body-sm font-bold tabular">{minCount}회 이상</span>
            <button
              onClick={() => setMinCount((count) => count + 1)}
              aria-label="기준 횟수 늘리기"
              className="h-9 w-9 rounded-lg bg-panel2 text-dim"
            >
              +
            </button>
          </div>

          <textarea
            value={text}
            onChange={(e) => setEdited(e.target.value)}
            rows={14}
            aria-label="공지 글"
            className="shrink-0 resize-none rounded-xl bg-panel2 p-3 text-caption leading-relaxed outline-none"
          />
          <p className="shrink-0 text-caption text-faint">
            글 상자에서 바로 고칠 수 있어요. 달이나 모임, 기준을 바꾸면 고친 내용은 새 글로 바뀌어요
          </p>
        </>
      )}
    </Sheet>
  );
}
