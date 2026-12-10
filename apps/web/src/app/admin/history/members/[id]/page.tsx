'use client';

import { IHistoryMemberStats } from '@letscok/shared-types';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AdminGate } from '@/components/admin-gate';
import { GenderMarker, GradeBadge, GuestMark, RoleCrown, SameNameTag } from '@/components/badges';
import { HistoryBackLink, historyHref, useHistoryPeriod } from '@/components/history-tabs';
import { InstallPrompt } from '@/components/install-prompt';
import { dayWithWeekday, rangeLabel } from '@/lib/calendar';
import { useApiQuery } from '@/lib/use-api-query';
import { sessionTag } from '@/lib/session-report';

export default function MemberStatsPage() {
  return (
    <AdminGate title="지난 모임 기록">
      <MemberStats />
    </AdminGate>
  );
}

function MemberStats() {
  const { id } = useParams<{ id: string }>();
  // 랭킹에서 기간을 고르고 들어왔으면 그 기간의 기록만 — 없으면 전체 기록에 최근 모임 10개
  const period = useHistoryPeriod();
  const query = !period ? '' : 'months' in period ? `?months=${period.months}` : `?from=${period.from}&to=${period.to}`;
  const { data: stats, error } = useApiQuery<IHistoryMemberStats>(`/history/members/${id}${query}`, '전적을 불러오지 못했습니다.');

  return (
    <main className="fade-in mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-5 p-6">
      <InstallPrompt app="admin" />
      <header>
        <HistoryBackLink />
        {stats && (
          <div className="mt-1 flex items-center gap-2">
            <GradeBadge grade={stats.grade} />
            <RoleCrown role={stats.role} />
            <h1 className="min-w-0 truncate text-2xl font-bold">{stats.name}</h1>
            <SameNameTag tag={stats.sameNameTag} />
            <GenderMarker gender={stats.gender} />
            {stats.isGuest && <GuestMark size="full" />}
          </div>
        )}
        {period && (
          <p className="mt-1 text-xs text-court">
            {'months' in period ? `최근 ${period.months}개월` : rangeLabel(period)} 기록
          </p>
        )}
      </header>

      {error && <p className="py-10 text-center text-sm text-coral">{error}</p>}
      {!error && stats === null && (
        <p className="py-10 text-center text-sm text-dim">불러오는 중...</p>
      )}

      {stats && (
        <>
          {/* 누적 요약 */}
          <section className="grid grid-cols-3 gap-2">
            {[
              { label: period ? '출석' : '총 출석', value: `${stats.totalSessions}회` },
              { label: period ? '게임' : '총 게임', value: `${stats.totalGames}판` },
              { label: '최근 출석', value: stats.lastAttendedDate ?? '없음' },
            ].map((item) => (
              <div
                key={item.label}
                className="flex flex-col items-center gap-1 rounded-xl bg-panel p-4"
              >
                <span className="text-xs text-faint">{item.label}</span>
                <span className="tabular text-center font-mono text-sm font-bold">
                  {item.value}
                </span>
              </div>
            ))}
          </section>

          {/* 노쇼가 있는 사람만 — 없는 사람의 화면은 그대로 */}
          {stats.noShows.length > 0 && (
            <section>
              <h2 className="pb-2 text-sm font-bold text-coral">노쇼 {stats.noShows.length}회</h2>
              <div className="flex flex-col gap-2">
                {stats.noShows.map((noShow) => (
                  <Link
                    key={noShow.sessionId}
                    href={historyHref(`/admin/history/${noShow.sessionId}`, 'member')}
                    className="flex items-center rounded-xl bg-coral/10 p-3 text-sm transition-colors hover:bg-coral/15"
                  >
                    <span className="font-medium">
                      {dayWithWeekday(noShow.date)}
                      {sessionTag(noShow) && <span className="ml-1.5 text-xs text-sky">{sessionTag(noShow)}</span>}
                    </span>
                    <span className="ml-auto text-xs font-bold text-coral">노쇼</span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          <section>
            <h2 className="pb-2 text-sm font-bold text-court">함께 뛴 사람 top 5</h2>
            {stats.topPartners.length === 0 && (
              <p className="py-6 text-center text-sm text-faint">{period ? '이 기간에 함께 뛴 기록이 없어요' : '아직 함께 뛴 기록이 없어요'}</p>
            )}
            <div className="flex flex-col gap-2">
              {stats.topPartners.map((partner, index) => (
                <Link
                  key={partner.memberId}
                  href={historyHref(`/admin/history/members/${partner.memberId}`, 'member', period)}
                  className="flex items-center gap-3 rounded-xl bg-panel p-3 transition-colors hover:bg-panel2"
                >
                  <span className="w-4 text-center text-xs font-bold text-faint">{index + 1}</span>
                  <RoleCrown role={partner.role} />
                  <span className="min-w-0 truncate font-medium">{partner.name}</span>
                  <SameNameTag tag={partner.sameNameTag} />
                  <span className="tabular ml-auto shrink-0 font-mono text-xs text-dim">
                    {partner.gamesTogether}게임
                  </span>
                </Link>
              ))}
            </div>
          </section>

          <section>
            <h2 className="pb-2 text-sm font-bold text-amber">{period ? '이 기간의 모임' : '최근 모임'}</h2>
            {stats.recentSessions.length === 0 && (
              <p className="py-6 text-center text-sm text-faint">출석 기록이 없어요</p>
            )}
            <div className="flex flex-col gap-2">
              {stats.recentSessions.map((session) => (
                <div
                  key={session.sessionId} // 같은 날 두 모임이면 날짜가 겹친다
                  className="flex items-center rounded-xl bg-panel p-3 text-sm"
                >
                  <span className="font-medium">
                    {dayWithWeekday(session.date)}
                    {sessionTag(session) && <span className="ml-1.5 text-xs text-sky">{sessionTag(session)}</span>}
                  </span>
                  <span className="tabular ml-auto font-mono text-xs text-dim">
                    {session.gamesPlayed}게임
                  </span>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
