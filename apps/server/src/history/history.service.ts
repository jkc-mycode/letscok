import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  IHistoryMemberGame,
  IHistoryMemberSessionPage,
  IHistoryMemberStats,
  IHistoryMonthlyAttendance,
  IHistoryNoShow,
  IHistoryRankingEntry,
  IHistorySessionDetail,
  IHistorySessionListResponse,
  MemberRole,
} from '@letscok/shared-types';
import { toDateString } from '../common/utils/date.util';
import { COUNTED_ATTENDANCE, memberAttendanceStats, nameTagsOf } from '../common/utils/member-stats';
import { withSlots } from '../common/utils/game-slots';
import type { Member } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type DayRange = { from: Date; to: Date };

// 집계할 모임 날짜 범위 — 랭킹과 개인 전적이 같은 경계를 써야 랭킹 줄의 숫자와 개인 화면의 숫자가 같다
// 달력으로 고른 기간(range)이 있으면 개월 수는 무시한다
function periodOf(months?: number, range?: DayRange): { since?: Date; until?: Date } {
  if (range) return { since: range.from, until: range.to };
  if (!months) return {};
  const since = new Date();
  since.setMonth(since.getMonth() - months);
  since.setUTCHours(24, 0, 0, 0); // 모임 날짜에는 시각이 없다 — N개월 전 지금 시각보다 뒤인 첫 날짜로 맞춘다
  return { since };
}

const toNoShow = (row: { id: string; member: Member }): IHistoryNoShow => ({
  id: row.id,
  memberId: row.member.id,
  name: row.member.name,
  grade: row.member.grade,
  gender: row.member.gender,
  isGuest: row.member.isGuest,
});

// 히스토리/전적 조회 — 노쇼 기록 말고는 읽기 전용. 이미 쌓인 데이터의 집계라 사전 집계 테이블 없이
// 조회 시 계산한다 (주 1~2회 모임 × 수십 명 규모 — 느려지면 그때 측정 후 도입)
@Injectable()
export class HistoryService {
  constructor(private readonly prisma: PrismaService) {}

  // 지난 모임 목록 — 종료(CLOSED)된 세션만, 최신순
  async listSessions(page: number, limit: number): Promise<IHistorySessionListResponse> {
    const [sessions, total] = await Promise.all([
      this.prisma.session.findMany({
        where: { status: 'CLOSED' },
        orderBy: [{ date: 'desc' }, { openedAt: 'desc' }], // 같은 날 두 모임은 2부가 위로
        skip: (page - 1) * limit,
        take: limit,
        include: {
          _count: {
            select: {
              attendances: { where: COUNTED_ATTENDANCE }, // 콕 확인한 출석만
              games: { where: { status: 'FINISHED' } }, // CANCELED는 없던 게임 취급
            },
          },
        },
      }),
      this.prisma.session.count({ where: { status: 'CLOSED' } }),
    ]);

    const parts = await this.dayParts(sessions);
    return {
      sessions: sessions.map((session) => ({
        id: session.id,
        date: toDateString(session.date),
        part: parts.get(session.id) ?? null,
        label: session.label,
        attendeeCount: session._count.attendances,
        finishedGameCount: session._count.games,
      })),
      total,
      page,
      limit,
    };
  }

