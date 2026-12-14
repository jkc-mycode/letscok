'use client';

import { IAttendance, IMember, ISessionWaiver, ShuttleWaiverKind } from '@letscok/shared-types';
import { useState } from 'react';
import { usePersonDrag } from '@/components/board-dnd';
import { PersonName } from '@/components/badges';
import { MotionCard } from '@/components/motion-card';
import { api } from '@/lib/api';
import { isTempAttendance } from '@/components/admin/use-optimistic-board';
import { WaitingMinutesText } from '@/components/admin/board-ui';
import { ConfirmButton } from '@/components/confirm-button';
import { REASON_LABEL } from '@/components/waiver-form';

// 대기 명단 줄 — 콕 확인 대기 줄과 명단 줄, 명단·교체·빈칸 채우기가 같이 쓰는 사람 줄 내용

// 사람 줄 내용 — 급수·왕관·이름·성별·게스트·위치 칩. 대기 명단·선수 교체·빈칸 채우기 후보가 같은 모양으로 보이게
// 이름은 줄이지 않는다(폰에서 "김…"이 되던 문제) — 공간이 모자라면 옆 칩이 대신 줄어든다
export function RosterPerson({
  member,
  bold = false,
  chip,
}: {
  member: IMember;
  bold?: boolean;
  chip?: { text: string; tone: 'PLAYING' | 'MATCHED' | 'RESTING' }; // 게임 중=빨강, 대기 조합=노랑, 휴식=파랑
}) {
  return (
    <>
      <PersonName person={member} nameClassName={`shrink-0 whitespace-nowrap ${bold ? 'font-bold' : 'font-medium'}`} crown guest="auto" />
      {chip && (
        <span
          className={`min-w-0 truncate rounded-md px-1.5 py-0.5 text-caption font-medium ${
            chip.tone === 'PLAYING' ? 'bg-coral/15 text-coral' : chip.tone === 'MATCHED' ? 'bg-amber/15 text-amber' : 'bg-sky/15 text-sky'
          }`}
        >
          {chip.text}
        </span>
      )}
    </>
  );
}

// 오른쪽 끝 "N게임 · M분" — 게임 중엔 기다리는 게 아니라 0분(대기 시간은 게임이 끝나면 다시 센다. 대기 조합은 아직 기다리는 중이라 그대로)
export function GamesWaitText({ attendance }: { attendance: IAttendance }) {
  return (
    <span className="tabular ml-auto shrink-0 font-mono text-caption text-dim">
      {attendance.gamesPlayed}게임 ·{' '}
      {attendance.status === 'PLAYING' ? '0분' : <WaitingMinutesText since={attendance.waitingSince} alert={attendance.status === 'CHECKED_IN'} />}
    </span>
  );
}

// 위치 칩 — 조합·게임에 든 사람은 위치("조합 2, 3"·"1번 코트"), 위치를 모르면 상태 이름
export function placeChip(attendance: IAttendance, placeLabel?: string): { text: string; tone: 'PLAYING' | 'MATCHED' } | undefined {
  if (attendance.status !== 'PLAYING' && attendance.status !== 'MATCHED') return undefined;
  return { text: placeLabel ?? (attendance.status === 'PLAYING' ? '게임 중' : '대기 조합'), tone: attendance.status };
}

// 면제권 한 장의 사용 버튼 — 안 쓴 것은 한 번에 기록하고, 쓴 것은 두 번 눌러야 취소된다
function WaiverToggle({
  waiver,
  onWaiver,
  usedLabel,
  idleLabel,
}: {
  waiver: ISessionWaiver;
  onWaiver: (waiver: ISessionWaiver, use: boolean) => void;
  usedLabel: string;
  idleLabel: string;
}) {
  return waiver.used ? (
    <ConfirmButton
      label={usedLabel}
      confirmLabel="사용 취소"
      title="콕 면제권을 썼어요 — 두 번 누르면 취소"
      onConfirm={() => onWaiver(waiver, false)}
      className="tap h-8 min-w-0 shrink truncate rounded-lg px-2 text-caption font-bold"
      idleCls="bg-gold text-bg"
    />
  ) : (
    <button
      onClick={() => onWaiver(waiver, true)}
      title="콕 면제권이 있어요 — 누르면 오늘 쓴 것으로 기록"
      className="tap h-8 min-w-0 shrink truncate rounded-lg border border-gold/60 px-2 text-caption font-bold text-gold"
    >
      {idleLabel}
    </button>
  );
}

