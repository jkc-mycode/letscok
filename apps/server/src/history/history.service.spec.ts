import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { HistoryService } from './history.service';

// 히스토리 집계 통합 테스트 — 실제 Prisma+테스트 DB로 목록/상세/개인 전적의 계산 정확성을 검증

const prisma = new PrismaService();
const service = new HistoryService(prisma);

let seq = 0;

async function seedMember(name?: string) {
  return prisma.member.create({
    data: {
      name: name ?? `기록${++seq}`,
      grade: 'C',
      gender: 'MALE',
      birthDate: new Date('2000-01-01'),
    },
  });
}

async function seedClosedSession(date: string) {
  return prisma.session.create({
    data: { date: new Date(date), status: 'CLOSED', closedAt: new Date() },
  });
}

async function seedAttendance(
  sessionId: string,
  memberId: string,
  gamesPlayed = 0,
  status: 'CHECKED_IN' | 'LEFT' = 'CHECKED_IN',
  confirmed = true, // 콕 확인 — 출석으로 세는 기준
) {
  return prisma.attendance.create({
    data: { sessionId, memberId, gamesPlayed, status, shuttleConfirmedAt: confirmed ? new Date() : null },
  });
}

// 완료된 게임을 결과 상태 그대로 심는다 (상태 전이는 games.service.spec.ts가 검증하므로 여기선 최종형만 필요)
async function seedFinishedGame(sessionId: string, attendanceIds: string[], courtId?: string) {
  return prisma.game.create({
    data: {
      sessionId,
      courtId,
      status: 'FINISHED',
      startedAt: new Date('2026-01-01T11:00:00Z'),
      endedAt: new Date('2026-01-01T11:20:00Z'),
      players: { createMany: { data: attendanceIds.map((attendanceId) => ({ attendanceId })) } },
    },
  });
}