  // 모임 상세 — 출석자(그날 많이 뛴 순) + 완료 게임 목록(시작 시각 순)
  async getSessionDetail(id: string): Promise<IHistorySessionDetail> {
    const session = await this.prisma.session.findUnique({
      where: { id },
      include: {
        _count: {
          select: { attendances: { where: COUNTED_ATTENDANCE }, games: { where: { status: 'FINISHED' } } },
        },
      },
    });
    if (!session) {
      throw new NotFoundException('모임 기록을 찾을 수 없습니다.');
    }

    const [attendances, games, noShows] = await Promise.all([
      this.prisma.attendance.findMany({
        where: { sessionId: id, ...COUNTED_ATTENDANCE }, // 체크인만 하고 콕을 안 낸 사람은 출석자가 아니다
        include: { member: true },
        orderBy: { gamesPlayed: 'desc' },
      }),
      this.prisma.game.findMany({
        where: { sessionId: id, status: 'FINISHED' },
        include: {
          court: true, // 해제(soft-delete)된 코트여도 FK가 살아 있어 번호 표시 가능
          players: { include: { attendance: { include: { member: true } } } },
        },
        orderBy: { startedAt: 'asc' },
      }),
      this.prisma.noShow.findMany({ where: { sessionId: id }, include: { member: true }, orderBy: { member: { name: 'asc' } } }),
    ]);

    return {
      session: {
        id: session.id,
        date: toDateString(session.date),
        part: (await this.dayParts([session])).get(session.id) ?? null,
        label: session.label,
        attendeeCount: session._count.attendances,
        finishedGameCount: session._count.games,
      },
      // 퇴장(LEFT)했던 사람도 그날 왔던 사람이므로 포함
      attendees: attendances.map((attendance) => ({
        memberId: attendance.memberId,
        name: attendance.member.name,
        grade: attendance.member.grade,
        gender: attendance.member.gender,
        isGuest: attendance.member.isGuest,
        gamesPlayed: attendance.gamesPlayed,
      })),
      games: games.map((game) => ({
        id: game.id,
        courtNo: game.court?.courtNo ?? null,
        startedAt: game.startedAt?.toISOString() ?? null,
        endedAt: game.endedAt?.toISOString() ?? null,
        players: game.players.map((player) => ({
          name: player.attendance.member.name,
          grade: player.attendance.member.grade,
        })),
        lineup: withSlots(game.players).map((player) => ({ attendanceId: player.attendanceId, slot: player.slot })),
      })),
      noShows: noShows.map(toNoShow),
    };
  }

  // 노쇼 적기 — 끝난 모임에만. 진행 중에는 늦게 올 수도 있어 아직 노쇼가 아니다
  // 같은 사람을 두 번 눌러도 한 건으로 남는다
  async addNoShow(sessionId: string, memberId: string): Promise<IHistoryNoShow> {
    const [session, member, attended] = await Promise.all([
      this.prisma.session.findUnique({ where: { id: sessionId }, select: { status: true } }),
      this.prisma.member.findUnique({ where: { id: memberId }, select: { deletedAt: true } }),
      this.prisma.attendance.findFirst({ where: { sessionId, memberId, ...COUNTED_ATTENDANCE }, select: { id: true } }),
    ]);
    if (!session) {
      throw new NotFoundException('모임 기록을 찾을 수 없습니다.');
    }
    if (!member || member.deletedAt) {
      throw new NotFoundException('모임원을 찾을 수 없습니다.');
    }
    if (session.status !== 'CLOSED') {
      throw new ConflictException('끝난 모임에만 노쇼를 기록할 수 있습니다.');
    }
    // 체크인만 되고 콕을 안 낸 사람은 출석이 아니라서 노쇼로 적을 수 있다(AI 출석이 신청자를 미리 체크인해 둔 경우)
    if (attended) {
      throw new ConflictException('그날 출석한 사람은 노쇼로 기록할 수 없습니다.');
    }

    const row = await this.prisma.noShow.upsert({
      where: { sessionId_memberId: { sessionId, memberId } },
      create: { sessionId, memberId },
      update: {},
      include: { member: true },
    });
    return toNoShow(row);
  }

  // 노쇼 지우기 — 잘못 적었거나 사정을 뒤늦게 알았을 때. 이미 없으면 그대로 둔다
  async removeNoShow(id: string): Promise<void> {
    await this.prisma.noShow.deleteMany({ where: { id } });
  }

  // 참여 랭킹 — 전체 모임원의 출석·게임 수 순위 (멤버 색인 겸용이라 0회도 포함해 맨 아래로)
  // months 지정 시 최근 N개월 출석만 집계 (전체 vs 요즘 활발한 사람 구분용)
  // range 지정 시 그 날짜 사이(양 끝 포함) 모임만 집계하고, 그 기간에 안 나온 사람은 뺀다(하루만 골라도 0회 줄이 길게 붙지 않게)
  async getRanking(months?: number, range?: DayRange): Promise<IHistoryRankingEntry[]> {
    const period = periodOf(months, range);

    const [members, byMember] = await Promise.all([
      // 삭제(익명화 포함) 회원 제외 — 명단 삭제 기능이 생기며 표면화된 기존 버그 수정.
      // 지난 모임 상세의 게임 기록에는 계속 남는다(기록 보존, attendance 경유라 이 필터와 무관)
      this.prisma.member.findMany({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
      }),
      memberAttendanceStats(this.prisma, period),
    ]);

    const tags = nameTagsOf(members); // 기간에 안 나와 빠지는 사람까지 넣고 매긴다 — 기간을 바꿔도 꼬리표가 그대로
    return members
      .filter((member) => !range || byMember.has(member.id))
      .map((member) => {
        const agg = byMember.get(member.id);
        return {
          memberId: member.id,
          name: member.name,
          grade: member.grade,
          gender: member.gender,
          isGuest: member.isGuest,
          role: member.role,
          sameNameTag: tags.get(member.id) ?? null,
          totalSessions: agg?.totalSessions ?? 0,
          totalGames: agg?.totalGames ?? 0,
          lastAttendedDate: agg?.lastDate ? toDateString(agg.lastDate) : null,
        };
      })
      .sort(
        (a, b) =>
          b.totalSessions - a.totalSessions ||
          b.totalGames - a.totalGames ||
          a.name.localeCompare(b.name, 'ko'), // 동률은 이름순으로 안정 정렬
      );
  }

