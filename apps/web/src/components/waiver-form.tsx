'use client';

import { ISaveShuttleWaiverDto, IShuttleWaiver, LiveTopic, ShuttleWaiverKind, ShuttleWaiverReason, WAIVER_COUPON_NO_MAX, WAIVER_COUPON_PREFIX } from '@letscok/shared-types';
import { useEffect, useMemo, useState } from 'react';
import { ConfirmButton } from '@/components/confirm-button';
import { api, ApiError } from '@/lib/api';
import { dayKey, shiftMonth, todayKey } from '@/lib/calendar';
import { useLiveRefresh } from '@/lib/use-live-refresh';

export const KIND_LABEL: Record<ShuttleWaiverKind, string> = { FULL: '하루 면제', ONE: '콕 1개 면제', WAIT: '대기 면제' };
export const REASON_LABEL: Record<ShuttleWaiverReason, string> = {
  ATTENDANCE: '이달의 출석',
  TOURNAMENT: '자체 대회',
  BIRTHDAY: '생일',
  ETC: '기타',
};

// 직접 줄 때 고르는 순서 — 이달의 출석은 공지에서 발급하는 것이 보통이라 맨 뒤
const REASONS: ShuttleWaiverReason[] = ['TOURNAMENT', 'BIRTHDAY', 'ETC', 'ATTENDANCE'];
const KINDS: ShuttleWaiverKind[] = ['ONE', 'FULL', 'WAIT'];

// "12/20~1/31" — 사용 기간을 줄 안에 짧게
export function waiverPeriodLabel({ validFrom, validUntil }: { validFrom: string; validUntil: string }): string {
  const short = (key: string) => key.split('-').slice(1).map(Number).join('/');
  return `${short(validFrom)}~${short(validUntil)}`;
}

// 직접 줄 때의 기본값 — 자체 대회 상품, 오늘부터 한 달(다음 달 같은 날, 그 날이 없는 달은 말일)
export function defaultWaiver(today: string): ISaveShuttleWaiverDto {
  const [year, month, day] = today.split('-').map(Number);
  const next = shiftMonth({ year, month }, 1);
  return {
    kind: ShuttleWaiverKind.ONE,
    reason: ShuttleWaiverReason.TOURNAMENT,
    validFrom: today,
    validUntil: dayKey(next.year, next.month, Math.min(day, new Date(next.year, next.month, 0).getDate())),
  };
}

// "SC-004" — 종류에 맞는 앞 글자와 세 자리 숫자. 쿠폰이 없는 종류이거나 숫자를 비우면 null
function couponNoOf(kind: ShuttleWaiverKind, digits: string): string | null {
  const prefix = WAIVER_COUPON_PREFIX[kind];
  return prefix && digits ? `${prefix}-${digits.padStart(3, '0')}` : null;
}

const chipCls = (on: boolean) =>
  `tap h-9 rounded-lg px-3 text-sm whitespace-nowrap ${on ? 'bg-court font-bold text-bg' : 'border border-line text-dim'}`;
const DATE_CLS = 'h-10 min-w-0 flex-1 rounded-lg border border-line bg-panel px-2 text-sm outline-none focus:border-court';

