'use client';

import {
  IHistoryMonthlyAttendance,
  IMember,
  ISaveShuttleWaiverDto,
  IShuttleWaiver,
  IWaiverUsableDay,
  LiveTopic,
  MemberRole,
  ShuttleWaiverKind,
  matchesName,
} from '@letscok/shared-types';
import { useEffect, useMemo, useState } from 'react';
import { ClearableInput } from '@/components/clearable-input';
import { ConfirmButton } from '@/components/confirm-button';
import { Sheet } from '@/components/sheet';
import { KIND_LABEL, REASON_LABEL, WaiverForm, defaultWaiver, waiverPeriodLabel } from '@/components/waiver-form';
import { api, ApiError } from '@/lib/api';
import { WEEKDAYS, dayKey, shiftMonth, todayKey, type MonthView } from '@/lib/calendar';
import { useApiQuery } from '@/lib/use-api-query';
import { useCopy } from '@/lib/use-copy';
import { useLiveRefresh } from '@/lib/use-live-refresh';
import { useMemberSearch } from '@/lib/use-member-search';

const DEFAULT_MIN_COUNT = 10; // 다회 출석자 기준 횟수 — 모임이 적은 달에는 화면에서 낮춘다

const pad = (n: number) => String(n).padStart(2, '0');
const weekdayOf = (year: number, month: number, day: number) => WEEKDAYS[new Date(year, month - 1, day).getDay()];

type Row = { memberId: string; name: string; count: number };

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

  // 공지에 올릴 사람 — 글과 면제권 발급이 같은 명단을 쓴다
  const picked = useMemo(() => {
    if (!data) return null;
    const counted = data.sessions.filter((session) => !excluded.has(session.id));
    const dateOf = new Map(counted.map((session) => [session.id, session.date]));
    // 면제권은 모임원 혜택이라 게스트와 모임장·운영진은 뺀다. 같은 날 두 모임에 다 나와도 하루 1회(랭킹과 같은 기준)
    // 역할이 없는 응답(서버가 아직 옛 버전)에서는 아무도 빼지 않는다 — 명단이 통째로 비는 것을 막는다
    const staff = (role?: MemberRole) => role === MemberRole.LEADER || role === MemberRole.MANAGER;
    const rows = data.members
      .filter((member) => !member.isGuest && !staff(member.role))
      .map((member) => ({
        memberId: member.memberId,
        name: member.sameNameTag ? `${member.name} ${member.sameNameTag}` : member.name,
        count: new Set(member.sessionIds.flatMap((id) => dateOf.get(id) ?? [])).size,
      }))
      .filter((row) => row.count > 0)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ko'));
    const mvps = rows.filter((row) => row.count === rows[0].count); // 1위가 동률이면 모두 MVP
    const regulars = rows.filter((row) => row.count >= minCount && row.count < rows[0].count);
    return { mvps, regulars, eventIncluded: counted.some((session) => session.label) };
  }, [data, excluded, minCount]);
  const generated = useMemo(
    () => (picked ? noticeText(view, picked.mvps, picked.regulars, picked.eventIncluded) : ''),
    [picked, view],
  );

  // 글 상자에서 고친 내용 — 달, 모임, 기준을 바꿔 글이 새로 만들어지면 버린다
  const [edited, setEdited] = useState<string | null>(null);
  useEffect(() => setEdited(null), [generated]);
  const text = edited ?? generated;
  const { copied, copy } = useCopy(text);

  // 면제권 발급 — 공지의 사용 기간(다음 달 한 달)으로, MVP는 하루 면제, 다회 출석자는 1개 면제
  // 글 상자에서 이름을 손으로 고친 것은 반영되지 않는다(위 명단 그대로 발급)
  const useMonth = shiftMonth(view, 1);
  const { data: issued, setData: setIssued } = useApiQuery<IShuttleWaiver[]>(
    `/waivers?month=${useMonth.year}-${pad(useMonth.month)}`,
    '면제권을 불러오지 못했습니다.',
  );
  const [issuing, setIssuing] = useState(false);
  const [issueNote, setIssueNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setIssueNote(null), [generated]);
  const grantCount = picked ? picked.mvps.length + picked.regulars.length : 0;
  const issue = async () => {
    if (!picked) return;
    setIssuing(true);
    try {
      const waivers = await api<IShuttleWaiver[]>('/waivers/issue', {
        method: 'POST',
        admin: true,
        body: {
          validFrom: dayKey(useMonth.year, useMonth.month, 1),
          validUntil: dayKey(useMonth.year, useMonth.month, new Date(useMonth.year, useMonth.month, 0).getDate()),
          grants: [
            ...picked.mvps.map((row) => ({ memberId: row.memberId, kind: ShuttleWaiverKind.FULL })),
            ...picked.regulars.map((row) => ({ memberId: row.memberId, kind: ShuttleWaiverKind.ONE })),
          ],
        },
      });
      setIssued(waivers);
      setIssueNote({ ok: true, text: `하루 면제 ${picked.mvps.length}명, 콕 1개 면제 ${picked.regulars.length}명에게 발급했어요` });
    } catch (e) {
      setIssueNote({ ok: false, text: e instanceof ApiError ? e.message : '발급하지 못했습니다.' });
    } finally {
      setIssuing(false);
    }
  };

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
            <span className="w-20 text-center text-body-sm font-bold whitespace-nowrap tabular">{minCount}회 이상</span>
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

          <div className="flex shrink-0 items-center gap-2 rounded-xl bg-panel2 px-3 py-2.5">
            <p className={`min-w-0 flex-1 text-caption break-keep ${issueNote ? (issueNote.ok ? 'text-court' : 'text-coral') : 'text-dim'}`}>
              {issueNote?.text ??
                (issued?.length
                  ? `${useMonth.month}월 면제권이 ${issued.length}명에게 발급되어 있어요. 다시 누르면 위 명단으로 맞춰요`
                  : `위 명단 ${grantCount}명에게 ${useMonth.month}월에 쓸 면제권을 발급해요`)}
            </p>
            <button
              onClick={() => void issue()}
              disabled={issuing || grantCount === 0}
              className="tap h-9 shrink-0 rounded-lg border border-court/50 px-3 text-xs font-bold whitespace-nowrap text-court disabled:opacity-40"
            >
              {issuing ? '발급 중...' : issued?.length ? '다시 발급' : '면제권 발급'}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

