'use client';

import { IMemberSummary, MemberRole } from '@letscok/shared-types';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PersonName } from '@/components/badges';
import { Sheet } from '@/components/sheet';
import { WEEKDAYS, monthCells, shiftMonth, useMonthSwipe } from '@/lib/calendar';
import { useApiQuery } from '@/lib/use-api-query';

// 모임원 생일 캘린더 — 운영진 전용 명단(GET /members)의 생년월일로 그린다 (서버 변경 없음)
// 게스트는 생년월일을 받지 않는 정책이라 모임원만 나온다

const UPCOMING_DAYS = 30; // 아래 "다가오는 생일" 목록 범위

interface Birthday {
  member: IMemberSummary;
  month: number; // 1~12
  day: number;
}

const isLeapYear = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// 2월 29일생은 평년엔 2월 28일에 표시한다
function dayInYear(b: Birthday, year: number): number {
  return b.month === 2 && b.day === 29 && !isLeapYear(year) ? 28 : b.day;
}

function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

// 오늘부터 다음 생일까지 남은 날 수 (오늘이면 0)
function daysUntil(b: Birthday, today: Date): { days: number; date: Date } {
  let date = new Date(today.getFullYear(), b.month - 1, dayInYear(b, today.getFullYear()));
  if (date < today) {
    const next = today.getFullYear() + 1;
    date = new Date(next, b.month - 1, dayInYear(b, next));
  }
  return { days: Math.round((date.getTime() - today.getTime()) / 86_400_000), date };
}

function MemberLine({ member, note }: { member: IMemberSummary; note?: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg bg-panel2 px-3 py-2 text-sm">
      <PersonName person={member} />
      {note && <span className="ml-auto shrink-0 text-xs text-dim">{note}</span>}
    </div>
  );
}

