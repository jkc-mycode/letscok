'use client';

import { GAME_SIZE, IAttendance, IGame, IReplaceGamePlayerDto, ISessionWaiver } from '@letscok/shared-types';
import { useState } from 'react';
import { Sheet } from '@/components/sheet';
import { GradeBadge, PersonName } from '@/components/badges';
import { MegaphoneIcon } from '@/components/icons';
import { CallButton } from '@/components/admin/board-ui';
import { ConfirmButton } from '@/components/confirm-button';
import { GamesWaitText, placeChip, RosterPerson, waiverName } from '@/components/admin/waiting-rows';
import { RosterSort, RosterSortSelect, sortCandidates } from '@/components/admin/roster-sort';

// 보드에서 여는 시트 — 카드·명단 [⋯], 빈칸 채우기, 선수 교체

// 부상·급한 일로 게임 중/대기 조합에서 사람을 바꾼다 — 게임을 갈아엎지 않아 타이머·큐 순서 유지
// 여러 명을 한 번에: 위에서 고른 순서대로 번호가 붙고, 아래에서 고르면 같은 번호의 자리로 짝이 된다(들어온 사람이 그 자리·팀을 잇는다)
export function ReplacePlayerModal({
  game,
  attendances,
  sort,
  onSort,
  placeLabels,
  onReplace,
  onClose,
}: {
  game: IGame;
  attendances: IAttendance[];
  placeLabels: Map<string, string>; // 명단과 같은 위치 칩("조합 2, 3"·"1번 코트")
  sort: RosterSort; // 명단과 같은 정렬
  onSort: (sort: RosterSort) => void;
  onReplace: (pairs: IReplaceGamePlayerDto[]) => void; // 누르자마자 반영(보드가 맡음). 여러 쌍을 한 요청으로
  onClose: () => void;
}) {
  // 번호는 짝이 사라져도 다른 짝에서 바뀌지 않는다 — 취소할 때마다 번호가 당겨지면 누가 누구 자리인지 헷갈린다
  const [pairs, setPairs] = useState<ReplacePair[]>([]);
  const pairOfOut = (id: string) => pairs.find((p) => p.outId === id);
  const pairOfIn = (id: string) => pairs.find((p) => p.inId === id);
  const toggleOut = (id: string) =>
    setPairs((list) => {
      if (list.some((p) => p.outId === id)) return list.filter((p) => p.outId !== id);
      const no = [1, 2, 3, 4].find((n) => !list.some((p) => p.no === n)) as number;
      return [...list, { no, outId: id, inId: null }];
    });
  // 다시 누르면 그 사람만 빼고, 아니면 번호가 가장 빠른 빈 자리로 들어간다
  const toggleIn = (id: string) =>
    setPairs((list) => {
      if (list.some((p) => p.inId === id)) return list.map((p) => (p.inId === id ? { ...p, inId: null } : p));
      const open = list.filter((p) => !p.inId).sort((a, b) => a.no - b.no)[0];
      return open ? list.map((p) => (p === open ? { ...p, inId: id } : p)) : list;
    });

  const isPlaying = game.status === 'PLAYING';
  const playerIds = new Set((game.players ?? []).map((p) => p.attendanceId));
  // 후보: 콕 미확인·퇴장·휴식·이 게임 인원 제외. 게임 중 게임엔 다른 코트에서 뛰는 사람 투입 불가(PLAYING 동시 한 곳만)
  const candidates = sortCandidates(attendances, sort).filter(
    (a) =>
      a.shuttleConfirmedAt &&
      a.status !== 'LEFT' &&
      a.status !== 'RESTING' &&
      !playerIds.has(a.id) &&
      !(isPlaying && a.status === 'PLAYING'),
  );

  const missing = pairs.filter((p) => !p.inId).length;
  const ready = pairs.length > 0 && missing === 0;
  const nameOf = (id: string) => attendances.find((a) => a.id === id)?.member?.name ?? '';

  const submit = () => {
    if (!ready) return;
    onReplace(pairs.map((p) => ({ outAttendanceId: p.outId, inAttendanceId: p.inId as string })));
    onClose();
  };

  return (
    <Sheet
      ariaLabel="선수 교체"
      onClose={onClose}
      bodyClassName="flex min-h-0 flex-1 flex-col"
      header={
        <>
          <h2 className="shrink-0 text-lg font-bold whitespace-nowrap text-court">선수 교체</h2>
          <p className="min-w-0 text-xs text-faint">
            {isPlaying ? '타이머는 그대로 이어져요' : '조합 순서는 그대로 유지돼요'} · 같은 번호끼리 바뀌어요
          </p>
        </>
      }
      footer={
        <button
          onClick={submit}
          disabled={!ready}
          className="h-12 w-full rounded-xl bg-court text-base font-bold text-bg disabled:bg-panel2 disabled:text-faint"
        >
          {pairs.length === 0 ? '빠질 사람을 골라 주세요' : missing > 0 ? `들어올 사람을 ${missing}명 더 골라 주세요` : `${pairs.length}명 교체하기`}
        </button>
      }
    >
      {/* 빠질 사람(짝 표시)은 고정 — 들어올 사람을 스크롤해도 누가 누구 자리인지 보인다 */}
      <div className="shrink-0">
        <h3 className="pb-1.5 text-sm font-bold text-coral">빠질 사람</h3>
        <div className="grid grid-cols-2 gap-2">
          {(game.players ?? []).map((player) => {
            const member = player.attendance?.member;
            if (!member) return null;
            const pair = pairOfOut(player.attendanceId);
            return (
              <button
                key={player.attendanceId}
                onClick={() => toggleOut(player.attendanceId)}
                aria-pressed={pair !== undefined}
                className={`flex min-h-16 min-w-0 flex-col justify-center gap-1 rounded-xl border p-3 text-left text-sm ${
                  pair ? 'border-coral bg-coral/10' : 'border-line bg-panel2'
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {pair && <PairNumber no={pair.no} className="bg-coral text-bg" />}
                  <PersonName person={member} nameClassName="truncate font-medium" crown />
                </span>
                {pair && (
                  <span className={`truncate text-caption font-medium ${pair.inId ? 'text-court' : 'text-faint'}`}>
                    → {pair.inId ? nameOf(pair.inId) : '들어올 사람 고르기'}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center pt-4 pb-1.5">
          <h3 className="text-sm font-bold text-court">들어올 사람</h3>
          <span className="ml-auto">
            <RosterSortSelect value={sort} onChange={onSort} />
          </span>
        </div>
      </div>
      <div className="min-h-0 flex-1 scroll-area">
        {candidates.length === 0 && (
          <p className="py-6 text-center text-sm text-faint">교체 투입할 수 있는 인원이 없어요</p>
        )}
        <div className="flex flex-col gap-2">
          {candidates.map((attendance) => {
            const member = attendance.member;
            if (!member) return null;
            const pair = pairOfIn(attendance.id);
            return (
              <button
                key={attendance.id}
                onClick={() => toggleIn(attendance.id)}
                aria-pressed={pair !== undefined}
                className={`flex items-center gap-1.5 rounded-xl border p-3 text-sm ${
                  pair ? 'border-court bg-court/10' : 'border-line bg-panel2'
                }`}
              >
                {pair && <PairNumber no={pair.no} className="bg-court text-bg" />}
                <RosterPerson member={member} chip={placeChip(attendance, placeLabels.get(attendance.id))} />
                <GamesWaitText attendance={attendance} />
              </button>
            );
          })}
        </div>
      </div>
    </Sheet>
  );
}

type ReplacePair = { no: number; outId: string; inId: string | null };

// 교체 짝 번호 — 빠질 사람(빨강)과 들어올 사람(초록)에 같은 번호를 붙인다
function PairNumber({ no, className }: { no: number; className: string }) {
  return (
    <span className={`tabular flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-caption font-bold ${className}`}>
      {no}
    </span>
  );
}

// 빈칸 채우기 시트 — 명단에서 한 명씩 눌러 넣는다. game=null이면 첫 사람으로 새 조합을 만들고 그 조합을 이어서 채운다
// 4명이 차면 부모가 저절로 닫는다(실시간 스냅샷 기준)
export function SlotFillSheet({
  game,
  roster,
  placeLabels,
  sort,
  onSort,
  onPick,
  onClose,
}: {
  game: IGame | null;
  roster: IAttendance[]; // 이미 고른 정렬로 정렬된 명단
  placeLabels: Map<string, string>;
  sort: RosterSort;
  onSort: (sort: RosterSort) => void;
  onPick: (attendanceId: string) => void; // 누르자마자 그 조합에 들어간 모습으로(보드가 서버에 보낸다)
  onClose: () => void;
}) {
  const inGame = new Set((game?.players ?? []).map((p) => p.attendanceId));
  const candidates = roster.filter((a) => a.status !== 'RESTING' && !inGame.has(a.id));
  const empty = GAME_SIZE - inGame.size;

  return (
    <Sheet
      ariaLabel="조합에 넣기"
      onClose={onClose}
      header={
        <>
          <h2 className="shrink-0 text-lg font-bold whitespace-nowrap text-amber">조합에 넣기</h2>
          <p className="min-w-0 text-xs text-faint">빈칸 {empty}개 · 누르면 바로 들어가요</p>
        </>
      }
    >
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm text-dim">
          {game && <>지금: {(game.players ?? []).map((p) => p.attendance?.member?.name).filter(Boolean).join(', ')}</>}
        </p>
        <RosterSortSelect value={sort} onChange={onSort} />
      </div>
      {candidates.length === 0 && <p className="py-6 text-center text-sm text-faint">넣을 수 있는 사람이 없어요</p>}
      {candidates.map((attendance) => {
        const member = attendance.member;
        if (!member) return null;
        return (
          <button
            key={attendance.id}
            onClick={() => onPick(attendance.id)}
            className="flex shrink-0 items-center gap-1.5 rounded-xl bg-panel2 p-3 text-left text-sm disabled:opacity-50"
          >
            <RosterPerson member={member} chip={placeChip(attendance, placeLabels.get(attendance.id))} />
            <GamesWaitText attendance={attendance} />
          </button>
        );
      })}
    </Sheet>
  );
}

// 코트·조합 카드 [⋯] 시트 — 게임 중: 다시 알림·교체·게임 취소 / 대기 조합: 교체·해체
export function GameActionSheet({
  game,
  title,
  onCancel,
  onReplace,
  onMoveCourt,
  onClose,
}: {
  game: IGame;
  title: string;
  onCancel: (gameId: string) => void; // 게임 취소·해체 — 누르자마자 반영(보드가 맡음)
  onReplace: (game: IGame) => void;
  onMoveCourt: (game: IGame) => void;
  onClose: () => void;
}) {
  const playing = game.status === 'PLAYING';
  const names = (game.players ?? []).map((p) => p.attendance?.member?.name).filter(Boolean).join(', ');
  const cancel = () => {
    onCancel(game.id);
    onClose();
  };
  const row = 'h-12 w-full rounded-xl px-4 text-left text-body-sm font-medium';
  return (
    <Sheet
      ariaLabel={`${title} 동작`}
      onClose={onClose}
      header={
        <div className="flex min-w-0 flex-col">
          <h2 className={`text-heading font-bold ${playing ? 'text-court' : 'text-amber'}`}>{title}</h2>
          <p className="truncate text-caption text-dim">{names}</p>
        </div>
      }
      bodyClassName="flex flex-col gap-2 pb-1"
    >
      {playing && (
        <CallButton
          path={`/games/${game.id}/renotify`}
          label="다시 알림 — 4명에게 코트 알림 다시 보내기"
          title="배정됐는데 안 오는 사람이 있을 때"
          className={`${row} bg-panel2`}
          idleCls="text-ink"
        />
      )}
      <button
        onClick={() => {
          onReplace(game);
          onClose();
        }}
        className={`${row} bg-panel2 text-ink`}
      >
        {playing ? '교체 — 사람만 바꾸기(타이머 유지)' : '교체 — 사람만 바꾸기(순서 유지)'}
      </button>
      {playing && (
        <button
          onClick={() => {
            onMoveCourt(game);
            onClose();
          }}
          className={`${row} bg-panel2 text-ink`}
        >
          다른 코트로 옮기기 — 게임 중이면 맞바꾸기(타이머 유지)
        </button>
      )}
      <ConfirmButton
        label={playing ? '게임 취소 — 조합까지 해체(게임 수 안 셈)' : '해체 — 조합을 없애고 대기로'}
        confirmLabel={playing ? '한 번 더 누르면 게임 취소' : '한 번 더 누르면 해체'}
        onConfirm={cancel}
        className={row}
        idleCls="bg-coral/10 text-coral"
      />
    </Sheet>
  );
}

// 폰 대기 줄 [⋯] 시트 — 호출·휴식/복귀·콕 확인 취소·퇴장을 큰 버튼으로. 상태에 맞는 것만 보인다
export type AttendanceChange = 'rest' | 'resume' | 'leave' | 'shuttle/cancel';

export function WaitingActionSheet({
  attendance,
  waivers = [],
  onWaiver,
  onChange,
  onClose,
}: {
  attendance: IAttendance;
  waivers?: ISessionWaiver[]; // 오늘 쓸 수 있는(또는 오늘 쓴) 콕 면제권 — 여러 장이면 장마다 한 줄
  onWaiver: (waiver: ISessionWaiver, use: boolean) => void;
  onChange: (change: AttendanceChange) => void; // 화면에 먼저 반영하고 서버로 보낸다(보드가 맡음)
  onClose: () => void;
}) {
  const member = attendance.member;
  const resting = attendance.status === 'RESTING';
  const busy = attendance.status === 'PLAYING' || attendance.status === 'MATCHED'; // 게임 중·조합에 든 사람은 호출만
  const act = (change: AttendanceChange) => {
    onChange(change);
    onClose();
  };
  const row = 'h-12 w-full rounded-xl px-4 text-left text-sm font-medium';
  return (
    <Sheet
      ariaLabel={`${member?.name ?? ''} 동작`}
      onClose={onClose}
      header={
        <>
          {member && <GradeBadge grade={member.grade} />}
          <h2 className="min-w-0 truncate text-lg font-bold">{member?.name}</h2>
          <span className="shrink-0 font-mono text-xs text-dim">{attendance.gamesPlayed}게임</span>
        </>
      }
      bodyClassName="flex flex-col gap-2 pb-1"
    >
      <CallButton
        path={`/attendances/${attendance.id}/call`}
        label={
          <span className="flex items-center gap-2">
            <MegaphoneIcon /> 호출 — 폰으로 &lsquo;운영진이 찾고 있어요&rsquo; 알림
          </span>
        }
        title="이 분 폰으로 알림을 보내요"
        className={`${row} bg-panel2`}
        idleCls="text-ink"
      />
      {/* 콕 확인을 먼저 눌러 버렸을 때도 여기서 면제권 사용을 기록하거나 되돌린다 */}
      {/* 여러 장을 이어서 누를 수 있게 한 장뿐일 때만 시트를 닫는다 */}
      {waivers.map((waiver, index) =>
        waiver.used ? (
          <ConfirmButton
            key={waiver.waiverId ?? index}
            label={`${waiverName(waiver)} 사용함 — 누르면 사용 취소`}
            confirmLabel="한 번 더 누르면 사용 취소"
            onConfirm={() => {
              onWaiver(waiver, false);
              if (waivers.length === 1) onClose();
            }}
            className={row}
            idleCls="bg-gold/15 text-gold"
          />
        ) : (
          <button
            key={waiver.waiverId ?? index}
            onClick={() => {
              onWaiver(waiver, true);
              if (waivers.length === 1) onClose();
            }}
            className={`${row} bg-gold/15 text-gold`}
          >
            {waiverName(waiver)} 사용 — 오늘 쓴 것으로 기록
          </button>
        ),
      )}
      {resting && (
        <button onClick={() => act('resume')} className={`${row} bg-sky/10 text-sky`}>
          복귀 — 대기로 돌아가기(대기 시간 이어서)
        </button>
      )}
      {!busy && !resting && (
        <button onClick={() => act('rest')} className={`${row} bg-panel2 text-ink`}>
          휴식 — 게임 조합에서 잠깐 빼기
        </button>
      )}
      {!busy && (
        <ConfirmButton
          label="콕 확인 취소 — 콕 확인 대기로 되돌리기"
          confirmLabel="한 번 더 누르면 콕 확인 취소"
          onConfirm={() => act('shuttle/cancel')}
          className={row}
          idleCls="bg-panel2 text-amber"
        />
      )}
      {!busy && (
        <ConfirmButton
          label="퇴장"
          confirmLabel="한 번 더 누르면 퇴장"
          onConfirm={() => act('leave')}
          className={row}
          idleCls="bg-coral/10 text-coral"
        />
      )}
    </Sheet>
  );
}