// 면제권 직접 주기 — 받을 사람을 이름으로 찾아 고르고, 이유·종류·사용 기간을 정한다(대회 상품 등 공지 명단 밖에서 주는 경우)
// 주고 나서도 열어 둔다 — 대회 미니게임처럼 여러 사람에게 연달아 줄 때 받을 사람과 쿠폰 번호만 새로 넣는다
function WaiverGrantPanel({ today, onGranted, onClose }: { today: string; onGranted: (waiver: IShuttleWaiver) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [member, setMember] = useState<IMember | null>(null);
  const results = useMemberSearch(query, { admin: true, enabled: !member });
  const grant = async (value: ISaveShuttleWaiverDto) => {
    if (!member) return;
    onGranted(await api<IShuttleWaiver>('/waivers', { method: 'POST', admin: true, body: { memberId: member.id, ...value } }));
    setMember(null);
    setQuery('');
  };

  return (
    <div className="flex shrink-0 flex-col gap-2.5 rounded-xl border border-line p-3">
      {member ? (
        <div className="flex items-center gap-2 text-sm">
          <span className="w-9 shrink-0 text-caption text-dim">대상</span>
          <span className="min-w-0 truncate font-bold">{member.name}</span>
          {member.birthDate && <span className="shrink-0 text-caption text-dim">{member.birthDate}</span>}
          <button onClick={() => setMember(null)} className="tap ml-auto h-8 shrink-0 rounded-lg border border-line px-2 text-xs text-dim">
            바꾸기
          </button>
        </div>
      ) : (
        <>
          <ClearableInput
            autoFocus
            autoComplete="off"
            enterKeyHint="search"
            aria-label="받을 사람 이름 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery('')}
            placeholder="받을 사람 이름으로 검색"
            className="h-11 rounded-xl border border-line bg-panel px-3 text-sm outline-none placeholder:text-faint focus:border-court"
          />
          {results.length > 0 && (
            <div className="flex max-h-44 shrink-0 flex-col gap-1 overflow-y-auto">
              {results.map((found) => (
                <button
                  key={found.id}
                  onClick={() => setMember(found)}
                  className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg bg-panel2 px-3 text-left text-sm"
                >
                  <span className="min-w-0 truncate font-medium">{found.name}</span>
                  <span className="shrink-0 text-caption text-dim">{found.isGuest ? '게스트' : (found.birthDate ?? '')}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <WaiverForm
        initial={defaultWaiver(today)}
        submitLabel="면제권 주기"
        cancelLabel="닫기"
        disabledReason={member ? null : '받을 사람을 골라주세요'}
        onSubmit={grant}
        onCancel={onClose}
      />
    </div>
  );
}

// 콕 면제권 현황 팝업 — 랭킹과 대회 화면에서 화면을 떠나지 않고 연다
export function WaiverListSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet
      ariaLabel="콕 면제권"
      onClose={onClose}
      width="sm:max-w-2xl" // 목록 줄이 넓은 화면에서 한 줄에 들어가게(면제권 페이지와 같은 폭)
      header={<h2 className="shrink-0 text-lg font-bold whitespace-nowrap text-court">콕 면제권</h2>}
    >
      <WaiverList />
    </Sheet>
  );
}

// 면제권 목록의 상태 필터 — 기간이 지난 미사용은 '소멸'로 따로 센다
type WaiverState = 'UNUSED' | 'USED' | 'EXPIRED';
const STATE_FILTERS: { key: WaiverState | 'ALL'; label: string }[] = [
  { key: 'ALL', label: '전체' },
  { key: 'UNUSED', label: '미사용' },
  { key: 'USED', label: '사용' },
  { key: 'EXPIRED', label: '소멸' },
];
const STATE_ORDER: Record<WaiverState, number> = { UNUSED: 0, USED: 1, EXPIRED: 2 }; // 아직 쓸 수 있는 것부터
const compact = (text: string) => text.replace(/[\s-]/g, '').toUpperCase(); // 쿠폰 번호는 "sc004"·"SC 004"처럼 쳐도 찾게

// 콕 면제권 현황 — 그 달에 쓸 수 있는 면제권을 누가 왜 받았고 썼는지. 팝업과 면제권 페이지가 같이 쓴다
export function WaiverList() {
  const today = useMemo(todayKey, []);
  const [view, setView] = useState<MonthView>(() => {
    const [year, month] = today.split('-').map(Number);
    return { year, month };
  });
  const { data: waivers, error, setData: setWaivers, reload } = useApiQuery<IShuttleWaiver[]>(
    `/waivers?month=${view.year}-${pad(view.month)}`,
    '면제권을 불러오지 못했습니다.',
  );
  // 다른 운영진이 주거나 고치거나 지우거나 사용을 기록하면 목록을 다시 읽는다 — 같은 면제권을 두 번 주지 않게
  useLiveRefresh(LiveTopic.WAIVERS, reload);
  // 사용 취소 — 모임이 끝났거나 그 사람이 퇴장해서 관제판에서 되돌릴 수 없을 때 여기서 미사용으로 돌린다
  const [cancelError, setCancelError] = useState<string | null>(null);
  // 뒤늦게 사용 기록 — 관제판에서 놓쳤거나 잘못 취소했을 때. 미사용 줄을 누르면 그 사람이 기간 안에 나온 날이 펼쳐지고, 날짜를 고르면 그날 쓴 것으로 기록한다
  const [picking, setPicking] = useState<{ waiverId: string; days: IWaiverUsableDay[] | null } | null>(null);
  // 직접 주기 — 준 면제권의 사용 기간이 보고 있는 달에 걸치면 목록에 바로 넣는다
  const [granting, setGranting] = useState(false);
  const [granted, setGranted] = useState<string | null>(null);
  // 고치기와 지우기 — 잘못 준 면제권을 모임원 관리까지 가지 않고 이 목록에서 바로잡는다
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => {
    setCancelError(null);
    setPicking(null);
    setEditing(null);
    setGranted(null);
  }, [view]);
  const monthFirst = dayKey(view.year, view.month, 1);
  const monthLast = dayKey(view.year, view.month, new Date(view.year, view.month, 0).getDate());
  // 이달 생일자에게 주기 — 자동 지급을 시작하기 전의 달이나 뒤늦게 생년월일을 등록한 사람용. 보고 있는 달이 이번 달일 때만 보인다
  const thisMonth = today.startsWith(`${view.year}-${pad(view.month)}`);
  const [birthdayBusy, setBirthdayBusy] = useState(false);
  const issueBirthdays = async () => {
    setBirthdayBusy(true);
    setCancelError(null);
    try {
      const issued = await api<IShuttleWaiver[]>('/waivers/birthdays', { method: 'POST', admin: true });
      const ids = new Set(issued.map((waiver) => waiver.id));
      const added = issued.filter((waiver) => !waivers?.some((w) => w.id === waiver.id)).length;
      setWaivers((prev) => (prev ? [...prev.filter((waiver) => !ids.has(waiver.id)), ...issued] : prev));
      setGranted(
        added > 0 ? `이달 생일자 ${added}명에게 하루 면제를 주었어요` : issued.length > 0 ? '이달 생일자는 이미 모두 받았어요' : '이달이 생일인 모임원이 없어요',
      );
    } catch (e) {
      setCancelError(e instanceof ApiError ? e.message : '생일 면제권을 주지 못했습니다.');
    } finally {
      setBirthdayBusy(false);
    }
  };
  const onGranted = (waiver: IShuttleWaiver) => {
    if (waiver.validFrom <= monthLast && waiver.validUntil >= monthFirst) setWaivers((prev) => (prev ? [...prev, waiver] : prev));
    setGranted(`${waiver.name} 님에게 ${REASON_LABEL[waiver.reason]} ${KIND_LABEL[waiver.kind]}${waiver.couponNo ? ` ${waiver.couponNo}` : ''}(${waiverPeriodLabel(waiver)})를 주었어요`);
  };
  const update = async (id: string, value: ISaveShuttleWaiverDto) => {
    const saved = await api<IShuttleWaiver>(`/waivers/${id}`, { method: 'PATCH', admin: true, body: value });
    // 기간을 고쳐 보고 있는 달을 벗어나면 목록에서 뺀다
    const shown = saved.validFrom <= monthLast && saved.validUntil >= monthFirst;
    setWaivers((prev) => prev?.flatMap((waiver) => (waiver.id !== id ? [waiver] : shown ? [saved] : [])) ?? prev);
    setEditing(null);
  };
  const remove = async (id: string) => {
    setCancelError(null);
    try {
      await api(`/waivers/${id}`, { method: 'DELETE', admin: true });
      setWaivers((prev) => prev?.filter((waiver) => waiver.id !== id) ?? prev);
    } catch (e) {
      setCancelError(e instanceof ApiError ? e.message : '지우지 못했습니다.');
    }
  };
  const openDays = async (waiver: IShuttleWaiver) => {
    setCancelError(null);
    setEditing(null);
    if (picking?.waiverId === waiver.id) return setPicking(null);
    setPicking({ waiverId: waiver.id, days: null });
    try {
      const days = await api<IWaiverUsableDay[]>(`/waivers/${waiver.id}/usable-days`, { admin: true });
      setPicking((prev) => (prev?.waiverId === waiver.id ? { waiverId: waiver.id, days } : prev));
    } catch (e) {
      setPicking(null);
      setCancelError(e instanceof ApiError ? e.message : '출석한 날을 불러오지 못했습니다.');
    }
  };
  const markUsed = async (attendanceId: string) => {
    setCancelError(null);
    try {
      // 누른 줄의 면제권으로 기록한다 — 번호를 안 보내면 서버가 먼저 끝나는 다른 장을 고를 수 있다
      const used = await api<IShuttleWaiver>(`/attendances/${attendanceId}/waiver?waiverId=${picking?.waiverId ?? ''}`, { method: 'POST', admin: true });
      setWaivers((prev) => prev?.map((w) => (w.id === used.id ? used : w)) ?? prev);
      setPicking(null);
    } catch (e) {
      setCancelError(e instanceof ApiError ? e.message : '사용 기록에 실패했습니다.');
    }
  };
  const cancelUse = async (waiver: IShuttleWaiver) => {
    setCancelError(null);
    try {
      await api(`/attendances/${waiver.usedAttendanceId}/waiver?waiverId=${waiver.id}`, { method: 'DELETE', admin: true });
      setWaivers((prev) => prev?.map((w) => (w.id === waiver.id ? { ...w, usedDate: null, usedAttendanceId: null } : w)) ?? prev);
    } catch (e) {
      setCancelError(e instanceof ApiError ? e.message : '사용 취소에 실패했습니다.');
    }
  };
  // 찾기 — 이름(초성 가능)이나 쿠폰 번호로 찾고 상태로 거른다. 달을 넘겨도 그대로 둔다(한 사람의 면제권을 달마다 볼 때)
  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState<WaiverState | 'ALL'>('ALL');
  const stateOf = (waiver: IShuttleWaiver): WaiverState =>
    waiver.usedDate ? 'USED' : waiver.validUntil < today ? 'EXPIRED' : 'UNUSED';
  const q = query.trim();
  const found = (waivers ?? []).filter(
    (waiver) => matchesName(waiver.name, q) || (compact(q) !== '' && compact(waiver.couponNo ?? '').includes(compact(q))),
  );
  const stateCount = (key: WaiverState | 'ALL') => (key === 'ALL' ? found.length : found.filter((w) => stateOf(w) === key).length);
  // 미사용 먼저, 그 안에서 이름순 — 한 사람의 여러 장이 붙어 보인다
  const shown = found
    .filter((waiver) => stateFilter === 'ALL' || stateOf(waiver) === stateFilter)
    .sort(
      (a, b) =>
        STATE_ORDER[stateOf(a)] - STATE_ORDER[stateOf(b)] ||
        a.name.localeCompare(b.name, 'ko') ||
        a.validFrom.localeCompare(b.validFrom),
    );

  return (
    <>
      <div className="flex shrink-0 items-center justify-between">
        <button onClick={() => setView((v) => shiftMonth(v, -1))} aria-label="이전 달" className="h-11 w-11 rounded-xl bg-panel2 text-dim">
          ‹
        </button>
        <p className="text-body font-bold">
          {view.year}년 {view.month}월
        </p>
        <button onClick={() => setView((v) => shiftMonth(v, 1))} aria-label="다음 달" className="h-11 w-11 rounded-xl bg-panel2 text-dim">
          ›
        </button>
      </div>

      {granting ? (
        <WaiverGrantPanel today={today} onGranted={onGranted} onClose={() => setGranting(false)} />
      ) : (
        <div className="flex shrink-0 gap-2">
          <button
            onClick={() => {
              setGranted(null);
              setGranting(true);
            }}
            className="tap h-11 min-w-0 flex-1 rounded-xl border border-court/40 text-sm font-bold whitespace-nowrap text-court"
          >
            + 직접 주기
          </button>
          {thisMonth && (
            <button
              onClick={() => void issueBirthdays()}
              disabled={birthdayBusy || !waivers}
              className="tap h-11 min-w-0 flex-1 rounded-xl border border-gold/40 text-sm font-bold whitespace-nowrap text-gold disabled:opacity-40"
            >
              이달 생일자에게 주기
            </button>
          )}
        </div>
      )}
      {granted && <p className="shrink-0 text-caption break-keep text-court">{granted}</p>}
      {cancelError && <p className="shrink-0 text-caption text-coral">{cancelError}</p>}

      {error && <p className="py-6 text-center text-sm text-coral">{error}</p>}
      {!error && !waivers && <p className="py-6 text-center text-sm text-dim">불러오는 중...</p>}
      {waivers?.length === 0 && (
        <p className="py-6 text-center text-sm break-keep text-faint">
          이 달에 쓸 수 있는 면제권이 없어요. 이달의 출석 면제권은 랭킹의 출석 공지에서 발급해요
        </p>
      )}
      {waivers && waivers.length > 0 && (
        <>
          <ClearableInput
            autoComplete="off"
            enterKeyHint="search"
            aria-label="이름이나 쿠폰 번호로 찾기"
            placeholder="이름이나 쿠폰 번호로 찾기"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery('')}
            wrapperClassName="shrink-0"
            className="h-11 rounded-xl border border-line bg-panel px-3 text-sm outline-none placeholder:text-faint focus:border-court"
          />
          <div className="flex shrink-0 gap-1.5">
            {STATE_FILTERS.map(({ key, label }) => (
              <button
                key={key}
                onClick={() => setStateFilter(key)}
                aria-pressed={stateFilter === key}
                className={`tap tabular h-9 min-w-0 flex-1 rounded-lg border px-1 text-xs font-medium whitespace-nowrap ${
                  stateFilter === key ? 'border-court text-court' : 'border-line text-dim'
                }`}
              >
                {label} {stateCount(key)}
              </button>
            ))}
          </div>
          <p className="shrink-0 text-caption text-dim">
            사용은 관제판에서 콕 확인할 때 기록해요. 잘못 기록했으면 사용 날짜를 두 번 눌러 취소하고, 기록을 놓쳤으면 미사용을 눌러 쓴
            날을 고르세요
          </p>
          {shown.length === 0 && <p className="py-6 text-center text-sm text-faint">찾는 면제권이 없어요</p>}
          <div className="flex flex-col gap-1.5">
            {shown.map((waiver) => {
              const [, usedMonth, usedDay] = (waiver.usedDate ?? '').split('-').map(Number);
              const expired = stateOf(waiver) === 'EXPIRED';
              return (
                <div key={waiver.id} className="flex flex-col gap-2 rounded-lg bg-panel2 px-3 py-2 text-sm">
                  {/* 넓은 화면은 한 줄(버튼은 오른쪽 고정), 폰은 정보 줄과 버튼 줄 — 내용이 긴 줄만 버튼이 내려가 줄마다 모양이 달라지지 않게 */}
                  <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                  <span className="min-w-0 truncate font-medium">
                    {waiver.name}
                    {waiver.sameNameTag && <span className="ml-1 text-caption text-dim">{waiver.sameNameTag}</span>}
                  </span>
                  <span
                    className={`shrink-0 rounded-md px-1.5 py-0.5 text-caption font-bold whitespace-nowrap ${
                      waiver.kind === 'FULL' ? 'bg-gold/15 text-gold' : 'bg-court/10 text-court'
                    }`}
                  >
                    {KIND_LABEL[waiver.kind]}
                    {waiver.couponNo && <span className="tabular ml-1">{waiver.couponNo}</span>}
                  </span>
                  <span className="shrink-0 text-caption whitespace-nowrap text-dim">
                    {REASON_LABEL[waiver.reason]}
                    {(waiver.validFrom !== monthFirst || waiver.validUntil !== monthLast) && (
                      <span className="tabular ml-1 text-faint">{waiverPeriodLabel(waiver)}</span>
                    )}
                  </span>
                  {/* 버튼 셋을 한 덩어리로 — 좁은 화면에서 줄이 넘어가도 같이 넘어간다 */}
                  <span className="ml-auto flex shrink-0 gap-1.5">
                  {waiver.usedDate ? (
                    <ConfirmButton
                      label={`${usedMonth}/${usedDay} 사용`}
                      confirmLabel="사용 취소"
                      title="두 번 누르면 사용 취소"
                      onConfirm={() => void cancelUse(waiver)}
                      className="tap tabular h-8 shrink-0 rounded-lg px-2 text-xs whitespace-nowrap"
                      idleCls="border border-line text-dim"
                    />
                  ) : (
                    <button
                      onClick={() => void openDays(waiver)}
                      aria-expanded={picking?.waiverId === waiver.id}
                      title="눌러서 쓴 날 고르기"
                      className={`tap tabular h-8 shrink-0 rounded-lg border border-line px-2 text-xs whitespace-nowrap ${
                        expired ? 'text-faint line-through' : 'text-amber'
                      }`}
                    >
                      {expired ? '소멸' : '미사용'}
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setPicking(null);
                      setEditing(editing === waiver.id ? null : waiver.id);
                    }}
                    aria-expanded={editing === waiver.id}
                    className="tap h-8 shrink-0 rounded-lg border border-line px-2 text-xs whitespace-nowrap text-dim"
                  >
                    고치기
                  </button>
                  <ConfirmButton
                    label="지우기"
                    confirmLabel={waiver.usedDate ? '사용 기록도 지움' : '한 번 더'}
                    title="두 번 누르면 지워요"
                    onConfirm={() => void remove(waiver.id)}
                    className="tap h-8 shrink-0 rounded-lg border px-2 text-xs whitespace-nowrap"
                    idleCls="border-line text-dim"
                    armedCls="border-coral bg-coral/15 text-coral"
                  />
                  </span>
                  </div>
                  {editing === waiver.id && (
                    <div className="w-full border-t border-line pt-2.5">
                      <WaiverForm
                        initial={{ kind: waiver.kind, reason: waiver.reason, validFrom: waiver.validFrom, validUntil: waiver.validUntil, couponNo: waiver.couponNo }}
                        submitLabel="저장"
                        onSubmit={(value) => update(waiver.id, value)}
                        onCancel={() => setEditing(null)}
                      />
                    </div>
                  )}
                  {picking?.waiverId === waiver.id && (
                    <div className="flex w-full flex-wrap items-center gap-1.5 border-t border-line pt-2">
                      {!picking.days && <span className="text-caption text-dim">불러오는 중...</span>}
                      {picking.days?.length === 0 && <span className="text-caption text-faint">사용 기간에 출석한 날이 없어요</span>}
                      {picking.days && picking.days.length > 0 && <span className="text-caption text-dim">쓴 날</span>}
                      {picking.days?.map((day) => {
                        const [, month, date] = day.date.split('-').map(Number);
                        return (
                          <button
                            key={day.attendanceId}
                            onClick={() => void markUsed(day.attendanceId)}
                            className="tap tabular h-8 rounded-lg border border-gold/40 px-2 text-xs font-medium whitespace-nowrap text-gold"
                          >
                            {month}/{date}
                            {day.label ? ` ${day.label}` : ''}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