  // 모임이 있던 날짜 — 랭킹의 기간 달력에 점으로 표시한다. 콕 확인한 출석이 한 명이라도 있는 날만(랭킹에 잡히는 날과 같게)
  async listSessionDates(): Promise<string[]> {
    const sessions = await this.prisma.session.findMany({
      where: { attendances: { some: COUNTED_ATTENDANCE } },
      select: { date: true },
      distinct: ['date'],
      orderBy: { date: 'asc' },
    });
    return sessions.map((session) => toDateString(session.date));
  }

  // 한 달 출석표 — 공지에서 뺄 모임(비정기벙·야간벙)을 화면이 고르므로 횟수를 세지 않고 사람별 출석 모임을 준다
  async getMonthlyAttendance(year: number, month: number): Promise<IHistoryMonthlyAttendance> {
    const inMonth = { date: { gte: new Date(Date.UTC(year, month - 1, 1)), lte: new Date(Date.UTC(year, month, 0)) } };
    const [sessions, attendances, members] = await Promise.all([
      this.prisma.session.findMany({
        where: { ...inMonth, attendances: { some: COUNTED_ATTENDANCE } },
        select: { id: true, date: true, label: true },
        orderBy: [{ date: 'asc' }, { openedAt: 'asc' }],
      }),
      this.prisma.attendance.findMany({
        where: { ...COUNTED_ATTENDANCE, session: inMonth },
        select: { memberId: true, sessionId: true },
      }),
      this.prisma.member.findMany({ where: { deletedAt: null }, orderBy: { name: 'asc' } }),
    ]);

    const byMember = new Map<string, string[]>();
    for (const attendance of attendances) {
      byMember.set(attendance.memberId, [...(byMember.get(attendance.memberId) ?? []), attendance.sessionId]);
    }
    const [parts, tags] = [await this.dayParts(sessions), nameTagsOf(members)];
    return {
      sessions: sessions.map((session) => ({
        id: session.id,
        date: toDateString(session.date),
        part: parts.get(session.id) ?? null,
        label: session.label,
      })),
      members: members
        .filter((member) => byMember.has(member.id))
        .map((member) => ({
          memberId: member.id,
          name: member.name,
          isGuest: member.isGuest,
          role: member.role,
          sameNameTag: tags.get(member.id) ?? null,
          sessionIds: byMember.get(member.id) ?? [],
        })),
    };
  }