// 면제권 한 장의 내용(이유·종류·사용 기간)을 고르는 폼 — 현황 팝업의 직접 주기와 모임원 상세의 주기·고치기 공용
// 저장에 성공해도 폼은 남는다(닫는 것은 부르는 쪽) — 실패 문구는 여기서 보여 준다. disabledReason 이 있으면 저장을 막고 그 이유를 버튼에 적는다(받을 사람을 아직 안 고른 경우)
export function WaiverForm({
  initial,
  submitLabel,
  cancelLabel = '취소',
  disabledReason,
  onSubmit,
  onCancel,
}: {
  initial: ISaveShuttleWaiverDto;
  submitLabel: string;
  cancelLabel?: string;
  disabledReason?: string | null;
  onSubmit: (value: ISaveShuttleWaiverDto) => Promise<void>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  // 쿠폰 번호는 숫자만 받는다 — 앞 글자는 종류가 정하므로 종류를 바꿔도 숫자는 그대로 둔다
  const [digits, setDigits] = useState(() => String(Number(initial.couponNo?.split('-')[1] ?? 0) || ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reversed = value.validFrom > value.validUntil;
  const prefix = WAIVER_COUPON_PREFIX[value.kind];
  const blocked =
    disabledReason ??
    (!value.validFrom || !value.validUntil
      ? '사용 기간을 골라주세요'
      : reversed
        ? '첫날이 끝날보다 늦어요'
        : value.kind === ShuttleWaiverKind.WAIT && !digits // 대기 면제는 실물 쿠폰으로만 준다
          ? '쿠폰 번호를 넣어주세요'
          : null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ ...value, couponNo: couponNoOf(value.kind, digits) });
      setDigits(''); // 연달아 줄 때 이유·종류·기간은 그대로 두고 번호만 비운다(쿠폰마다 번호가 다르다)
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
      {prefix && (
        <div className="flex items-center gap-1.5">
          <span className="w-9 shrink-0 text-caption text-dim">쿠폰</span>
          <span className="tabular shrink-0 text-sm font-bold text-dim">{prefix}-</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            aria-label="쿠폰 번호"
            value={digits}
            onChange={(e) => {
              const next = e.target.value.replace(/\D/g, '').replace(/^0+/, '');
              if (Number(next) <= WAIVER_COUPON_NO_MAX) setDigits(next);
            }}
            placeholder="번호"
            className="tabular h-10 w-20 shrink-0 rounded-lg border border-line bg-panel px-2 text-sm outline-none placeholder:text-faint focus:border-court"
          />
          {value.kind !== ShuttleWaiverKind.WAIT && <span className="min-w-0 text-caption text-faint">쿠폰 없이 주면 비워요</span>}
        </div>
      )}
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
          {cancelLabel}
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

// 한 사람의 면제권 — 모임원 수정 시트에서 그 사람이 받은 면제권을 보고, 주고, 고치고, 지운다
// 사용 기록과 사용 취소는 관제판과 면제권 현황에서 한다(여기서는 썼는지만 보여 준다)
export function MemberWaivers({ memberId }: { memberId: string }) {
  const today = useMemo(todayKey, []);
  const [waivers, setWaivers] = useState<IShuttleWaiver[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null); // 고치는 면제권 id, 새로 주는 중이면 'new'
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<IShuttleWaiver[]>(`/members/${memberId}/waivers`, { admin: true })
      .then(setWaivers)
      .catch(() => setWaivers([]));
  }, [memberId]);
  // 다른 운영진이 이 사람의 면제권을 바꾸면 다시 읽는다(실패하면 보이던 목록을 그대로 둔다)
  useLiveRefresh(LiveTopic.WAIVERS, () => {
    api<IShuttleWaiver[]>(`/members/${memberId}/waivers`, { admin: true })
      .then(setWaivers)
      .catch(() => undefined);
  });

  const grant = async (value: ISaveShuttleWaiverDto) => {
    const created = await api<IShuttleWaiver>('/waivers', { method: 'POST', admin: true, body: { memberId, ...value } });
    setWaivers((prev) => [created, ...(prev ?? [])]);
    setEditing(null);
  };
  const update = async (id: string, value: ISaveShuttleWaiverDto) => {
    const saved = await api<IShuttleWaiver>(`/waivers/${id}`, { method: 'PATCH', admin: true, body: value });
    setWaivers((prev) => prev?.map((waiver) => (waiver.id === id ? saved : waiver)) ?? prev);
    setEditing(null);
  };
  const remove = async (id: string) => {
    setError(null);
    try {
      await api(`/waivers/${id}`, { method: 'DELETE', admin: true });
      setWaivers((prev) => prev?.filter((waiver) => waiver.id !== id) ?? prev);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '지우지 못했습니다.');
    }
  };
  // 올해가 아닌 면제권은 연도를 앞에 붙인다 — 지난 해 것까지 한 목록에 나온다
  const period = (waiver: IShuttleWaiver) =>
    `${waiver.validFrom.startsWith(today.slice(0, 4)) ? '' : `${waiver.validFrom.slice(2, 4)}년 `}${waiverPeriodLabel(waiver)}`;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-caption font-bold text-dim">콕 면제권</span>
      {waivers?.length === 0 && <p className="text-caption text-faint">받은 면제권이 없어요</p>}
      {waivers?.map((waiver) => {
        const [, usedMonth, usedDay] = (waiver.usedDate ?? '').split('-').map(Number);
        const expired = !waiver.usedDate && waiver.validUntil < today;
        return (
          <div key={waiver.id} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg bg-panel2 px-3 py-2 text-sm">
            <span
              className={`shrink-0 rounded-md px-1.5 py-0.5 text-caption font-bold whitespace-nowrap ${
                waiver.kind === 'FULL' ? 'bg-gold/15 text-gold' : 'bg-court/10 text-court'
              }`}
            >
              {KIND_LABEL[waiver.kind]}
              {waiver.couponNo && <span className="tabular ml-1">{waiver.couponNo}</span>}
            </span>
            <span className="shrink-0 text-caption whitespace-nowrap text-dim">{REASON_LABEL[waiver.reason]}</span>
            <span className="tabular shrink-0 text-caption whitespace-nowrap text-faint">{period(waiver)}</span>
            <span className={`tabular shrink-0 text-caption whitespace-nowrap ${waiver.usedDate ? 'text-dim' : expired ? 'text-faint line-through' : 'text-amber'}`}>
              {waiver.usedDate ? `${usedMonth}/${usedDay} 사용` : expired ? '소멸' : '미사용'}
            </span>
            <span className="ml-auto flex shrink-0 gap-1.5">
              <button
                onClick={() => setEditing(editing === waiver.id ? null : waiver.id)}
                aria-expanded={editing === waiver.id}
                className="tap h-8 rounded-lg border border-line px-2 text-xs whitespace-nowrap text-dim"
              >
                고치기
              </button>
              <ConfirmButton
                label="지우기"
                confirmLabel={waiver.usedDate ? '사용 기록도 지움' : '한 번 더'}
                title="두 번 누르면 지워요"
                onConfirm={() => void remove(waiver.id)}
                className="tap h-8 rounded-lg border px-2 text-xs whitespace-nowrap"
                idleCls="border-line text-dim"
                armedCls="border-coral bg-coral/15 text-coral"
              />
            </span>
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
          </div>
        );
      })}
      {error && <p className="text-caption text-coral">{error}</p>}
      {editing === 'new' ? (
        <div className="rounded-xl border border-line p-3">
          <WaiverForm initial={defaultWaiver(today)} submitLabel="면제권 주기" onSubmit={grant} onCancel={() => setEditing(null)} />
        </div>
      ) : (
        <button onClick={() => setEditing('new')} className="tap h-11 rounded-xl bg-panel2 text-body-sm font-bold text-court">
          + 면제권 주기
        </button>
      )}
    </div>
  );
}
