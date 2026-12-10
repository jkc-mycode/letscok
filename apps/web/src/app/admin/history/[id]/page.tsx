'use client';

import { IHistoryNoShow, IHistorySessionDetail, IMember } from '@letscok/shared-types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AdminGate } from '@/components/admin-gate';
import { GradeBadge, PersonName } from '@/components/badges';
import { ClearableInput } from '@/components/clearable-input';
import { ConfirmButton } from '@/components/confirm-button';
import { Sheet } from '@/components/sheet';
import { HistoryBackLink, historyHref } from '@/components/history-tabs';
import { EntryFeeSheet } from '@/components/entry-fee-sheet';
import { SessionReportModal } from '@/components/session-report-modal';
import { InstallPrompt } from '@/components/install-prompt';
import { api, ApiError } from '@/lib/api';
import { dayWithWeekday } from '@/lib/calendar';
import { useApiQuery } from '@/lib/use-api-query';
import { useMemberSearch } from '@/lib/use-member-search';
import { sessionTag } from '@/lib/session-report';
import { timeLabel } from '@/lib/session-report';

export default function HistoryDetailPage() {
  return (
    <AdminGate title="지난 모임 기록">
      <HistoryDetail />
    </AdminGate>
  );
}

// 노쇼 추가 시트 — 이름을 찾아 누르면 바로 기록된다. 여러 명을 이어서 적을 수 있게 열어 둔다
function NoShowAddSheet({
  sessionId,
  detail,
  onAdded,
  onClose,
}: {
  sessionId: string;
  detail: IHistorySessionDetail;
  onAdded: (noShow: IHistoryNoShow) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const results = useMemberSearch(query, { admin: true });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const attended = new Set(detail.attendees.map((attendee) => attendee.memberId));
  const marked = new Set(detail.noShows.map((noShow) => noShow.memberId));

  const add = async (member: IMember) => {
    setBusyId(member.id);
    setError(null);
    try {
      onAdded(await api<IHistoryNoShow>(`/history/sessions/${sessionId}/no-shows`, { method: 'POST', admin: true, body: { memberId: member.id } }));
    } catch (e) {
      setError(`${member.name}님 실패 — ${e instanceof ApiError ? e.message : '요청에 실패했습니다.'}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Sheet
      ariaLabel="노쇼 추가"
      dismissible={false}
      onClose={onClose}
      height="h-[80dvh] sm:h-[min(640px,80dvh)]"
      bodyClassName="flex min-h-0 flex-1 flex-col"
      header={
        <>
          <h2 className="shrink-0 text-heading font-bold whitespace-nowrap">노쇼 추가</h2>
          <p className="min-w-0 truncate text-caption text-faint">참석을 누르고 연락 없이 안 온 사람</p>
        </>
      }
    >
      <ClearableInput
        autoComplete="off"
        enterKeyHint="search"
        aria-label="모임원 이름 검색"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="이름으로 검색"
        className="h-12 rounded-xl border-2 border-transparent bg-panel2 px-4 text-body outline-none placeholder:text-faint focus:border-court"
        onClear={() => setQuery('')}
      />
      {error && <p className="pt-2 text-body-sm font-medium text-coral">{error}</p>}
      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-1 scroll-area">
        {results.map((member) => {
          const note = attended.has(member.id) ? '출석함' : marked.has(member.id) ? '노쇼 기록됨' : null;
          return (
            <button
              key={member.id}
              onClick={() => void add(member)}
              disabled={note !== null || busyId !== null}
              className={`flex min-h-14 shrink-0 items-center gap-2.5 rounded-xl bg-panel2 px-3 text-left ${note ? 'opacity-50' : ''}`}
            >
              <PersonName person={member} nameClassName="truncate text-body font-medium" />
              {note && (
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-caption font-medium ${marked.has(member.id) ? 'bg-coral/15 text-coral' : 'bg-court/15 text-court'}`}>
                  {note}
                </span>
              )}
              {/* 동명이인 구분용 생년월일 */}
              <span className={`ml-auto shrink-0 text-caption ${member.isGuest ? 'text-sky' : 'tabular font-mono text-dim'}`}>
                {member.isGuest ? '게스트' : (member.birthDate ?? '생년월일 없음')}
              </span>
            </button>
          );
        })}
        {results.length === 0 && (
          <p className="py-6 text-center text-body-sm text-faint">
            {query.trim() ? '검색 결과가 없어요' : '이름으로 찾아 누르면 바로 노쇼로 기록돼요'}
          </p>
        )}
      </div>
    </Sheet>
  );
}