  // 개인 전적 — 누적 출석/게임 + 함께 뛴 파트너 top 5 + 최근 모임별 게임 수
  // months·range 는 랭킹과 같은 뜻 — 주면 모든 숫자를 그 기간으로만 세고, 모임 목록도 최근 10개 대신 그 기간 전부를 준다
  async getMemberStats(memberId: string, months?: number, range?: DayRange): Promise<IHistoryMemberStats> {
    const member = await this.prisma.member.findUnique({ where: { id: memberId } });
    if (!member) {
      throw new NotFoundException('모임원을 찾을 수 없습니다.');
    }

    // 출석 이력 (세션 날짜 포함, 최신순) — 총 출석·총 게임·최근 출석일·최근 모임 목록의 원천. 콕 확인한 출석만
    const { since, until } = periodOf(months, range);
    const inPeriod = since || until ? { session: { date: { gte: since, lte: until } } } : {};
    const attendances = await this.prisma.attendance.findMany({
      where: { memberId, ...COUNTED_ATTENDANCE, ...inPeriod },
      include: { session: true },
      orderBy: [{ session: { date: 'desc' } }, { session: { openedAt: 'desc' } }],
    });

    // 이 사람이 뛴 완료 게임들 → 같은 게임의 다른 참가자를 세면 파트너 통계
    const myGamePlayers = await this.prisma.gamePlayer.findMany({
      where: {
        attendance: { memberId, ...inPeriod },
        game: { status: 'FINISHED' },
      },
      select: { gameId: true },
    });
    const gameIds = myGamePlayers.map((row) => row.gameId);
    const coPlayers = gameIds.length
      ? await this.prisma.gamePlayer.findMany({
          where: {
            gameId: { in: gameIds },
            attendance: { memberId: { not: memberId } },
          },
          include: { attendance: { include: { member: true } } },
        })
      : [];

    const partnerCounts = new Map<string, { name: string; role: MemberRole; count: number }>();
    for (const row of coPlayers) {
      const other = row.attendance.member;
      const entry = partnerCounts.get(other.id) ?? { name: other.name, role: other.role, count: 0 };
      entry.count += 1;
      partnerCounts.set(other.id, entry);
    }
    const topPartners = [...partnerCounts.entries()]
      .map(([id, { name, role, count }]) => ({ memberId: id, name, role, gamesTogether: count }))
      .sort((x, y) => y.gamesTogether - x.gamesTogether)
      .slice(0, 5);
    // 이 화면에 나오는 이름과 같은 이름을 가진 사람만 불러 꼬리표를 매긴다
    const tags = nameTagsOf(
      await this.prisma.member.findMany({
        where: { deletedAt: null, name: { in: [member.name, ...topPartners.map((partner) => partner.name)] } },
        select: { id: true, name: true, birthDate: true, createdAt: true },
      }),
    );

    const noShows = await this.prisma.noShow.findMany({
      where: { memberId, ...inPeriod },
      orderBy: [{ session: { date: 'desc' } }, { session: { openedAt: 'desc' } }],
      select: { session: { select: { id: true, date: true, label: true } } },
    });

    const listed = since || until ? attendances : attendances.slice(0, 10);
    const recentParts = await this.dayParts([...listed, ...noShows].map((row) => row.session));
    return {
      memberId: member.id,
      name: member.name,
      grade: member.grade,
      gender: member.gender,
      isGuest: member.isGuest,
      role: member.role,
      sameNameTag: tags.get(member.id) ?? null,
      totalSessions: new Set(attendances.map((a) => a.session.date.getTime())).size, // 같은 날 두 모임은 하루 1회
      totalGames: attendances.reduce((sum, a) => sum + a.gamesPlayed, 0),
      lastAttendedDate: attendances[0] ? toDateString(attendances[0].session.date) : null,
      topPartners: topPartners.map((partner) => ({ ...partner, sameNameTag: tags.get(partner.memberId) ?? null })),
      noShows: noShows.map(({ session }) => ({
        sessionId: session.id,
        date: toDateString(session.date),
        part: recentParts.get(session.id) ?? null,
        label: session.label,
      })),
      recentSessions: listed.map((attendance) => ({
        sessionId: attendance.sessionId,
        date: toDateString(attendance.session.date),
        part: recentParts.get(attendance.sessionId) ?? null,
        label: attendance.session.label,
        gamesPlayed: attendance.gamesPlayed,
      })),
    };
  }

