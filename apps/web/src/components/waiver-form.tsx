'use client';

import { ISaveShuttleWaiverDto, ShuttleWaiverKind, ShuttleWaiverReason } from '@letscok/shared-types';
import { useState } from 'react';
import { ApiError } from '@/lib/api';
import { dayKey, shiftMonth } from '@/lib/calendar';

export const KIND_LABEL: Record<ShuttleWaiverKind, string> = { FULL: '하루 면제', ONE: '1개 면제' };
export const REASON_LABEL: Record<ShuttleWaiverReason, string> = {
  ATTENDANCE: '이달의 출석',
  TOURNAMENT: '자체 대회',
  BIRTHDAY: '생일',
  ETC: '기타',
};

// 직접 줄 때 고르는 순서 — 이달의 출석은 공지에서 발급하는 것이 보통이라 맨 뒤
const REASONS: ShuttleWaiverReason[] = ['TOURNAMENT', 'BIRTHDAY', 'ETC', 'ATTENDANCE'];
const KINDS: ShuttleWaiverKind[] = ['ONE', 'FULL'];

// "12/20~1/31" — 사용 기간을 줄 안에 짧게
export function waiverPeriodLabel({ validFrom, validUntil }: { validFrom: string; validUntil: string }): string {
  const short = (key: string) => key.split('-').slice(1).map(Number).join('/');
  return `${short(validFrom)}~${short(validUntil)}`;
}

// 직접 줄 때의 기본값 — 자체 대회 상품, 오늘부터 다음 달 말까지
export function defaultWaiver(today: string): ISaveShuttleWaiverDto {
  const [year, month] = today.split('-').map(Number);
  const next = shiftMonth({ year, month }, 1);
  return {
    kind: ShuttleWaiverKind.ONE,
    reason: ShuttleWaiverReason.TOURNAMENT,
    validFrom: today,
    validUntil: dayKey(next.year, next.month, new Date(next.year, next.month, 0).getDate()),
  };
}

const chipCls = (on: boolean) =>
  `tap h-9 rounded-lg px-3 text-sm whitespace-nowrap ${on ? 'bg-court font-bold text-bg' : 'border border-line text-dim'}`;
const DATE_CLS = 'h-10 min-w-0 flex-1 rounded-lg border border-line bg-panel px-2 text-sm outline-none focus:border-court';

// 면제권 한 장의 내용(이유·종류·사용 기간)을 고르는 폼 — 현황 팝업의 직접 주기와 모임원 상세의 주기·고치기 공용
// 저장 실패 문구는 여기서 보여 준다. disabledReason 이 있으면 저장을 막고 그 이유를 버튼에 적는다(받을 사람을 아직 안 고른 경우)
export function WaiverForm({
  initial,
  submitLabel,
  disabledReason,
  onSubmit,
  onCancel,
}: {
  initial: ISaveShuttleWaiverDto;
  submitLabel: string;
  disabledReason?: string | null;
  onSubmit: (value: ISaveShuttleWaiverDto) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reversed = value.validFrom > value.validUntil;
  const blocked = disabledReason ?? (!value.validFrom || !value.validUntil ? '사용 기간을 골라주세요' : reversed ? '첫날이 끝날보다 늦어요' : null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '저장하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-9 shrink-0 text-caption text-dim">이유</span>
        {REASONS.map((reason) => (
          <button key={reason} onClick={() => setValue({ ...value, reason })} aria-pressed={value.reason === reason} className={chipCls(value.reason === reason)}>
            {REASON_LABEL[reason]}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-9 shrink-0 text-caption text-dim">종류</span>
        {KINDS.map((kind) => (
          <button key={kind} onClick={() => setValue({ ...value, kind })} aria-pressed={value.kind === kind} className={chipCls(value.kind === kind)}>
            {KIND_LABEL[kind]}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1.5">
        <span className="w-9 shrink-0 text-caption text-dim">기간</span>
        <input
          type="date"
          aria-label="사용 기간 첫날"
          value={value.validFrom}
          onChange={(e) => setValue({ ...value, validFrom: e.target.value })}
          className={DATE_CLS}
        />
        <span className="text-dim">~</span>
        <input
          type="date"
          aria-label="사용 기간 끝날"
          value={value.validUntil}
          onChange={(e) => setValue({ ...value, validUntil: e.target.value })}
          className={DATE_CLS}
        />
      </div>
      {error && <p className="text-caption text-coral">{error}</p>}
      <div className="flex gap-2">
        <button onClick={onCancel} className="tap h-11 shrink-0 rounded-xl border border-line px-4 text-sm text-dim">
          취소
        </button>
        <button
          onClick={() => void submit()}
          disabled={busy || !!blocked}
          className="tap h-11 flex-1 rounded-xl bg-court text-sm font-bold text-bg disabled:opacity-40"
        >
          {blocked ?? (busy ? '저장 중...' : submitLabel)}
        </button>
      </div>
    </div>
  );
}