function HistoryDetail() {
  const { id } = useParams<{ id: string }>();
  const { data: detail, error, setData } = useApiQuery<IHistorySessionDetail>(`/history/sessions/${id}`, '기록을 불러오지 못했습니다.');
  const [noShowOpen, setNoShowOpen] = useState(false);
  const [noShowError, setNoShowError] = useState<string | null>(null);

  const addNoShow = (noShow: IHistoryNoShow) =>
    setData((prev) =>
      prev && {
        ...prev,
        noShows: [...prev.noShows.filter((item) => item.id !== noShow.id), noShow].sort((a, b) => a.name.localeCompare(b.name, 'ko')),
      },
    );
  // 화면에서 먼저 빼고, 실패하면 되돌린다
  const removeNoShow = (noShow: IHistoryNoShow) => {
    setNoShowError(null);
    setData((prev) => prev && { ...prev, noShows: prev.noShows.filter((item) => item.id !== noShow.id) });
    api(`/history/no-shows/${noShow.id}`, { method: 'DELETE', admin: true }).catch(() => {
      addNoShow(noShow);
      setNoShowError(`${noShow.name}님 노쇼를 지우지 못했어요.`);
    });
  };
  const [reportOpen, setReportOpen] = useState(false); // 마무리 문구 — 모임 종료 직후에 못 만들었을 때 여기서 다시
  const [entryFeeOpen, setEntryFeeOpen] = useState(false); // 입장비 — 모임이 끝난 뒤 늦게 보낸 사람 체크

  return (
    <main className="fade-in mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-5 p-6">
      <InstallPrompt app="admin" />
      <header>
        <HistoryBackLink />
        <h1 className="mt-1 text-2xl font-bold">{detail ? [dayWithWeekday(detail.session.date), sessionTag(detail.session)].filter(Boolean).join(' ') : '모임 상세'}</h1>
        {detail && (
          <div className="mt-1 flex items-center gap-2">
            <p className="text-sm text-dim">
              출석 {detail.session.attendeeCount}명 · 게임 {detail.session.finishedGameCount}판
            </p>
            <button
              onClick={() => setEntryFeeOpen(true)}
              className="ml-auto h-9 shrink-0 rounded-lg bg-court/10 px-3 text-sm font-medium text-court"
            >
              입장비
            </button>
            <button
              onClick={() => setReportOpen(true)}
              className="h-9 shrink-0 rounded-lg bg-court/10 px-3 text-sm font-medium text-court"
            >
              마무리 문구
            </button>
          </div>
        )}
      </header>
      {reportOpen && <SessionReportModal sessionId={id} onClose={() => setReportOpen(false)} />}
      {entryFeeOpen && <EntryFeeSheet sessionId={id} onClose={() => setEntryFeeOpen(false)} />}
      {noShowOpen && detail && (
        <NoShowAddSheet sessionId={id} detail={detail} onAdded={addNoShow} onClose={() => setNoShowOpen(false)} />
      )}

      {error && <p className="py-10 text-center text-sm text-coral">{error}</p>}
      {!error && detail === null && (
        <p className="py-10 text-center text-sm text-dim">불러오는 중...</p>
      )}

      {detail && (
        <>
          <section>
            <h2 className="pb-2 text-sm font-bold text-court">출석자</h2>
            <div className="flex flex-col gap-2">
              {detail.attendees.map((attendee) => (
                <Link
                  key={attendee.memberId}
                  href={historyHref(`/admin/history/members/${attendee.memberId}`, 'session')}
                  className="flex items-center gap-2 rounded-xl bg-panel p-3 transition-colors hover:bg-panel2"
                >
                  <PersonName person={attendee} guest="full" />
                  <span className="tabular ml-auto font-mono text-xs text-dim">
                    {attendee.gamesPlayed}게임
                  </span>
                </Link>
              ))}
            </div>
          </section>

          <section>
            <div className="flex items-center pb-2">
              <h2 className="text-sm font-bold text-coral">
                노쇼{detail.noShows.length > 0 && ` ${detail.noShows.length}명`}
              </h2>
              <button
                onClick={() => setNoShowOpen(true)}
                className="ml-auto h-9 shrink-0 rounded-lg bg-coral/10 px-3 text-sm font-medium text-coral"
              >
                + 노쇼 추가
              </button>
            </div>
            {noShowError && <p className="pb-2 text-sm text-coral">{noShowError}</p>}
            {detail.noShows.length === 0 && <p className="py-3 text-center text-sm text-faint">기록된 노쇼가 없어요</p>}
            <div className="flex flex-col gap-2">
              {detail.noShows.map((noShow) => (
                <div key={noShow.id} className="flex items-center gap-2 rounded-xl bg-panel p-3">
                  <PersonName person={noShow} guest="full" />
                  <ConfirmButton
                    label="지우기"
                    confirmLabel="한 번 더"
                    onConfirm={() => removeNoShow(noShow)}
                    className="tap ml-auto h-7 rounded-lg border px-2.5 text-xs font-medium"
                    idleCls="border-line text-dim"
                  />
                </div>
              ))}
            </div>
          </section>

          <section>
            <h2 className="pb-2 text-sm font-bold text-amber">게임 기록</h2>
            {detail.games.length === 0 && (
              <p className="py-6 text-center text-sm text-faint">완료된 게임이 없어요</p>
            )}
            <div className="flex flex-col gap-2">
              {detail.games.map((game, index) => (
                <div key={game.id} className="rounded-xl bg-panel p-3">
                  <div className="flex items-center gap-2 text-xs text-dim">
                    <span className="font-bold text-amber">{index + 1}</span>
                    <span>{game.courtNo ? `${game.courtNo}번 코트` : '코트 미상'}</span>
                    <span className="tabular ml-auto font-mono">
                      {timeLabel(game.startedAt)} ~ {timeLabel(game.endedAt)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm font-medium">
                    {game.players.map((player, i) => (
                      <span key={i} className="flex items-center gap-1">
                        <GradeBadge grade={player.grade} />
                        {player.name}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