export function BirthdayCalendarModal({ onClose }: { onClose: () => void }) {
  const today = useMemo(startOfToday, []);
  const { data: members, error } = useApiQuery<IMemberSummary[]>('/members', '명단을 불러오지 못했어요');
  const [view, setView] = useState({ year: today.getFullYear(), month: today.getMonth() + 1 });
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [slide, setSlide] = useState(0); // 마지막으로 넘긴 방향(1=다음 달, -1=이전 달) — 새 달이 그쪽에서 들어온다

  // 삭제·게스트·생년월일 없는 회원은 제외 (birthDate는 "YYYY-MM-DD")
  const birthdays = useMemo<Birthday[]>(
    () =>
      (members ?? [])
        .filter((m) => !m.deletedAt && !m.isGuest && m.birthDate)
        .map((m) => {
          const [, month, day] = (m.birthDate as string).split('-').map(Number);
          return { member: m, month, day };
        }),
    [members],
  );

  // 보고 있는 달의 날짜별 생일자
  const byDay = useMemo(() => {
    const map = new Map<number, IMemberSummary[]>();
    for (const b of birthdays) {
      if (b.month !== view.month) continue;
      const day = dayInYear(b, view.year);
      map.set(day, [...(map.get(day) ?? []), b.member]);
    }
    for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    return map;
  }, [birthdays, view]);

  const upcoming = useMemo(
    () =>
      birthdays
        .map((b) => ({ ...b, ...daysUntil(b, today) }))
        .filter((b) => b.days <= UPCOMING_DAYS)
        .sort((a, b) => a.days - b.days || a.member.name.localeCompare(b.member.name, 'ko')),
    [birthdays, today],
  );

  const cells = monthCells(view); // 항상 6주(42칸)
  const isThisMonth = view.year === today.getFullYear() && view.month === today.getMonth() + 1;

  const moveMonth = (delta: number) => {
    setSelectedDay(null);
    setSlide(delta);
    setView((v) => shiftMonth(v, delta));
  };
  const swipe = useMonthSwipe(moveMonth);

  const selected = selectedDay !== null ? (byDay.get(selectedDay) ?? []) : [];

  return (
    <Sheet
      ariaLabel="생일 캘린더"
      onClose={onClose}
      // 본문 높이 고정 — 날짜를 고르거나 월을 넘겨도 시트 크기가 변하지 않게
      bodyClassName="flex h-[min(78dvh,680px)] flex-col"
      header={
        <>
          <h2 className="shrink-0 text-lg font-bold whitespace-nowrap text-court">🎂 생일 캘린더</h2>
          <span className="text-xs text-faint">모임원 {birthdays.length}명</span>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {error && <p className="py-6 text-center text-sm text-coral">{error}</p>}
        {!error && members === null && <p className="py-6 text-center text-sm text-dim">불러오는 중...</p>}

        {members !== null && (
          <>
            {/* 월 이동 */}
            <div className="flex items-center justify-between">
              <button onClick={() => moveMonth(-1)} className="h-9 w-9 rounded-lg bg-panel2 text-dim">
                ‹
              </button>
              <button
                onClick={() => {
                  setSelectedDay(null);
                  setSlide(0);
                  setView({ year: today.getFullYear(), month: today.getMonth() + 1 });
                }}
                title="이번 달로"
                className="font-bold"
              >
                {view.year}년 {view.month}월
              </button>
              <button onClick={() => moveMonth(1)} className="h-9 w-9 rounded-lg bg-panel2 text-dim">
                ›
              </button>
            </div>

            {/* 달력 — 칸엔 첫 사람 이름만, 같은 날 여러 명이면 +N. 좌우로 밀면 달 넘기기
                세로가 더 크면 무시 — 시트 끌어내리기·스크롤 몫 */}
            <motion.div
              key={`${view.year}-${view.month}`}
              initial={slide ? { x: slide * 24, opacity: 0 } : false}
              animate={{ x: 0, opacity: 1 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              {...swipe}
              className="grid touch-pan-y grid-cols-7 gap-1 text-center"
            >
              {WEEKDAYS.map((w, i) => (
                <span
                  key={w}
                  className={`pb-1 text-caption ${i === 0 ? 'text-coral' : i === 6 ? 'text-sky' : 'text-faint'}`}
                >
                  {w}
                </span>
              ))}
              {cells.map((day, i) => {
                if (day === null) return <span key={`blank-${i}`} className="min-h-12" />; // 빈 주도 높이를 차지해야 6주 고정이 된다
                const people = byDay.get(day) ?? [];
                const isToday = isThisMonth && day === today.getDate();
                return (
                  <button
                    key={day}
                    onClick={() => people.length > 0 && setSelectedDay(day === selectedDay ? null : day)}
                    disabled={people.length === 0}
                    // 오늘 표시는 ring 대신 테두리 — ring은 상자 바깥에 그려져 스크롤 영역 가장자리(토요일 칸)에서 잘린다
                    className={`flex min-h-12 flex-col items-center gap-0.5 rounded-lg border px-0.5 py-1 ${
                      selectedDay === day
                        ? 'border-court bg-court/15'
                        : isToday
                          ? `border-amber ${people.length > 0 ? 'bg-court/5' : ''}`
                          : people.length > 0
                            ? 'border-court/30 bg-court/5'
                            : 'border-transparent'
                    }`}
                  >
                    {/* 날짜 칸은 7칸이라 좁다 — 디자인 시스템의 12px 하한에서 예외로 10·11px(생일자가 여럿이면 넘치지 않게) */}
                    <span className={`text-[11px] ${isToday ? 'font-bold text-amber' : 'text-dim'}`}>{day}</span>
                    {people.length > 0 && (
                      <span className="w-full truncate text-[10px] font-medium leading-tight text-court">
                        {people[0].name}
                        {people.length > 1 && <span className="text-faint"> +{people.length - 1}</span>}
                      </span>
                    )}
                  </button>
                );
              })}
            </motion.div>

            {/* 아래 칸 하나 — 평소엔 다가오는 생일, 날짜를 고르면 같은 자리에 그날 생일자. 넘치면 이 칸만 스크롤 */}
            <div className="flex min-h-24 flex-1 flex-col gap-1.5 border-t border-line pt-3 scroll-area">
              {selectedDay !== null ? (
                <>
                  <div className="flex items-center">
                    <p className="text-xs font-bold text-court">
                      {view.month}월 {selectedDay}일 생일 {selected.length}명
                    </p>
                    <button onClick={() => setSelectedDay(null)} className="tap ml-auto text-xs text-dim">
                      ← 다가오는 생일
                    </button>
                  </div>
                  {selected.map((m) => (
                    <MemberLine key={m.id} member={m} />
                  ))}
                </>
              ) : (
                <>
                  <p className="text-xs font-bold text-dim">다가오는 생일 ({UPCOMING_DAYS}일 안)</p>
                  {upcoming.length === 0 && <p className="text-xs text-faint">한 달 안에 생일인 모임원이 없어요</p>}
                  {upcoming.map((b) => (
                    <MemberLine
                      key={b.member.id}
                      member={b.member}
                      note={`${b.date.getMonth() + 1}/${b.date.getDate()} · ${
                        b.days === 0 ? '오늘 🎂' : b.days === 1 ? '내일' : `${b.days}일 뒤`
                      }`}
                    />
                  ))}
                  <p className="pt-1 text-caption text-faint">게스트는 생년월일을 받지 않아 표시되지 않아요.</p>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

// ===== 생일 축하 — 운영 화면을 열 때 오늘이 모임장·운영진의 생일이면 화면 가득 축하 문구와 폭죽을 띄운다 =====

const BIRTHDAY_OFF_KEY = 'letscok-birthday-off'; // [오늘은 그만 보기]를 누른 날짜 — 이 기기에서 그날은 다시 뜨지 않는다
const SHOW_MS = 8000; // 축하 화면이 떠 있는 시간 — 그 전에 아무 데나 누르면 닫힌다
const BURSTS = 14;
const BURST_GAP_MS = 430;
const RISE_MS = 520; // 불꽃이 아래에서 솟아오르는 시간
const FIREWORK_COLORS = ['--color-gold', '--color-court', '--color-pink', '--color-sky', '--color-amber', '--color-violet'];

const localDayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number; // 터진 시각(ms)
  life: number; // 사라지기까지(ms)
  color: string;
  twinkle: number; // 끝에서 깜빡이는 박자 — 0이면 깜빡이지 않는다
}

// 아래에서 솟아올라 두 겹으로 터지는 폭죽 — 축하 화면이 떠 있는 동안 화면 곳곳에서 이어진다
function Fireworks() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const ratio = window.devicePixelRatio || 1;
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.scale(ratio, ratio);
    ctx.lineCap = 'round';
    const root = document.documentElement;
    const style = getComputedStyle(root);
    const colors = FIREWORK_COLORS.map((name) => style.getPropertyValue(name).trim());
    // 어두운 바탕에서는 겹친 불꽃이 더 밝게 빛난다. 밝은 바탕에서는 색이 날아가므로 그대로 그린다
    ctx.globalCompositeOperation = root.dataset.theme === 'light' ? 'source-over' : 'lighter';
    const reach = Math.min(width, height) * 0.017; // 화면이 작으면 작게 퍼진다

    // 터질 자리와 시각을 미리 정한다 — 화면을 세 칸으로 나눠 돌아가며, 처음 셋은 한꺼번에
    const bursts = Array.from({ length: BURSTS }, (_, i) => ({
      at: (i < 3 ? i * 140 : (i - 2) * BURST_GAP_MS) + Math.random() * 160,
      x: width * (0.1 + (((i * 2) % 3) + Math.random()) * 0.8 / 3),
      y: height * (0.12 + Math.random() * 0.4),
      color: colors[i % colors.length],
      accent: colors[(i + 2) % colors.length],
      fired: false,
    }));
    const sparks: Spark[] = [];
    const startedAt = performance.now();
    let last = startedAt;
    let frame = 0;

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const step = Math.min(32, now - last) / 16.7; // 화면 주사율이 달라도 같은 빠르기
      last = now;
      ctx.clearRect(0, 0, width, height);
      for (const burst of bursts) {
        if (burst.fired || elapsed < burst.at) continue;
        const rise = (elapsed - burst.at) / RISE_MS;
        if (rise < 1) {
          // 솟아오르는 줄기 — 위로 갈수록 느려진다
          const eased = 1 - (1 - rise) ** 3;
          const y = height - (height - burst.y) * eased;
          ctx.globalAlpha = 0.9 - rise * 0.5;
          ctx.strokeStyle = burst.color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(burst.x, y + 26 * (1 - rise));
          ctx.lineTo(burst.x, y);
          ctx.stroke();
          continue;
        }
        burst.fired = true;
        // 바깥 겹은 크게, 안쪽 겹은 다른 색으로 작게
        for (const ring of [
          { count: 64, speed: 1, color: burst.color },
          { count: 32, speed: 0.55, color: burst.accent },
        ]) {
          for (let i = 0; i < ring.count; i++) {
            const angle = (Math.PI * 2 * i) / ring.count + Math.random() * 0.1;
            const speed = reach * ring.speed * (0.75 + Math.random() * 0.25);
            sparks.push({
              x: burst.x,
              y: burst.y,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed,
              born: now,
              life: 1300 + Math.random() * 700,
              color: ring.color,
              twinkle: Math.random() < 0.35 ? 60 + Math.random() * 60 : 0,
            });
          }
        }
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const spark = sparks[i];
        const age = (now - spark.born) / spark.life;
        if (age >= 1) {
          sparks.splice(i, 1);
          continue;
        }
        const fromX = spark.x;
        const fromY = spark.y;
        spark.vx *= 0.962 ** step;
        spark.vy = spark.vy * 0.962 ** step + 0.04 * step; // 느려지면서 살짝 가라앉는다
        spark.x += spark.vx * step;
        spark.y += spark.vy * step;
        const blink = spark.twinkle && age > 0.55 ? (Math.floor(now / spark.twinkle) % 2 ? 1 : 0.15) : 1;
        ctx.globalAlpha = (1 - age) ** 1.3 * blink;
        ctx.strokeStyle = spark.color;
        ctx.lineWidth = 2.2 - age;
        ctx.beginPath();
        ctx.moveTo(fromX - spark.vx * 3, fromY - spark.vy * 3); // 지나온 쪽으로 꼬리
        ctx.lineTo(spark.x, spark.y);
        ctx.stroke();
      }
      if (sparks.length > 0 || bursts.some((burst) => !burst.fired)) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />;
}

// 한 글자씩 아래에서 올라오는 큰 글자
function RisingText({ text, delay, className }: { text: string; delay: number; className: string }) {
  return (
    <span aria-label={text} className={`block ${className}`}>
      {[...text].map((char, i) => (
        <motion.span
          key={i}
          aria-hidden
          initial={{ opacity: 0, y: '0.5em' }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: delay + i * 0.05, duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }}
          className="inline-block whitespace-pre"
        >
          {char}
        </motion.span>
      ))}
    </span>
  );
}

export function BirthdayCelebration() {
  const today = useMemo(startOfToday, []);
  const { data: members } = useApiQuery<IMemberSummary[]>('/members', '명단을 불러오지 못했어요');
  const names = useMemo(
    () =>
      (members ?? [])
        .filter((m) => !m.deletedAt && m.birthDate && m.role !== MemberRole.MEMBER)
        .filter((m) => {
          const [, month, day] = (m.birthDate as string).split('-').map(Number);
          return month === today.getMonth() + 1 && dayInYear({ member: m, month, day }, today.getFullYear()) === today.getDate();
        })
        .map((m) => m.name)
        .sort((a, b) => a.localeCompare(b, 'ko')),
    [members, today],
  );

  const [open, setOpen] = useState(true);
  // 움직임 줄이기를 켠 기기에서는 폭죽 없이 문구만
  const calm = useMemo(() => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  const off = useMemo(() => {
    try {
      return localStorage.getItem(BIRTHDAY_OFF_KEY) === localDayKey(today);
    } catch {
      return false;
    }
  }, [today]);
  const show = names.length > 0 && !off;
  useEffect(() => {
    if (!show) return;
    const timer = setTimeout(() => setOpen(false), SHOW_MS);
    return () => clearTimeout(timer);
  }, [show]);
  const stopToday = () => {
    try {
      localStorage.setItem(BIRTHDAY_OFF_KEY, localDayKey(today));
    } catch {
      // 저장이 막힌 기기에서는 이번만 닫는다
    }
    setOpen(false);
  };
  if (!show) return null;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="status"
          onClick={() => setOpen(false)}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4 }}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden bg-bg/85 px-6 text-center backdrop-blur-sm select-none"
        >
          {!calm && <Fireworks />}
          <div className="relative flex flex-col items-center gap-[2vh]">
            <motion.p
              initial={{ opacity: 0, letterSpacing: '0.1em' }}
              animate={{ opacity: 1, letterSpacing: '0.45em' }}
              transition={{ duration: 1.2, ease: 'easeOut' }}
              className="pl-[0.45em] text-[clamp(0.75rem,2.6vw,1.25rem)] font-bold text-gold"
            >
              HAPPY BIRTHDAY
            </motion.p>
            <p className="leading-[1.15] font-bold break-keep">
              {names.map((name, i) => (
                <RisingText key={name + i} text={name} delay={0.25 + i * 0.15} className="text-[clamp(3.5rem,17vw,9.5rem)] text-ink" />
              ))}
              <RisingText
                text="생일 축하해요"
                delay={0.55 + names.length * 0.15}
                className="mt-[1vh] text-[clamp(2.25rem,11vw,6rem)] text-gold"
              />
            </p>
          </div>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 1.6, duration: 0.6 }}
            className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 pb-[max(1.5rem,env(safe-area-inset-bottom))]"
          >
            <button
              onClick={(e) => {
                e.stopPropagation();
                stopToday();
              }}
              className="h-10 rounded-xl border border-line bg-panel/80 px-4 text-body-sm whitespace-nowrap text-dim"
            >
              오늘은 그만 보기
            </button>
            <p className="text-caption text-faint">화면을 누르면 닫혀요</p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