// 콕 확인 대기 행 — [콕 확인] 버튼만 누른다 (행 전체를 버튼으로 두면 스크롤하다 스친 행이 확인돼 버린다)
// 확인 전에는 게임 배정이 막히므로 선택 체크박스는 없다
// 콕 면제권 이름 — 관제판 줄과 [⋯] 시트가 같이 쓴다
export const WAIVER_LABEL: Record<ShuttleWaiverKind, string> = { FULL: '하루 면제권', ONE: '1개 면제권', WAIT: '대기 면제권' };
// 실물 쿠폰으로 준 면제권은 번호를 붙인다 — 받은 쿠폰의 번호와 맞춰 보고 누른다
const withCouponNo = (label: string, waiver: ISessionWaiver) => (waiver.couponNo ? `${label} ${waiver.couponNo}` : label);
// 여러 장일 때 구분하는 이름 — "생일 하루 면제권", "자체 대회 1개 면제권 SC-004". 서버가 옛 버전이라 이유가 없으면 종류만
export const waiverName = (waiver: ISessionWaiver) =>
  withCouponNo(`${waiver.reason ? `${REASON_LABEL[waiver.reason]} ` : ''}${WAIVER_LABEL[waiver.kind]}`, waiver);

export function ShuttleRow({
  attendance,
  waivers = [],
  onCancel,
  onConfirm,
  onWaiver,
}: {
  attendance: IAttendance;
  waivers?: ISessionWaiver[]; // 오늘 쓸 수 있는(또는 오늘 쓴) 콕 면제권 — 여러 장일 수 있다
  onWaiver: (waiver: ISessionWaiver, use: boolean) => void;
  onCancel: (attendanceId: string) => void; // 누르자마자 줄이 사라진다(실패하면 다시 보인다)
  onConfirm: (attendanceId: string) => void; // 누르자마자 명단으로(잠금 없이 — 연달아 눌러도 모두 처리)
}) {
  const member = attendance.member;
  // 여러 장이면 줄 아래에 펼쳐서 고른다 — 한 줄에는 버튼 하나만 들어간다
  const [picking, setPicking] = useState(false);
  if (!member) return null;
  const [waiver] = waivers;
  const several = waivers.length > 1;
  const usedCount = waivers.filter((w) => w.used).length;
  // 방금 출석 추가한 사람 — 서버에 닿기 전이라 버튼 대신 진행 표시만
  if (isTempAttendance(attendance.id)) {
    return (
      <MotionCard className="flex min-h-11 items-center gap-2 rounded-[10px] bg-amber/10 py-1.5 pr-2.5 pl-2.5 text-body-sm">
        <PersonName person={member} nameClassName="shrink-0 whitespace-nowrap font-medium" crown guest="auto" />
        <span className="ml-auto shrink-0 text-caption text-faint">출석 처리 중…</span>
      </MotionCard>
    );
  }
  return (
    <MotionCard className="flex min-h-11 flex-wrap items-center gap-2 rounded-[10px] bg-amber/10 py-1.5 pr-1.5 pl-2.5 text-body-sm transition-colors">
      <PersonName person={member} nameClassName="shrink-0 whitespace-nowrap font-medium" crown guest="auto" />
      {/* 콕 면제권 — 쓴다고 하면 눌러서 기록하고 콕 확인을 누른다. 쓴 것을 되돌릴 때는 두 번 */}
      {several && (
        <button
          onClick={() => setPicking((open) => !open)}
          aria-expanded={picking}
          title="콕 면제권이 여러 장 있어요 — 눌러서 쓸 것을 고르세요"
          className={`tap h-8 min-w-0 shrink truncate rounded-lg px-2 text-caption font-bold ${
            usedCount > 0 ? 'bg-gold text-bg' : 'border border-gold/60 text-gold'
          }`}
        >
          {usedCount > 0 ? `면제권 ${usedCount}장 사용 ✓` : `면제권 ${waivers.length}장`}
        </button>
      )}
      {!several && waiver && (
        <WaiverToggle
          waiver={waiver}
          onWaiver={onWaiver}
          usedLabel={`${waiver.couponNo ?? '면제권'} 사용 ✓`}
          idleLabel={withCouponNo(WAIVER_LABEL[waiver.kind], waiver)}
        />
      )}
      {/* 사전 체크인 취소 — 개인 사정·노쇼 등으로 못 오게 된 사람을 출석 기록 없이 제거 (퇴장과 다름) */}
      {/* 출석 취소(노쇼) 2탭 확인 — 콕 확인 바로 옆이라 오탭 한 번에 지워지면 안 된다 */}
      <ConfirmButton
        label="취소"
        title="출석 취소 — 못 오게 된 사람을 출석 기록 없이 제거"
        onConfirm={() => onCancel(attendance.id)}
        className="tap ml-auto h-8 shrink-0 rounded-lg px-2.5 text-caption font-medium"
        idleCls="text-dim"
      />
      <button
        onClick={() => onConfirm(attendance.id)}
        className="h-8 shrink-0 rounded-lg bg-amber px-3 text-caption font-bold text-bg"
      >
        콕 확인
      </button>
    {several && picking && (
        <div className="flex w-full flex-wrap gap-1.5 border-t border-amber/20 pt-1.5">
          {waivers.map((each, index) => (
            <WaiverToggle key={each.waiverId ?? index} waiver={each} onWaiver={onWaiver} usedLabel={`${waiverName(each)} ✓`} idleLabel={waiverName(each)} />
          ))}
        </div>
      )}
    </MotionCard>
  );
}