  // 개인 출석 이력 한 쪽 — 최신순. 진행 중인 오늘 모임도 출석했으면 포함
  async getMemberSessions(memberId: string, page: number, limit: number): Promise<IHistoryMemberSessionPage> {
    const member = await this.prisma.member.findUnique({ where: { id: memberId }, select: { id: true } });
    if (!member) {
      throw new NotFoundException('모임원을 찾을 수 없습니다.');
    }

    const [attendances, total, noShows] = await Promise.all([
      this.prisma.attendance.findMany({
        where: { memberId, ...COUNTED_ATTENDANCE },
        orderBy: [{ session: { date: 'desc' } }, { session: { openedAt: 'desc' } }, { id: 'desc' }], // 같은 날짜 두 모임도 2부가 위로, 쪽 경계에서 겹치거나 빠지지 않게
        skip: (page - 1) * limit,
        take: limit,
        select: { sessionId: true, gamesPlayed: true, session: { select: { id: true, date: true, label: true } } },
      }),
      this.prisma.attendance.count({ where: { memberId, ...COUNTED_ATTENDANCE } }),
      this.prisma.noShow.findMany({
        where: { memberId },
        orderBy: [{ session: { date: 'desc' } }, { session: { openedAt: 'desc' } }],
        select: { session: { select: { id: true, date: true, label: true } } },
      }),
    ]);

    const parts = await this.dayParts([...attendances, ...noShows].map((row) => row.session));
    return {
      items: attendances.map((attendance) => ({
        sessionId: attendance.sessionId,
        date: toDateString(attendance.session.date),
        part: parts.get(attendance.sessionId) ?? null,
        label: attendance.session.label,
        gamesPlayed: attendance.gamesPlayed,
      })),
      total,
      noShows: noShows.map(({ session }) => ({
        sessionId: session.id,
        date: toDateString(session.date),
        part: parts.get(session.id) ?? null,
        label: session.label,
      })),
      page,
      limit,
    };
  }

  // 같은 날 모임이 둘 이상인 날짜만 시작 순서(1부·2부)를 매긴다 — 진행 중 모임도 순서에 넣는다(그날 몇 번째였는지)
  private async dayParts(sessions: { id: string; date: Date }[]): Promise<Map<string, number>> {
    if (sessions.length === 0) return new Map();
    const dates = [...new Set(sessions.map((session) => session.date.getTime()))].map((time) => new Date(time));
    const sameDays = await this.prisma.session.findMany({
      where: { date: { in: dates } },
      select: { id: true, date: true },
      orderBy: [{ date: 'asc' }, { openedAt: 'asc' }],
    });
    const byDate = new Map<number, string[]>();
    for (const session of sameDays) {
      const ids = byDate.get(session.date.getTime()) ?? [];
      ids.push(session.id);
      byDate.set(session.date.getTime(), ids);
    }
    const parts = new Map<string, number>();
    for (const ids of byDate.values()) {
      if (ids.length > 1) ids.forEach((id, index) => parts.set(id, index + 1));
    }
    return parts;
  }

  // 그날 이 사람이 뛴 완료 게임 — 자리 0·1이 한 팀, 2·3이 상대
  async getMemberSessionGames(memberId: string, sessionId: string): Promise<IHistoryMemberGame[]> {
    const attendance = await this.prisma.attendance.findFirst({
      where: { memberId, sessionId },
      select: { id: true },
    });
    if (!attendance) {
      throw new NotFoundException('그날 출석 기록을 찾을 수 없습니다.');
    }

    const games = await this.prisma.game.findMany({
      where: { sessionId, status: 'FINISHED', players: { some: { attendanceId: attendance.id } } },
      include: {
        court: true, // 해제(soft-delete)된 코트여도 번호 표시
        // 자리 도입 전 데이터는 들어온 순서로 자리를 본다(withSlots) — id(cuid)가 생성 순
        players: { include: { attendance: { include: { member: true } } }, orderBy: { id: 'asc' } },
      },
      orderBy: { startedAt: 'asc' },
    });

    return games.map((game) => {
      const toPlayer = (p: (typeof game.players)[number]) => ({
        name: p.attendance.member.name,
        grade: p.attendance.member.grade,
      });
      const others = game.players.filter((p) => p.attendanceId !== attendance.id);
      const base = {
        id: game.id,
        courtNo: game.court?.courtNo ?? null,
        startedAt: game.startedAt?.toISOString() ?? null,
        endedAt: game.endedAt?.toISOString() ?? null,
      };
      // 팀이 정해진 적 없는 옛 게임 — 들어온 순서로 나누면 틀린 팀을 보여 줄 수 있어 함께 뛴 사람만
      if (game.players.some((p) => p.slot === null)) {
        return { ...base, teamsKnown: false, partners: others.map(toPlayer), opponents: [] };
      }
      const slotted = withSlots(game.players);
      const mySlot = slotted.find((p) => p.attendanceId === attendance.id)!.slot;
      const sameTeam = (slot: number) => (slot < 2) === (mySlot < 2);
      return {
        ...base,
        teamsKnown: true,
        partners: slotted.filter((p) => p.attendanceId !== attendance.id && sameTeam(p.slot)).map(toPlayer),
        opponents: slotted.filter((p) => !sameTeam(p.slot)).map(toPlayer),
      };
    });
  }
}