beforeEach(async () => {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE game_players, games, attendances, courts, sessions, members CASCADE',
  );
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('listSessions', () => {
  it('CLOSED 세션만 최신순으로, 출석·완료 게임 수를 집계한다 (CANCELED 제외)', async () => {
    const old = await seedClosedSession('2026-01-01');
    const recent = await seedClosedSession('2026-01-08');
    await prisma.session.create({ data: { date: new Date('2026-01-15') } }); // OPEN — 목록 제외

    const [m1, m2, m3, m4] = await Promise.all([
      seedMember(), seedMember(), seedMember(), seedMember(),
    ]);
    const atts = await Promise.all(
      [m1, m2, m3, m4].map((m) => seedAttendance(recent.id, m.id, 1)),
    );
    await seedFinishedGame(recent.id, atts.map((a) => a.id));
    // CANCELED는 집계에서 빠져야 한다
    await prisma.game.create({
      data: { sessionId: recent.id, status: 'CANCELED' },
    });

    const result = await service.listSessions(1, 20);

    expect(result.total).toBe(2); // OPEN 제외
    expect(result.sessions.map((s) => s.id)).toEqual([recent.id, old.id]); // 최신순
    expect(result.sessions[0]).toMatchObject({ attendeeCount: 4, finishedGameCount: 1 });
    expect(result.sessions[1]).toMatchObject({ attendeeCount: 0, finishedGameCount: 0 });
  });

  it('페이지네이션 — skip/take가 적용된다', async () => {
    await seedClosedSession('2026-01-01');
    await seedClosedSession('2026-01-08');
    await seedClosedSession('2026-01-15');

    const page2 = await service.listSessions(2, 2);
    expect(page2.total).toBe(3);
    expect(page2.sessions).toHaveLength(1);
    expect(page2.sessions[0].date).toBe('2026-01-01'); // 최신순 3번째
  });
});

describe('같은 날 여러 모임', () => {
  it('같은 날 모임이 둘 이상이면 시작 순서로 1부·2부, 하나뿐인 날은 null', async () => {
    const morning = await prisma.session.create({
      data: { date: new Date('2026-03-01'), status: 'CLOSED', openedAt: new Date('2026-03-01T01:00:00Z'), closedAt: new Date() },
    });
    const evening = await prisma.session.create({
      data: { date: new Date('2026-03-01'), status: 'CLOSED', openedAt: new Date('2026-03-01T10:00:00Z'), closedAt: new Date() },
    });
    const single = await seedClosedSession('2026-02-01');
    const member = await seedMember();
    await seedAttendance(morning.id, member.id, 2);
    await seedAttendance(evening.id, member.id, 3);

    const { sessions } = await service.listSessions(1, 10);
    expect(sessions.map((s) => [s.id, s.part])).toEqual([
      [evening.id, 2], // 같은 날은 2부가 위로
      [morning.id, 1],
      [single.id, null],
    ]);
    expect((await service.getSessionDetail(evening.id)).session.part).toBe(2);

    // 출석은 하루 한 번 — 같은 날 두 모임에 다 와도 1회. 모임별 목록·게임 수는 따로 남는다
    const stats = await service.getMemberStats(member.id);
    expect(stats.totalSessions).toBe(1);
    expect(stats.totalGames).toBe(5);
    expect((await service.getRanking()).find((r) => r.memberId === member.id)?.totalSessions).toBe(1);
    expect(stats.recentSessions.map((r) => [r.sessionId, r.part])).toEqual([
      [evening.id, 2],
      [morning.id, 1],
    ]);
    const page = await service.getMemberSessions(member.id, 1, 10);
    expect(page.items.map((i) => i.part)).toEqual([2, 1]);
  });

  it('동시에 연 모임(여복·남복)은 이름도 함께 준다', async () => {
    const women = await prisma.session.create({
      data: { date: new Date('2026-03-08'), label: '여복', status: 'CLOSED', closedAt: new Date() },
    });
    const member = await seedMember();
    await seedAttendance(women.id, member.id, 1);

    expect((await service.listSessions(1, 10)).sessions[0].label).toBe('여복');
    expect((await service.getSessionDetail(women.id)).session.label).toBe('여복');
    expect((await service.getMemberStats(member.id)).recentSessions[0].label).toBe('여복');
    expect((await service.getMemberSessions(member.id, 1, 10)).items[0].label).toBe('여복');
  });
});

describe('getSessionDetail', () => {
  it('출석자는 그날 많이 뛴 순(LEFT 포함), 게임은 FINISHED만 4인 이름과 함께', async () => {
    const session = await seedClosedSession('2026-01-01');
    const court = await prisma.court.create({
      data: { sessionId: session.id, courtNo: 3, deletedAt: new Date() }, // 해제된 코트여도 번호 표시
    });
    const [m1, m2, m3, m4, m5] = await Promise.all([
      seedMember('가'), seedMember('나'), seedMember('다'), seedMember('라'), seedMember('마'),
    ]);
    const a1 = await seedAttendance(session.id, m1.id, 2);
    const a2 = await seedAttendance(session.id, m2.id, 1);
    const a3 = await seedAttendance(session.id, m3.id, 1);
    const a4 = await seedAttendance(session.id, m4.id, 1);
    await seedAttendance(session.id, m5.id, 0, 'LEFT'); // 일찍 간 사람도 출석자
    await seedFinishedGame(session.id, [a1.id, a2.id, a3.id, a4.id], court.id);

    const detail = await service.getSessionDetail(session.id);

    expect(detail.session.attendeeCount).toBe(5);
    expect(detail.attendees[0].name).toBe('가'); // 2게임 — 맨 위
    expect(detail.attendees.map((a) => a.name)).toContain('마'); // LEFT 포함
    expect(detail.games).toHaveLength(1);
    expect(detail.games[0].courtNo).toBe(3); // soft-delete 코트 번호 유지
    expect(detail.games[0].players.map((p) => p.name).sort()).toEqual(['가', '나', '다', '라']);
    expect(detail.games[0].players.every((p) => p.grade)).toBe(true); // 동명이인 구분용 급수 포함
    // 되돌릴 때 바로 보여 줄 선수 자리 — 자리 없는 옛 데이터도 0~3으로 채운다
    expect(detail.games[0].lineup.map((p) => p.attendanceId).sort()).toEqual([a1.id, a2.id, a3.id, a4.id].sort());
    expect(detail.games[0].lineup.map((p) => p.slot).sort()).toEqual([0, 1, 2, 3]);
  });

  it('없는 세션은 404', async () => {
    await expect(service.getSessionDetail('none')).rejects.toThrow(NotFoundException);
  });
});

describe('노쇼', () => {
  it('끝난 모임에 적으면 상세에 이름순으로 나오고, 두 번 적어도 한 건이며, 지우면 사라진다', async () => {
    const session = await seedClosedSession('2026-01-01');
    const [late, early] = await Promise.all([seedMember('나래'), seedMember('가람')]);

    const first = await service.addNoShow(session.id, late.id);
    await service.addNoShow(session.id, late.id);
    await service.addNoShow(session.id, early.id);

    expect((await service.getSessionDetail(session.id)).noShows.map((n) => n.name)).toEqual(['가람', '나래']);

    await service.removeNoShow(first.id);
    await service.removeNoShow(first.id); // 이미 지운 것을 또 지워도 오류가 아니다
    expect((await service.getSessionDetail(session.id)).noShows.map((n) => n.name)).toEqual(['가람']);
  });

  it('그날 출석한 사람은 거절하고, 체크인만 되고 콕을 안 낸 사람은 적을 수 있다', async () => {
    const session = await seedClosedSession('2026-01-01');
    const [came, absent] = await Promise.all([seedMember('가람'), seedMember('나래')]);
    await seedAttendance(session.id, came.id);
    await seedAttendance(session.id, absent.id, 0, 'CHECKED_IN', false);

    await expect(service.addNoShow(session.id, came.id)).rejects.toThrow(ConflictException);
    expect((await service.addNoShow(session.id, absent.id)).memberId).toBe(absent.id);
  });

  it('진행 중인 모임, 없는 모임, 삭제된 모임원은 거절한다', async () => {
    const open = await prisma.session.create({ data: { date: new Date('2026-01-02') } });
    const closed = await seedClosedSession('2026-01-01');
    const member = await seedMember('가람');
    const removed = await prisma.member.create({ data: { name: '나래', grade: 'C', deletedAt: new Date() } });

    await expect(service.addNoShow(open.id, member.id)).rejects.toThrow(ConflictException);
    await expect(service.addNoShow('none', member.id)).rejects.toThrow(NotFoundException);
    await expect(service.addNoShow(closed.id, removed.id)).rejects.toThrow(NotFoundException);
    await expect(service.addNoShow(closed.id, 'none')).rejects.toThrow(NotFoundException);
  });
});

describe('getRanking', () => {
  it('출석순 → 게임순 → 이름순으로 정렬하고, 0회 멤버도 맨 아래 포함한다', async () => {
    const s1 = await seedClosedSession('2026-01-01');
    const s2 = await seedClosedSession('2026-01-08');
    const many = await seedMember('다출석'); // 2회 출석
    const someA = await seedMember('나게임'); // 1회 출석, 3게임 — 동률(출석 1회)에서 게임순 위
    const someB = await seedMember('가게임'); // 1회 출석, 1게임
    const zero = await seedMember('안나옴'); // 0회 — 맨 아래
    await seedAttendance(s1.id, many.id, 1);
    await seedAttendance(s2.id, many.id, 2);
    await seedAttendance(s1.id, someA.id, 3);
    await seedAttendance(s1.id, someB.id, 1);

    const ranking = await service.getRanking();

    expect(ranking.map((r) => r.name)).toEqual(['다출석', '나게임', '가게임', '안나옴']);
    expect(ranking[0]).toMatchObject({
      totalSessions: 2,
      totalGames: 3,
      lastAttendedDate: '2026-01-08',
    });
    expect(ranking[3]).toMatchObject({
      totalSessions: 0,
      totalGames: 0,
      lastAttendedDate: null,
    });
  });

  it('삭제된 회원은 랭킹에서 빠진다 (지난 모임 상세는 attendance 경유라 영향 없음)', async () => {
    const session = await seedClosedSession('2026-01-01');
    const stay = await seedMember('가잔류');
    const gone = await seedMember('나삭제');
    await seedAttendance(session.id, stay.id, 1);
    await seedAttendance(session.id, gone.id, 1);
    await prisma.member.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

    const ranking = await service.getRanking();
    expect(ranking.map((r) => r.name)).toEqual(['가잔류']);
  });

  it('완전 동률은 이름 가나다순으로 안정 정렬한다', async () => {
    const session = await seedClosedSession('2026-01-01');
    const b = await seedMember('나다라');
    const a = await seedMember('가나다');
    await seedAttendance(session.id, b.id, 1);
    await seedAttendance(session.id, a.id, 1);

    const ranking = await service.getRanking();
    expect(ranking.map((r) => r.name)).toEqual(['가나다', '나다라']);
  });

  it('months 지정 시 기간 밖 출석은 집계에서 빠진다', async () => {
    // 오래된 모임(4개월 전)과 최근 모임(어제) — 1개월 필터면 최근 것만 잡혀야 한다
    const old = new Date();
    old.setMonth(old.getMonth() - 4);
    const recent = new Date();
    recent.setDate(recent.getDate() - 1);
    const oldSession = await seedClosedSession(old.toISOString().slice(0, 10));
    const recentSession = await seedClosedSession(recent.toISOString().slice(0, 10));

    const veteran = await seedMember('옛날사람'); // 옛 모임만 출석
    const active = await seedMember('요즘사람'); // 최근 모임만 출석
    await seedAttendance(oldSession.id, veteran.id, 2);
    await seedAttendance(recentSession.id, active.id, 1);

    const all = await service.getRanking();
    expect(all.find((r) => r.name === '옛날사람')?.totalSessions).toBe(1); // 전체 누적엔 포함

    const lastMonth = await service.getRanking(1);
    expect(lastMonth.find((r) => r.name === '요즘사람')?.totalSessions).toBe(1);
    expect(lastMonth.find((r) => r.name === '옛날사람')).toMatchObject({
      totalSessions: 0, // 기간 밖 — 0회로 강등되지만 목록엔 남는다 (멤버 색인)
      lastAttendedDate: null,
    });
  });

  it('기간을 고르면 양 끝 날짜를 포함해 그 사이 모임만 세고, 그 기간에 안 나온 사람은 뺀다', async () => {
    const before = await seedClosedSession('2026-03-04');
    const first = await seedClosedSession('2026-03-05'); // 시작일 당일
    const last = await seedClosedSession('2026-03-19'); // 끝일 당일
    const after = await seedClosedSession('2026-03-20');
    const both = await seedMember('가둘다');
    const edge = await seedMember('나끝날');
    const outside = await seedMember('다기간밖'); // 기간 앞뒤로만 출석
    await seedMember('라안나옴');
    await seedAttendance(first.id, both.id, 2);
    await seedAttendance(last.id, both.id, 1);
    await seedAttendance(after.id, both.id, 5); // 기간 밖 — 안 센다
    await seedAttendance(last.id, edge.id, 4);
    await seedAttendance(before.id, outside.id, 3);
    await seedAttendance(after.id, outside.id, 3);

    const ranking = await service.getRanking(undefined, { from: new Date('2026-03-05'), to: new Date('2026-03-19') });

    expect(ranking.map((r) => r.name)).toEqual(['가둘다', '나끝날']);
    expect(ranking[0]).toMatchObject({ totalSessions: 2, totalGames: 3, lastAttendedDate: '2026-03-19' });
    expect(ranking[1]).toMatchObject({ totalSessions: 1, totalGames: 4 });
  });

  it('시작일과 끝일이 같으면 그날 하루만 센다', async () => {
    const day = await seedClosedSession('2026-03-05');
    const next = await seedClosedSession('2026-03-06');
    const member = await seedMember('가하루');
    await seedAttendance(day.id, member.id, 2);
    await seedAttendance(next.id, member.id, 7);

    const ranking = await service.getRanking(undefined, { from: new Date('2026-03-05'), to: new Date('2026-03-05') });

    expect(ranking).toHaveLength(1);
    expect(ranking[0]).toMatchObject({ totalSessions: 1, totalGames: 2, lastAttendedDate: '2026-03-05' });
  });
});

describe('동명이인 꼬리표와 운영진 구분', () => {
  const seedNamed = (name: string, birthDate: string | null, createdAt: string, role: 'LEADER' | 'MANAGER' | 'MEMBER' = 'MEMBER') =>
    prisma.member.create({
      data: { name, grade: 'C', gender: 'MALE', birthDate: birthDate ? new Date(birthDate) : null, createdAt: new Date(createdAt), role },
    });

  it('랭킹 — 같은 이름은 출생 연도로, 연도가 같거나 없으면 등록 순 번호로 구분하고 역할을 함께 준다', async () => {
    const older = await seedNamed('김철수', '1990-05-01', '2026-01-01', 'MANAGER');
    const younger = await seedNamed('김철수', '1997-05-01', '2026-01-02');
    const first = await seedNamed('이영희', '1995-01-01', '2026-01-01');
    const second = await seedNamed('이영희', '1995-12-31', '2026-01-02');
    const noYear = await seedNamed('이영희', null, '2026-01-03');
    const only = await seedNamed('박혼자', '1995-01-01', '2026-01-01', 'LEADER');
    await prisma.member.create({ data: { name: '박혼자', grade: 'C', deletedAt: new Date() } }); // 삭제된 사람은 동명이인으로 세지 않는다

    const ranking = await service.getRanking();
    const of = (id: string) => ranking.find((r) => r.memberId === id)!;

    expect(of(older.id)).toMatchObject({ sameNameTag: '90', role: 'MANAGER' });
    expect(of(younger.id)).toMatchObject({ sameNameTag: '97', role: 'MEMBER' });
    expect([first, second, noYear].map((m) => of(m.id).sameNameTag)).toEqual(['①', '②', '③']);
    expect(of(only.id)).toMatchObject({ sameNameTag: null, role: 'LEADER' });
  });

  it('랭킹 — 기간에 한 명만 나와도 꼬리표는 전체 명단 기준으로 남는다', async () => {
    const came = await seedNamed('김철수', '1990-05-01', '2026-01-01');
    await seedNamed('김철수', '1997-05-01', '2026-01-02');
    const session = await seedClosedSession('2026-03-05');
    await seedAttendance(session.id, came.id, 1);

    const ranking = await service.getRanking(undefined, { from: new Date('2026-03-05'), to: new Date('2026-03-05') });

    expect(ranking).toHaveLength(1);
    expect(ranking[0].sameNameTag).toBe('90');
  });

  it('개인 전적 — 본인과 함께 뛴 사람에게 꼬리표와 역할을 준다', async () => {
    const me = await seedNamed('김철수', '1990-05-01', '2026-01-01', 'LEADER');
    await seedNamed('김철수', '1997-05-01', '2026-01-02');
    const partner = await seedNamed('이영희', '1995-01-01', '2026-01-01', 'MANAGER');
    await seedNamed('이영희', '1995-06-01', '2026-01-02');
    const plain = await seedNamed('박혼자', '1995-01-01', '2026-01-01');
    const session = await seedClosedSession('2026-03-05');
    const atts = await Promise.all([me, partner, plain].map((m) => seedAttendance(session.id, m.id, 1)));
    await seedFinishedGame(session.id, atts.map((a) => a.id));

    const stats = await service.getMemberStats(me.id);

    expect(stats).toMatchObject({ sameNameTag: '90', role: 'LEADER' });
    expect(stats.topPartners.find((p) => p.memberId === partner.id)).toMatchObject({ sameNameTag: '①', role: 'MANAGER' });
    expect(stats.topPartners.find((p) => p.memberId === plain.id)).toMatchObject({ sameNameTag: null, role: 'MEMBER' });
  });
});

describe('listSessionDates', () => {
  it('콕 확인한 출석이 있는 날만 오래된 순으로, 같은 날 두 모임은 한 번만 준다', async () => {
    const late = await seedClosedSession('2026-03-12');
    const early = await seedClosedSession('2026-03-05');
    const sameDay = await seedClosedSession('2026-03-05'); // 여복·남복처럼 같은 날 두 모임
    await seedClosedSession('2026-03-08'); // 열기만 하고 아무도 안 온 날
    const unconfirmed = await seedClosedSession('2026-03-09'); // 출석만 하고 콕 확인이 없는 날
    const member = await seedMember();
    const other = await seedMember();
    await seedAttendance(late.id, member.id, 1);
    await seedAttendance(early.id, member.id, 1);
    await seedAttendance(sameDay.id, other.id, 1);
    await seedAttendance(unconfirmed.id, member.id, 0, 'CHECKED_IN', false);

    expect(await service.listSessionDates()).toEqual(['2026-03-05', '2026-03-12']);
  });
});

describe('getMonthlyAttendance', () => {
  it('그 달의 모임과 사람별 출석 모임을 주고, 다른 달과 콕 미확인 출석과 삭제된 사람은 뺀다', async () => {
    const first = await seedClosedSession('2026-11-01');
    const womens = await prisma.session.create({ data: { date: new Date('2026-11-30'), status: 'CLOSED', label: '여복' } });
    const mens = await prisma.session.create({ data: { date: new Date('2026-11-30'), status: 'CLOSED', label: '남복' } });
    const october = await seedClosedSession('2026-10-31');
    const december = await seedClosedSession('2026-12-01');
    await seedClosedSession('2026-11-15'); // 열기만 하고 아무도 안 온 날
    const regular = await seedMember('가람');
    const once = await seedMember('나래');
    const watcher = await seedMember('다온');
    const gone = await seedMember('라온');
    await prisma.member.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    await prisma.member.update({ where: { id: once.id }, data: { role: 'MANAGER' } });
    for (const session of [first, womens, mens, october, december]) await seedAttendance(session.id, regular.id, 1);
    await seedAttendance(mens.id, once.id, 1);
    await seedAttendance(first.id, watcher.id, 0, 'CHECKED_IN', false);
    await seedAttendance(first.id, gone.id, 1);

    const result = await service.getMonthlyAttendance(2026, 11);

    expect(result.sessions).toEqual([
      { id: first.id, date: '2026-11-01', part: null, label: null },
      { id: womens.id, date: '2026-11-30', part: 1, label: '여복' },
      { id: mens.id, date: '2026-11-30', part: 2, label: '남복' },
    ]);
    expect(result.members.map((member) => [member.name, [...member.sessionIds].sort()])).toEqual([
      ['가람', [first.id, womens.id, mens.id].sort()],
      ['나래', [mens.id]],
    ]);
    // 공지 화면이 모임장·운영진을 뺄 수 있게 역할을 함께 준다
    expect(result.members.map((member) => member.role)).toEqual(['MEMBER', 'MANAGER']);
  });
});

describe('getMemberStats', () => {
  it('누적 출석·게임·최근 출석일·파트너 top·최근 모임 목록을 집계한다', async () => {
    const s1 = await seedClosedSession('2026-01-01');
    const s2 = await seedClosedSession('2026-01-08');
    const me = await seedMember('본인');
    const friend = await seedMember('단짝');
    const [m3, m4] = await Promise.all([seedMember(), seedMember()]);

    // 1주차: 본인+단짝 같은 게임 1판
    const w1 = await Promise.all([
      seedAttendance(s1.id, me.id, 1),
      seedAttendance(s1.id, friend.id, 1),
      seedAttendance(s1.id, m3.id, 1),
      seedAttendance(s1.id, m4.id, 1),
    ]);
    await seedFinishedGame(s1.id, w1.map((a) => a.id));
    // 2주차: 단짝과는 또 같은 게임, 나머지 둘은 새 얼굴 — 단짝만 2회가 되도록
    const [m5, m6] = await Promise.all([seedMember(), seedMember()]);
    const w2 = await Promise.all([
      seedAttendance(s2.id, me.id, 1),
      seedAttendance(s2.id, friend.id, 1),
      seedAttendance(s2.id, m5.id, 1),
      seedAttendance(s2.id, m6.id, 1),
    ]);
    await seedFinishedGame(s2.id, w2.map((a) => a.id));

    const stats = await service.getMemberStats(me.id);

    expect(stats.totalSessions).toBe(2);
    expect(stats.totalGames).toBe(2);
    expect(stats.lastAttendedDate).toBe('2026-01-08');
    expect(stats.topPartners).toHaveLength(5); // 본인 제외 5명
    expect(stats.topPartners[0]).toMatchObject({ name: '단짝', gamesTogether: 2 });
    expect(stats.recentSessions.map((r) => r.date)).toEqual(['2026-01-08', '2026-01-01']);
  });

  it('기간을 주면 그 기간의 출석·게임·파트너만 세고, 모임 목록은 10개로 자르지 않는다', async () => {
    const me = await seedMember('본인');
    const inside = await seedMember('기간안');
    const outside = await seedMember('기간밖');
    // 3월 1일~12일 매일 출석 — 기간(3/1~3/12) 안의 모임이 10개를 넘는다
    const days = Array.from({ length: 12 }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')}`);
    for (const day of days) {
      const session = await seedClosedSession(day);
      await seedAttendance(session.id, me.id, 1);
    }
    const first = await prisma.session.findFirstOrThrow({ where: { date: new Date('2026-03-01') } });
    const mine = await prisma.attendance.findFirstOrThrow({ where: { sessionId: first.id, memberId: me.id } });
    await seedFinishedGame(first.id, [mine.id, (await seedAttendance(first.id, inside.id, 1)).id]);
    // 기간 다음 날 — 출석도, 함께 뛴 게임도 빠져야 한다
    const after = await seedClosedSession('2026-03-13');
    const late = await seedAttendance(after.id, me.id, 4);
    await seedFinishedGame(after.id, [late.id, (await seedAttendance(after.id, outside.id, 4)).id]);

    const stats = await service.getMemberStats(me.id, undefined, {
      from: new Date('2026-03-01'),
      to: new Date('2026-03-12'),
    });

    expect(stats).toMatchObject({ totalSessions: 12, totalGames: 12, lastAttendedDate: '2026-03-12' });
    expect(stats.recentSessions.map((r) => r.date)).toEqual([...days].reverse());
    expect(stats.topPartners.map((p) => p.name)).toEqual(['기간안']);

    // 기간이 없으면 전체 기록에 최근 10개
    const all = await service.getMemberStats(me.id);
    expect(all).toMatchObject({ totalSessions: 13, totalGames: 16 });
    expect(all.recentSessions).toHaveLength(10);
    expect(all.topPartners).toHaveLength(2);
  });

  it('개월 수를 주면 같은 개월 수의 랭킹과 숫자가 같다', async () => {
    const old = new Date();
    old.setMonth(old.getMonth() - 4);
    const recent = new Date();
    recent.setDate(recent.getDate() - 1);
    const oldSession = await seedClosedSession(old.toISOString().slice(0, 10));
    const recentSession = await seedClosedSession(recent.toISOString().slice(0, 10));
    const me = await seedMember('본인');
    await seedAttendance(oldSession.id, me.id, 5);
    await seedAttendance(recentSession.id, me.id, 2);

    const stats = await service.getMemberStats(me.id, 1);
    const [row] = await service.getRanking(1);

    expect(stats).toMatchObject({ totalSessions: 1, totalGames: 2 });
    expect(stats.recentSessions).toHaveLength(1);
    expect(row).toMatchObject({ totalSessions: stats.totalSessions, totalGames: stats.totalGames });
  });

  it('없는 모임원은 404, 게임 이력 없는 모임원은 빈 통계', async () => {
    await expect(service.getMemberStats('none')).rejects.toThrow(NotFoundException);

    const newbie = await seedMember('새싹');
    const stats = await service.getMemberStats(newbie.id);
    expect(stats).toMatchObject({
      totalSessions: 0,
      totalGames: 0,
      lastAttendedDate: null,
      topPartners: [],
      recentSessions: [],
    });
  });
});

describe('getMemberSessions', () => {
  it('전체 출석을 최신순으로 쪽 단위로 나눠 준다', async () => {
    const me = await seedMember('본인');
    const sessions = await Promise.all(
      ['2026-01-01', '2026-01-08', '2026-01-15'].map((date) => seedClosedSession(date)),
    );
    await Promise.all(sessions.map((session, i) => seedAttendance(session.id, me.id, i + 1)));

    const first = await service.getMemberSessions(me.id, 1, 2);
    expect(first.total).toBe(3);
    expect(first.items).toEqual([
      { sessionId: sessions[2].id, date: '2026-01-15', part: null, label: null, gamesPlayed: 3 },
      { sessionId: sessions[1].id, date: '2026-01-08', part: null, label: null, gamesPlayed: 2 },
    ]);

    const second = await service.getMemberSessions(me.id, 2, 2);
    expect(second.items.map((item) => item.date)).toEqual(['2026-01-01']);
  });

  it('개인 전적에도 노쇼한 모임이 실리고, 기간을 고르면 그 기간의 것만 준다', async () => {
    const me = await seedMember('본인');
    const [older, newer] = await Promise.all(['2026-01-01', '2026-02-08'].map((date) => seedClosedSession(date)));
    await service.addNoShow(older.id, me.id);
    await service.addNoShow(newer.id, me.id);

    expect((await service.getMemberStats(me.id)).noShows.map((n) => n.date)).toEqual(['2026-02-08', '2026-01-01']);
    const february = { from: new Date('2026-02-01'), to: new Date('2026-02-28') };
    expect((await service.getMemberStats(me.id, undefined, february)).noShows.map((n) => n.date)).toEqual(['2026-02-08']);
  });

  it('노쇼한 모임은 쪽과 상관없이 최신순으로 전부 준다', async () => {
    const me = await seedMember('본인');
    const [older, newer] = await Promise.all(['2026-01-01', '2026-01-08'].map((date) => seedClosedSession(date)));
    await service.addNoShow(older.id, me.id);
    await service.addNoShow(newer.id, me.id);

    const page = await service.getMemberSessions(me.id, 2, 10);
    expect(page.items).toEqual([]);
    expect(page.noShows).toEqual([
      { sessionId: newer.id, date: '2026-01-08', part: null, label: null },
      { sessionId: older.id, date: '2026-01-01', part: null, label: null },
    ]);
  });

  it('없는 모임원은 404, 출석 없는 모임원은 빈 목록', async () => {
    await expect(service.getMemberSessions('none', 1, 50)).rejects.toThrow(NotFoundException);

    const newbie = await seedMember('새싹');
    expect(await service.getMemberSessions(newbie.id, 1, 50)).toEqual({ items: [], total: 0, noShows: [], page: 1, limit: 50 });
  });
});

describe('getMemberSessionGames', () => {
  it('그날 뛴 완료 게임을 시작 순으로, 자리 0·1과 2·3으로 팀을 나눠 준다', async () => {
    const session = await seedClosedSession('2026-01-01');
    const court = await prisma.court.create({ data: { sessionId: session.id, courtNo: 4 } });
    const [me, mate, op1, op2] = await Promise.all(['본인', '짝', '상대1', '상대2'].map((n) => seedMember(n)));
    const [a0, a1, a2, a3] = await Promise.all([me, mate, op1, op2].map((m) => seedAttendance(session.id, m.id, 1)));
    // 본인은 자리 2 — 같은 팀은 자리 3
    await prisma.game.create({
      data: {
        sessionId: session.id,
        courtId: court.id,
        status: 'FINISHED',
        startedAt: new Date('2026-01-01T11:00:00Z'),
        endedAt: new Date('2026-01-01T11:20:00Z'),
        players: {
          createMany: {
            data: [
              { attendanceId: a2.id, slot: 0 },
              { attendanceId: a3.id, slot: 1 },
              { attendanceId: a0.id, slot: 2 },
              { attendanceId: a1.id, slot: 3 },
            ],
          },
        },
      },
    });

    const games = await service.getMemberSessionGames(me.id, session.id);

    expect(games).toHaveLength(1);
    expect(games[0]).toMatchObject({ courtNo: 4, teamsKnown: true });
    expect(games[0].partners.map((p) => p.name)).toEqual(['짝']);
    expect(games[0].opponents.map((p) => p.name).sort()).toEqual(['상대1', '상대2']);
  });

  it('자리 도입 전 게임은 팀 없이 함께 뛴 3명만', async () => {
    const session = await seedClosedSession('2026-01-01');
    const members = await Promise.all([seedMember('본인'), seedMember(), seedMember(), seedMember()]);
    const atts = await Promise.all(members.map((m) => seedAttendance(session.id, m.id, 1)));
    await seedFinishedGame(session.id, atts.map((a) => a.id));

    const [game] = await service.getMemberSessionGames(members[0].id, session.id);

    expect(game.teamsKnown).toBe(false);
    expect(game.partners).toHaveLength(3);
    expect(game.opponents).toEqual([]);
  });

  it('그날 출석하지 않았으면 404', async () => {
    const session = await seedClosedSession('2026-01-01');
    const me = await seedMember('본인');
    await expect(service.getMemberSessionGames(me.id, session.id)).rejects.toThrow(NotFoundException);
  });
});

describe('출석 인정 — 콕 확인한 출석만', () => {
  it('체크인만 하고 콕을 안 낸 사람은 목록 인원·상세 명단·랭킹·개인 전적에서 빠진다', async () => {
    const session = await seedClosedSession('2026-05-01');
    const [paid, onlyCheckedIn] = await Promise.all([seedMember('콕낸사람'), seedMember('체크인만')]);
    await seedAttendance(session.id, paid.id, 1);
    await seedAttendance(session.id, onlyCheckedIn.id, 0, 'LEFT', false);

    expect((await service.listSessions(1, 10)).sessions[0].attendeeCount).toBe(1);
    const detail = await service.getSessionDetail(session.id);
    expect(detail.session.attendeeCount).toBe(1);
    expect(detail.attendees.map((a) => a.name)).toEqual(['콕낸사람']);
    const ranking = await service.getRanking();
    expect(ranking.find((r) => r.memberId === onlyCheckedIn.id)).toMatchObject({ totalSessions: 0, lastAttendedDate: null });
    const stats = await service.getMemberStats(onlyCheckedIn.id);
    expect(stats).toMatchObject({ totalSessions: 0, lastAttendedDate: null, recentSessions: [] });
    expect((await service.getMemberSessions(onlyCheckedIn.id, 1, 10)).total).toBe(0);
  });
});