export function WaitingRow({
  attendance,
  selected,
  onToggle,
  run,
  busyStatus,
  placeLabel,
  resting,
  onMore,
  dragEnabled,
  partnerName,
}: {
  attendance: IAttendance;
  selected: boolean;
  onToggle: () => void;
  run: (a: () => Promise<unknown>, lockKey?: string) => Promise<void>;
  onMore: (attendance: IAttendance) => void; // 폰: 줄 버튼 대신 [⋯] → 동작 시트
  busyStatus?: 'PLAYING' | 'MATCHED'; // 조합·게임에 든 사람 — 흐리게 + 위치 칩, 휴식·퇴장 버튼 없음
  placeLabel?: string; // 위치 칩 문구("조합 2, 3"·"1번 코트")
  resting?: boolean; // 휴식 행 — 선택 불가, 복귀·퇴장 버튼만
  dragEnabled: boolean; // 태블릿: 살짝 길게 눌러(마우스는 끌어) 조합 칸으로 옮긴다
  partnerName?: string; // 대회 연습 파트너 — 눌러서(두 번) 해제
}) {
  const member = attendance.member;
  const drag = usePersonDrag(
    {
      kind: 'person',
      attendanceId: attendance.id,
      name: member?.name ?? '',
      grade: member?.grade ?? 'C',
      gender: member?.gender ?? null,
      role: member?.role,
      fromGameId: null,
      playing: attendance.status === 'PLAYING',
    },
    dragEnabled && !resting && !!member,
  );
  if (!member) return null;
  return (
    <MotionCard
      ref={drag.ref}
      {...drag.props}
      onClick={resting ? undefined : onToggle}
      className={`flex min-h-11 items-center gap-2 rounded-[10px] py-1.5 pr-1.5 pl-2.5 text-body-sm transition-colors ${
        selected ? 'bg-amber/12 ring-[1.5px] ring-amber ring-inset' : 'bg-panel2'
      } ${(busyStatus && !selected) || resting ? 'opacity-60' : ''} ${
        resting ? '' : 'cursor-pointer'
      } ${drag.dragCls}`}
    >
      <RosterPerson
        member={member}
        bold={selected}
        chip={
          resting
            ? { text: '휴식', tone: 'RESTING' }
            : busyStatus && { text: placeLabel ?? (busyStatus === 'PLAYING' ? '게임 중' : '대기 조합'), tone: busyStatus }
        }
      />
      {partnerName && (
        <ConfirmButton
          label={`파트너 ${partnerName}`}
          confirmLabel="파트너 해제"
          title={`대회 연습 파트너: ${partnerName} — 두 번 누르면 해제`}
          onConfirm={() => void run(() => api(`/attendances/${attendance.id}/partner`, { method: 'DELETE', admin: true }))}
          className="tap h-6 min-w-0 shrink truncate rounded-md px-1.5 text-caption font-medium"
          idleCls="bg-sky/15 text-sky"
        />
      )}
      <GamesWaitText attendance={attendance} />
      {/* 호출·휴식/복귀·콕 확인 취소·퇴장은 [⋯] 하나로 모으고 시트에서 고른다(폰·태블릿 공통) — 작은 버튼이 줄에 붙으면 잘못 누르기 쉽다 */}
      <button
        onClick={(e) => {
          e.stopPropagation(); // 행 선택 토글과 분리
          onMore(attendance);
        }}
        aria-label={`${member.name} 동작 더보기`}
        className="tap h-8 w-8 shrink-0 rounded-lg text-lg leading-none text-dim"
      >
        ⋯
      </button>
    </MotionCard>
  );
}
