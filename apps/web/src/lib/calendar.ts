import { useRef, type TouchEvent } from 'react';

// 달력 팝업 공용 계산 — 달 칸, 달 넘기기, 좌우로 밀어 넘기기

export const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const SWIPE_MIN_PX = 50; // 달력 위에서 이만큼 옆으로 밀면 달을 넘긴다

export type MonthView = { year: number; month: number }; // month 는 1~12

const pad = (n: number) => String(n).padStart(2, '0');

// 'YYYY-MM-DD' — 서버의 모임 날짜와 같은 모양이라 글자 비교로 앞뒤를 가릴 수 있다
export const dayKey = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;

// 달력에서 고른 기간 — 'YYYY-MM-DD', 양 끝 포함. 하루만 고르면 from 과 to 가 같다
export type DateRange = { from: string; to: string };

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// 주소에서 읽은 값으로 기간을 만든다 — 모양이 다르거나 앞뒤가 바뀌었으면 기간 없음
export function parseDateRange(from: string | null, to: string | null): DateRange | null {
  return from && to && DAY_PATTERN.test(from) && DAY_PATTERN.test(to) && from <= to ? { from, to } : null;
}

// "11월 5일" — 올해가 아니면 "2025년 11월 5일"
export function dayLabel(key: string): string {
  const [year, month, day] = key.split('-').map(Number);
  return `${year === new Date().getFullYear() ? '' : `${year}년 `}${month}월 ${day}일`;
}

// "2026-10-20 (화)" — 모임 목록의 날짜 표기
export function dayWithWeekday(key: string): string {
  const [year, month, day] = key.split('-').map(Number);
  return `${key} (${WEEKDAYS[new Date(year, month - 1, day).getDay()]})`;
}

export const rangeLabel = ({ from, to }: DateRange) => (from === to ? dayLabel(from) : `${dayLabel(from)} ~ ${dayLabel(to)}`);

// 기기 시간 기준 오늘
export function todayKey(): string {
  const now = new Date();
  return dayKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

// 항상 6주(42칸) — 달마다 5주와 6주가 섞이면 달을 넘길 때 높이가 바뀐다. 그 달이 아닌 칸은 null
export function monthCells({ year, month }: MonthView): (number | null)[] {
  const firstWeekday = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();
  return Array.from({ length: 42 }, (_, i) => {
    const day = i - firstWeekday + 1;
    return day >= 1 && day <= daysInMonth ? day : null;
  });
}

export function shiftMonth({ year, month }: MonthView, delta: number): MonthView {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

// 좌우로 밀면 달 넘기기(왼쪽으로 밀면 다음 달) — 세로가 더 크면 무시한다(시트 끌어내리기와 스크롤 몫)
export function useMonthSwipe(onMove: (delta: number) => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (e: TouchEvent) => {
      const touch = e.touches[0];
      start.current = e.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
    },
    onTouchEnd: (e: TouchEvent) => {
      const from = start.current;
      start.current = null;
      if (!from) return;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - from.x;
      const dy = touch.clientY - from.y;
      if (Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy) * 1.5) onMove(dx < 0 ? 1 : -1);
    },
  };
}
