import { BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { GameRosterService } from './game-roster.service';
import { GamesService } from './games.service';
import { pickFreeSlot, withSlots } from '../common/utils/game-slots';

// 게임 상태 머신 통합 테스트 — 실제 Prisma+테스트 DB로 검증한다
// (조합 생성/배정/종료/대기로/해체/선수 교체가 출석 상태·카운터를 올바르게 전이시키는지)

// 브로드캐스트는 상태 전이와 무관 — 소켓 없이 서비스만 조립하기 위한 스텁
const realtimeStub = {
  broadcastSnapshot: () => undefined,
} as unknown as RealtimeService;

const prisma = new PrismaService();
const sessionsService = new SessionsService(prisma, realtimeStub);
// 알림은 호출 여부만 본다 — 문구·발송은 push.service.spec이 검증
const pushStub = { notifyGame: jest.fn(), resendGame: jest.fn() };
const service = new GamesService(
  prisma,
  sessionsService,
  realtimeStub,
  pushStub as unknown as PushService,
);
// 조합 편집(만들기·넣기·빼기·자리·교체·순서)은 GameRosterService로 나뉘었다 — 같은 DB·스텁으로 함께 검증
const roster = new GameRosterService(
  prisma,
  sessionsService,
  realtimeStub,
  pushStub as unknown as PushService,
);

// ===== 시드 헬퍼 =====

let seq = 0; // 회원 이름 중복 방지용 일련번호

async function seedSession() {
  return prisma.session.create({
    data: { date: new Date('2026-01-01'), checkInCode: '0101' },
  });
}

async function seedCourt(sessionId: string, courtNo = 1) {
  return prisma.court.create({ data: { sessionId, courtNo } });
}

// 회원 생성 + 체크인 상태의 출석 1행 — 상태 전이의 기본 시작점
// 콕은 기본 확인됨: 대다수 테스트의 관심사가 아니고, 미확인 케이스만 명시적으로 끈다
async function seedAttendance(
  sessionId: string,
  overrides: {
    status?: 'CHECKED_IN' | 'MATCHED' | 'PLAYING' | 'RESTING' | 'LEFT';
    waitingSince?: Date;
    shuttleConfirmed?: boolean;
  } = {},
) {
  const member = await prisma.member.create({
    data: {
      name: `테스트${++seq}`,
      grade: 'C',
      gender: 'MALE',
      birthDate: new Date('2000-01-01'),
    },
  });
  return prisma.attendance.create({
    data: {
      sessionId,
      memberId: member.id,
      status: overrides.status ?? 'CHECKED_IN',
      waitingSince: overrides.waitingSince ?? new Date('2026-01-01T10:00:00Z'),
      shuttleConfirmedAt:
        overrides.shuttleConfirmed === false ? null : new Date('2026-01-01T09:00:00Z'),
    },
  });
}

async function seedFour(sessionId: string) {
  return Promise.all([
    seedAttendance(sessionId),
    seedAttendance(sessionId),
    seedAttendance(sessionId),
    seedAttendance(sessionId),
  ]);
}

async function statusOf(attendanceId: string) {
  const row = await prisma.attendance.findUniqueOrThrow({ where: { id: attendanceId } });
  return row.status;
}

beforeEach(async () => {
  // 테스트 간 완전 격리 — FK 순서 무관하게 한 번에 비운다
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE game_players, games, attendances, courts, sessions, members CASCADE',
  );
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ===== create (조합 생성) =====

describe('create', () => {
  it('CHECKED_IN 4명 → QUEUED 게임 + 전원 MATCHED 승격, 큐 맨 뒤에 붙는다', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);

    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });

    expect(game.status).toBe('QUEUED');
    expect(game.queueOrder).toBe(1);
    for (const att of [a, b, c, d]) {
      expect(await statusOf(att.id)).toBe('MATCHED');
    }

    // 두 번째 조합은 큐 맨 뒤(queueOrder 2)
    const [e, f, g, h] = await seedFour(session.id);
    const second = await roster.create(session.id, {
      attendanceIds: [e.id, f.id, g.id, h.id],
    });
    expect(second.queueOrder).toBe(2);
  });

  it('휴식(RESTING) 인원이 포함되면 409 — 조합 투입 차단', async () => {
    const session = await seedSession();
    const resting = await seedAttendance(session.id, { status: 'RESTING' });
    const [a, b, c] = await seedFour(session.id);

    await expect(
      roster.create(session.id, { attendanceIds: [resting.id, a.id, b.id, c.id] }),
    ).rejects.toThrow(
      '콕 미확인·퇴장·휴식 중이거나 이 모임에 없는 모임원이 포함되어 있습니다.',
    );
  });

  it('콕 미확인 인원이 포함되면 409 — 회비 게이트', async () => {
    const session = await seedSession();
    const noShuttle = await seedAttendance(session.id, { shuttleConfirmed: false });
    const [a, b, c] = await seedFour(session.id);

    await expect(
      roster.create(session.id, { attendanceIds: [noShuttle.id, a.id, b.id, c.id] }),
    ).rejects.toThrow(
      '콕 미확인·퇴장·휴식 중이거나 이 모임에 없는 모임원이 포함되어 있습니다.',
    );
  });

  it('중복 대기 — PLAYING·MATCHED 인원도 조합에 넣을 수 있고 상태는 유지된다', async () => {
    const session = await seedSession();
    const playing = await seedAttendance(session.id, { status: 'PLAYING' });
    const matched = await seedAttendance(session.id, { status: 'MATCHED' });
    const [a, b] = await seedFour(session.id);

    await roster.create(session.id, {
      attendanceIds: [playing.id, matched.id, a.id, b.id],
    });

    expect(await statusOf(playing.id)).toBe('PLAYING'); // 게임 중은 건드리지 않음
    expect(await statusOf(matched.id)).toBe('MATCHED');
    expect(await statusOf(a.id)).toBe('MATCHED'); // 미배정만 승격
  });

  it('똑같은 4명 조합이 이미 대기 중이면 409 — 순서가 달라도, 두 기기에서 동시에 넣어도 하나만', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });

    await expect(
      roster.create(session.id, { attendanceIds: [d.id, c.id, b.id, a.id] }),
    ).rejects.toThrow('같은 4명 조합이 이미 대기 중이에요.');

    const [e, f, g, h] = await seedFour(session.id);
    const results = await Promise.allSettled([
      roster.create(session.id, { attendanceIds: [e.id, f.id, g.id, h.id] }),
      roster.create(session.id, { attendanceIds: [e.id, f.id, g.id, h.id] }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('LEFT 인원 포함 시 409, 같은 사람 중복 선택 시 400', async () => {
    const session = await seedSession();
    const left = await seedAttendance(session.id, { status: 'LEFT' });
    const [a, b, c] = await seedFour(session.id);

    await expect(
      roster.create(session.id, { attendanceIds: [left.id, a.id, b.id, c.id] }),
    ).rejects.toThrow(ConflictException);
    await expect(
      roster.create(session.id, { attendanceIds: [a.id, a.id, b.id, c.id] }),
    ).rejects.toThrow(BadRequestException);
  });
});

// ===== assign (코트 배정) =====

describe('assign', () => {
  it('QUEUED → PLAYING: 코트 IN_GAME, 전원 PLAYING, startedAt 기록, queueOrder 제거', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });

    const assigned = await service.assign(game.id, { courtId: court.id });

    expect(assigned.status).toBe('PLAYING');
    expect(assigned.startedAt).not.toBeNull();
    expect(assigned.queueOrder).toBeNull();
    for (const att of [a, b, c, d]) {
      expect(await statusOf(att.id)).toBe('PLAYING');
    }
    const courtAfter = await prisma.court.findUniqueOrThrow({ where: { id: court.id } });
    expect(courtAfter.status).toBe('IN_GAME');
  });

  it('assign: 누른 시각을 보내면 그 시각이 게임 시작이 된다(범위를 벗어나면 서버 시각)', async () => {
    const session = await seedSession();
    let courtNo = 0;
    const start = async (pressedAt: (now: number) => number, waitingAgo = 60_000) => {
      const court = await seedCourt(session.id, ++courtNo);
      const [a, b, c, d] = await seedFour(session.id);
      await prisma.attendance.updateMany({
        where: { id: { in: [a.id, b.id, c.id, d.id] } },
        data: { waitingSince: new Date(Date.now() - waitingAgo) },
      });
      const game = await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });
      const sent = new Date(pressedAt(Date.now())).toISOString();
      const assigned = await service.assign(game.id, { courtId: court.id, pressedAt: sent });
      return { sent, startedAt: assigned.startedAt };
    };

    const recent = await start((now) => now - 5_000);
    expect(recent.startedAt).toBe(recent.sent);
    const tooOld = await start((now) => now - 60_000, 120_000);
    expect(tooOld.startedAt).not.toBe(tooOld.sent);
    const future = await start((now) => now + 5_000);
    expect(future.startedAt).not.toBe(future.sent);
    // 직전 게임 종료(대기 시작)보다 앞선 시각은 받지 않는다 — 종료 되돌리기가 시각 순서를 본다
    const beforeWaiting = await start((now) => now - 5_000, 1_000);
    expect(beforeWaiting.startedAt).not.toBe(beforeWaiting.sent);
  });

  it('조합에 다른 코트에서 게임 중인 사람이 있으면 배정 불가(409)', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const busy = await seedAttendance(session.id, { status: 'PLAYING' });
    const [a, b, c] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [busy.id, a.id, b.id, c.id],
    });

    await expect(service.assign(game.id, { courtId: court.id })).rejects.toThrow(
      ConflictException,
    );
  });

  it('이미 게임이 진행 중인 코트에는 배정 불가(409)', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const first = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    await service.assign(first.id, { courtId: court.id });

    const [e, f, g, h] = await seedFour(session.id);
    const second = await roster.create(session.id, {
      attendanceIds: [e.id, f.id, g.id, h.id],
    });
    await expect(service.assign(second.id, { courtId: court.id })).rejects.toThrow(
      ConflictException,
    );
  });

  it('공유 코트가 다른 모임 차례면 배정 불가(409), 우리 차례로 돌리면 배정된다', async () => {
    const session = await seedSession();
    const court = await prisma.court.create({
      data: { sessionId: session.id, courtNo: 4, isShared: true, ourTurn: false },
    });
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });

    await expect(service.assign(game.id, { courtId: court.id })).rejects.toThrow(
      ConflictException,
    );

    // 상대 게임 종료 후 운영진이 [우리 차례로]를 누른 상황
    await prisma.court.update({ where: { id: court.id }, data: { ourTurn: true } });
    const assigned = await service.assign(game.id, { courtId: court.id });
    expect(assigned.status).toBe('PLAYING');
  });
});

// ===== fillCourts (빈 코트 채우기) =====

describe('fillCourts', () => {
  async function queue(sessionId: string, ids: string[]) {
    return roster.create(sessionId, { attendanceIds: ids as [string, string, string, string] });
  }

  it('빈 코트(번호 순)에 대기 조합(순서대로)을 배정하고, 코트가 모자라면 남은 조합은 그대로 둔다', async () => {
    const session = await seedSession();
    const court2 = await seedCourt(session.id, 2);
    const court1 = await seedCourt(session.id, 1);
    const g1 = await queue(session.id, (await seedFour(session.id)).map((a) => a.id));
    const g2 = await queue(session.id, (await seedFour(session.id)).map((a) => a.id));
    const g3 = await queue(session.id, (await seedFour(session.id)).map((a) => a.id));
    pushStub.notifyGame.mockClear();

    const result = await service.fillCourts(session.id);

    expect(result.assigned.map((a) => [a.gameId, a.courtNo])).toEqual([
      [g1.id, 1],
      [g2.id, 2],
    ]);
    expect(result.assigned[0].names).toHaveLength(4);
    expect(result.skipped).toEqual([]);
    const games = await prisma.game.findMany({ where: { sessionId: session.id } });
    const byId = new Map(games.map((g) => [g.id, g]));
    expect(byId.get(g1.id)?.courtId).toBe(court1.id);
    expect(byId.get(g2.id)?.courtId).toBe(court2.id);
    expect(byId.get(g3.id)?.status).toBe('QUEUED');
    expect(pushStub.notifyGame).toHaveBeenCalledTimes(2);
  });

  it('앞 조합에 다른 코트에서 게임 중인 사람이 있으면 건너뛰고(이유 표시) 뒤 조합을 배정한다', async () => {
    const session = await seedSession();
    await seedCourt(session.id, 1);
    const busy = await seedAttendance(session.id, { status: 'PLAYING' });
    const busyMember = await prisma.member.findUniqueOrThrow({ where: { id: busy.memberId } });
    const [a, b, c] = await seedFour(session.id);
    const blocked = await queue(session.id, [busy.id, a.id, b.id, c.id]);
    const next = await queue(session.id, (await seedFour(session.id)).map((x) => x.id));

    const result = await service.fillCourts(session.id);

    expect(result.assigned.map((x) => x.gameId)).toEqual([next.id]);
    expect(result.skipped).toEqual([{ gameId: blocked.id, reason: `${busyMember.name} 게임 중` }]);
  });

  it('겹친 조합 — 앞 조합으로 코트에 들어간 사람이 있는 뒤 조합은 건너뛴다', async () => {
    const session = await seedSession();
    await seedCourt(session.id, 1);
    await seedCourt(session.id, 2);
    const [a, b, c, d] = await seedFour(session.id);
    const [e, f, g] = await seedFour(session.id);
    const first = await queue(session.id, [a.id, b.id, c.id, d.id]);
    const overlap = await queue(session.id, [a.id, e.id, f.id, g.id]); // a가 겹침
    const third = await queue(session.id, (await seedFour(session.id)).map((x) => x.id));

    const result = await service.fillCourts(session.id);

    expect(result.assigned.map((x) => x.gameId)).toEqual([first.id, third.id]);
    expect(result.skipped.map((x) => x.gameId)).toEqual([overlap.id]);
    expect(await statusOf(a.id)).toBe('PLAYING');
  });

  it('게임 중인 코트·다른 모임 차례인 공유 코트는 대상이 아니고, 넣을 게 없으면 빈 결과', async () => {
    const session = await seedSession();
    const playingCourt = await seedCourt(session.id, 1);
    await prisma.court.create({
      data: { sessionId: session.id, courtNo: 2, isShared: true, ourTurn: false },
    });
    const running = await queue(session.id, (await seedFour(session.id)).map((x) => x.id));
    await service.assign(running.id, { courtId: playingCourt.id });
    await queue(session.id, (await seedFour(session.id)).map((x) => x.id));

    const result = await service.fillCourts(session.id);

    expect(result).toEqual({ assigned: [], skipped: [] });
  });
});

// ===== finish (게임 종료) =====

describe('finish', () => {
  it('전원 게임 수 +1 · 대기시간 리셋 · CHECKED_IN 복귀, 코트 IDLE', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    await service.assign(game.id, { courtId: court.id });

    const finished = await service.finish(game.id);

    expect(finished.status).toBe('FINISHED');
    for (const att of [a, b, c, d]) {
      const row = await prisma.attendance.findUniqueOrThrow({ where: { id: att.id } });
      expect(row.status).toBe('CHECKED_IN');
      expect(row.gamesPlayed).toBe(1);
      expect(row.waitingSince.getTime()).toBeGreaterThan(att.waitingSince.getTime()); // 대기 리셋
    }
    const courtAfter = await prisma.court.findUniqueOrThrow({ where: { id: court.id } });
    expect(courtAfter.status).toBe('IDLE');
  });

  it('중복 대기 — 다른 QUEUED 조합에 남아 있는 사람은 CHECKED_IN이 아니라 MATCHED로', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    await service.assign(game.id, { courtId: court.id });
    // a는 다음 게임 조합에도 미리 들어가 있다 (겹침)
    const [e, f, g] = await seedFour(session.id);
    await roster.create(session.id, { attendanceIds: [a.id, e.id, f.id, g.id] });

    await service.finish(game.id);

    expect(await statusOf(a.id)).toBe('MATCHED'); // 남은 조합 유지
    expect(await statusOf(b.id)).toBe('CHECKED_IN'); // 완전히 자유
  });

  it('공유 코트에서 게임이 끝나면 다른 모임 차례로 자동 전환, 비공유 코트는 그대로', async () => {
    const session = await seedSession();
    const shared = await prisma.court.create({
      data: { sessionId: session.id, courtNo: 4, isShared: true, ourTurn: true },
    });
    const normal = await seedCourt(session.id, 5);

    for (const court of [shared, normal]) {
      const [a, b, c, d] = await seedFour(session.id);
      const game = await roster.create(session.id, {
        attendanceIds: [a.id, b.id, c.id, d.id],
      });
      await service.assign(game.id, { courtId: court.id });
      await service.finish(game.id);
    }

    const sharedAfter = await prisma.court.findUniqueOrThrow({ where: { id: shared.id } });
    expect(sharedAfter.status).toBe('IDLE');
    expect(sharedAfter.ourTurn).toBe(false); // 퐁당퐁당 — 다음은 다른 모임
    const normalAfter = await prisma.court.findUniqueOrThrow({ where: { id: normal.id } });
    expect(normalAfter.ourTurn).toBe(true); // 비공유는 차례 개념 없음
  });
});

// ===== moveCourt (코트 옮기기) =====

describe('moveCourt', () => {
  async function playOn(sessionId: string, courtId: string) {
    const [a, b, c, d] = await seedFour(sessionId);
    const game = await roster.create(sessionId, { attendanceIds: [a.id, b.id, c.id, d.id] });
    return service.assign(game.id, { courtId });
  }

  it('코트만 바뀌고 게임 시작 시각·상태는 그대로, 원래 코트는 비고 새 코트는 게임 중', async () => {
    pushStub.notifyGame.mockClear();
    const session = await seedSession();
    const [from, to] = [await seedCourt(session.id, 1), await seedCourt(session.id, 2)];
    const game = await playOn(session.id, from.id);

    const moved = await service.moveCourt(game.id, { courtId: to.id });

    expect(moved.status).toBe('PLAYING');
    expect(moved.courtId).toBe(to.id);
    expect(moved.startedAt).toEqual(game.startedAt);
    expect((await prisma.court.findUniqueOrThrow({ where: { id: from.id } })).status).toBe('IDLE');
    expect((await prisma.court.findUniqueOrThrow({ where: { id: to.id } })).status).toBe('IN_GAME');
    expect(pushStub.notifyGame).toHaveBeenLastCalledWith(game.id);
  });

  it('게임 중인 코트로 옮기면 두 게임의 코트를 맞바꾼다 — 시작 시각은 그대로, 두 코트 모두 게임 중', async () => {
    pushStub.notifyGame.mockClear();
    const session = await seedSession();
    const [one, two] = [await seedCourt(session.id, 1), await seedCourt(session.id, 2)];
    const first = await playOn(session.id, one.id);
    const second = await playOn(session.id, two.id);

    const moved = await service.moveCourt(first.id, { courtId: two.id });

    expect(moved.courtId).toBe(two.id);
    expect(moved.startedAt).toEqual(first.startedAt);
    const other = await prisma.game.findUniqueOrThrow({ where: { id: second.id } });
    expect(other.courtId).toBe(one.id);
    expect(other.status).toBe('PLAYING');
    expect(other.startedAt?.toISOString()).toBe(second.startedAt);
    expect((await prisma.court.findUniqueOrThrow({ where: { id: one.id } })).status).toBe('IN_GAME');
    expect((await prisma.court.findUniqueOrThrow({ where: { id: two.id } })).status).toBe('IN_GAME');
    expect(pushStub.notifyGame).toHaveBeenCalledWith(first.id);
    expect(pushStub.notifyGame).toHaveBeenCalledWith(second.id);
  });

  it('다른 모임 차례인 공유 코트로는 못 옮긴다', async () => {
    const session = await seedSession();
    const from = await seedCourt(session.id, 1);
    const shared = await prisma.court.create({
      data: { sessionId: session.id, courtNo: 3, isShared: true, ourTurn: false },
    });
    const game = await playOn(session.id, from.id);

    await expect(service.moveCourt(game.id, { courtId: shared.id })).rejects.toThrow('다른 모임 차례');
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).courtId).toBe(from.id);
  });

  it('게임 중이 아닌 조합은 409', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const queued = await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });

    await expect(service.moveCourt(queued.id, { courtId: court.id })).rejects.toThrow(ConflictException);
  });
});

// ===== reopen (종료 되돌리기) =====

describe('reopen', () => {
  async function playAndFinish(sessionId: string, courtId: string) {
    const players = await seedFour(sessionId);
    const [a, b, c, d] = players;
    const game = await roster.create(sessionId, { attendanceIds: [a.id, b.id, c.id, d.id] });
    await service.assign(game.id, { courtId });
    await service.finish(game.id);
    return { game, players };
  }

  it('게임 중으로 복귀 — 게임 수 −1, 대기 시작 시각 원래대로, 코트 게임 중, 공유 코트는 우리 차례로', async () => {
    const session = await seedSession();
    const court = await prisma.court.create({
      data: { sessionId: session.id, courtNo: 3, isShared: true, ourTurn: true },
    });
    const { game, players } = await playAndFinish(session.id, court.id);

    const reopened = await service.reopen(game.id);

    expect(reopened.status).toBe('PLAYING');
    expect(reopened.endedAt).toBeNull();
    for (const att of players) {
      const row = await prisma.attendance.findUniqueOrThrow({ where: { id: att.id } });
      expect(row.status).toBe('PLAYING');
      expect(row.gamesPlayed).toBe(0);
      expect(row.waitingSince.getTime()).toBe(att.waitingSince.getTime());
    }
    const courtAfter = await prisma.court.findUniqueOrThrow({ where: { id: court.id } });
    expect(courtAfter.status).toBe('IN_GAME');
    expect(courtAfter.ourTurn).toBe(true);
  });

  it('두 번 되돌리면 두 번째는 409', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const { game } = await playAndFinish(session.id, court.id);

    await service.reopen(game.id);
    await expect(service.reopen(game.id)).rejects.toThrow(ConflictException);
  });

  it('그 코트에 다른 게임이 들어갔으면 409', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const { game } = await playAndFinish(session.id, court.id);
    const [e, f, g, h] = await seedFour(session.id);
    const next = await roster.create(session.id, { attendanceIds: [e.id, f.id, g.id, h.id] });
    await service.assign(next.id, { courtId: court.id });

    await expect(service.reopen(game.id)).rejects.toThrow('이미 다른 게임이 들어가');
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe('FINISHED');
  });

  it('4명 중 누가 다른 게임에 들어갔으면 409', async () => {
    const session = await seedSession();
    const [court, court2] = [await seedCourt(session.id, 1), await seedCourt(session.id, 2)];
    const { game, players } = await playAndFinish(session.id, court.id);
    const [e, f, g] = await seedFour(session.id);
    const next = await roster.create(session.id, { attendanceIds: [players[0].id, e.id, f.id, g.id] });
    await service.assign(next.id, { courtId: court2.id });

    await expect(service.reopen(game.id)).rejects.toThrow(ConflictException);
  });

  it('종료한 지 오래돼도 그 뒤 아무 일 없으면 되돌린다 — 게임 기록 길게 누르기, 시작 시각 그대로', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const { game } = await playAndFinish(session.id, court.id);
    await prisma.game.update({ where: { id: game.id }, data: { endedAt: new Date(Date.now() - 10 * 60_000) } });
    const startedAt = (await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).startedAt;

    const reopened = await service.reopen(game.id);

    expect(reopened.status).toBe('PLAYING');
    expect(reopened.startedAt).toBe(startedAt?.toISOString());
  });

  it('원래 코트에 다음 게임이 들어가 있으면 고른 빈 코트로 되돌린다', async () => {
    const session = await seedSession();
    const [court, court2] = [await seedCourt(session.id, 1), await seedCourt(session.id, 2)];
    const { game } = await playAndFinish(session.id, court.id);
    const [e, f, g, h] = await seedFour(session.id);
    const next = await roster.create(session.id, { attendanceIds: [e.id, f.id, g.id, h.id] });
    await service.assign(next.id, { courtId: court.id });

    const reopened = await service.reopen(game.id, court2.id);

    expect(reopened.status).toBe('PLAYING');
    expect(reopened.courtId).toBe(court2.id);
    expect((await prisma.court.findUniqueOrThrow({ where: { id: court2.id } })).status).toBe('IN_GAME');
    expect((await prisma.court.findUniqueOrThrow({ where: { id: court.id } })).status).toBe('IN_GAME'); // 다음 게임 그대로
  });

  it('고른 코트가 게임 중이거나 다른 모임 차례면 409', async () => {
    const session = await seedSession();
    const [court, court2] = [await seedCourt(session.id, 1), await seedCourt(session.id, 2)];
    const shared = await prisma.court.create({
      data: { sessionId: session.id, courtNo: 3, isShared: true, ourTurn: false },
    });
    const { game } = await playAndFinish(session.id, court.id);
    const [e, f, g, h] = await seedFour(session.id);
    const next = await roster.create(session.id, { attendanceIds: [e.id, f.id, g.id, h.id] });
    await service.assign(next.id, { courtId: court2.id });

    await expect(service.reopen(game.id, court2.id)).rejects.toThrow('이미 다른 게임이 들어가');
    await expect(service.reopen(game.id, shared.id)).rejects.toThrow('다른 모임 차례');
    expect((await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status).toBe('FINISHED');
  });

  it('원래 코트에서 다른 게임이 하고 끝났어도 비어 있으면 원래 코트로 되돌린다', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const { game } = await playAndFinish(session.id, court.id);
    await prisma.game.update({ where: { id: game.id }, data: { endedAt: new Date(Date.now() - 60_000) } });
    const [e, f, g, h] = await seedFour(session.id);
    const next = await roster.create(session.id, { attendanceIds: [e.id, f.id, g.id, h.id] });
    await service.assign(next.id, { courtId: court.id });
    await service.finish(next.id);

    const reopened = await service.reopen(game.id);

    expect(reopened.courtId).toBe(court.id);
  });

  it('4명 중 누가 그 뒤 다른 게임을 하고 끝냈으면 409', async () => {
    const session = await seedSession();
    const [court, court2] = [await seedCourt(session.id, 1), await seedCourt(session.id, 2)];
    const { game, players } = await playAndFinish(session.id, court.id);
    await prisma.game.update({ where: { id: game.id }, data: { endedAt: new Date(Date.now() - 60_000) } });
    const [e, f, g] = await seedFour(session.id);
    const next = await roster.create(session.id, { attendanceIds: [players[0].id, e.id, f.id, g.id] });
    await service.assign(next.id, { courtId: court2.id });
    await service.finish(next.id);

    await expect(service.reopen(game.id)).rejects.toThrow('그 뒤에 다른 게임을');
  });
});

// ===== 동시 요청 =====

describe('동시에 같은 게임을 바꿀 때', () => {
  async function playing(sessionId: string, courtNo = 1) {
    const court = await seedCourt(sessionId, courtNo);
    const [a, b, c, d] = await seedFour(sessionId);
    const game = await roster.create(sessionId, { attendanceIds: [a.id, b.id, c.id, d.id] });
    await service.assign(game.id, { courtId: court.id });
    return { game, court, players: [a, b, c, d] };
  }

  it('두 기기가 동시에 종료하면 한 번만 — 게임 수는 1', async () => {
    const session = await seedSession();
    const { game, players } = await playing(session.id);

    const results = await Promise.allSettled([service.finish(game.id), service.finish(game.id)]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    for (const p of players) {
      expect((await prisma.attendance.findUniqueOrThrow({ where: { id: p.id } })).gamesPlayed).toBe(1);
    }
  });

  it('종료와 취소가 동시에 오면 하나만 반영된다', async () => {
    const session = await seedSession();
    const { game } = await playing(session.id);

    const results = await Promise.allSettled([service.finish(game.id), service.cancel(game.id)]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const status = (await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).status;
    expect(['FINISHED', 'CANCELED']).toContain(status);
  });

  it('코트를 옮긴 뒤 옛 화면으로 종료하면 409 — 엉뚱한 코트를 비우지 않는다', async () => {
    const session = await seedSession();
    const { game, court } = await playing(session.id);
    const other = await seedCourt(session.id, 2);
    const stale = await prisma.game.findUniqueOrThrow({ where: { id: game.id } }); // 옮기기 전 상태
    await service.moveCourt(game.id, { courtId: other.id });

    // 옮기기 전에 읽은 상태로 종료를 시도한 것처럼 — 서비스 안의 claimGame 조건이 막아야 한다
    await expect(
      prisma.$transaction((tx) =>
        (service as unknown as { claimGame: (...a: unknown[]) => Promise<void> }).claimGame(
          tx,
          game.id,
          stale.status,
          stale.courtId,
        ),
      ),
    ).rejects.toThrow(ConflictException);
    expect((await prisma.court.findUniqueOrThrow({ where: { id: court.id } })).status).toBe('IDLE');
    expect((await prisma.court.findUniqueOrThrow({ where: { id: other.id } })).status).toBe('IN_GAME');
  });
});

// ===== unassign (대기로) =====

describe('unassign', () => {
  it('조합 유지한 채 큐 맨 앞으로 — 전원 MATCHED, startedAt 초기화, 코트 IDLE, 게임 수 미집계', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    await service.assign(game.id, { courtId: court.id });
    // 큐에 다른 조합이 둘 있는 상태에서 되돌리면 맨 앞(queueOrder 1)으로, 기다리던 조합은 순서대로 한 칸씩 뒤로
    const [e, f, g, h] = await seedFour(session.id);
    const second = await roster.create(session.id, { attendanceIds: [e.id, f.id, g.id, h.id] });
    const [i, j, k, l] = await seedFour(session.id);
    const third = await roster.create(session.id, { attendanceIds: [i.id, j.id, k.id, l.id] });

    const unassigned = await service.unassign(game.id);

    expect(unassigned.status).toBe('QUEUED');
    expect(unassigned.startedAt).toBeNull();
    expect(unassigned.queueOrder).toBe(1);
    const order = await prisma.game.findMany({
      where: { sessionId: session.id, status: 'QUEUED' },
      orderBy: { queueOrder: 'asc' },
      select: { id: true },
    });
    expect(order.map((o) => o.id)).toEqual([game.id, second.id, third.id]);
    for (const att of [a, b, c, d]) {
      const row = await prisma.attendance.findUniqueOrThrow({ where: { id: att.id } });
      expect(row.status).toBe('MATCHED');
      expect(row.gamesPlayed).toBe(0);
    }
    const courtAfter = await prisma.court.findUniqueOrThrow({ where: { id: court.id } });
    expect(courtAfter.status).toBe('IDLE');
  });
});

// ===== cancel (취소·해체) =====

describe('cancel', () => {
  it('PLAYING 게임 취소 — 게임 수 미집계 · 대기시간 보존 · CHECKED_IN 복귀, 코트 IDLE', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    await service.assign(game.id, { courtId: court.id });

    const canceled = await service.cancel(game.id);

    expect(canceled.status).toBe('CANCELED');
    for (const att of [a, b, c, d]) {
      const row = await prisma.attendance.findUniqueOrThrow({ where: { id: att.id } });
      expect(row.status).toBe('CHECKED_IN');
      expect(row.gamesPlayed).toBe(0); // finish와 달리 미집계
      expect(row.waitingSince.getTime()).toBe(att.waitingSince.getTime()); // 대기시간 보존
    }
    const courtAfter = await prisma.court.findUniqueOrThrow({ where: { id: court.id } });
    expect(courtAfter.status).toBe('IDLE');
  });

  it('겹침 해체 — 두 조합에 든 사람은 하나를 해체해도 MATCHED 유지, 게임 중인 사람은 PLAYING 유지', async () => {
    const session = await seedSession();
    // busy는 실제로 다른 코트에서 게임 중 — cancel의 상태 재계산은 출석 상태가 아니라
    // 실제 게임 참여 기록을 근거로 하므로, 진짜 PLAYING 게임을 만들어야 한다
    const court = await seedCourt(session.id);
    const [busy, p2, p3, p4] = await seedFour(session.id);
    const playingGame = await roster.create(session.id, {
      attendanceIds: [busy.id, p2.id, p3.id, p4.id],
    });
    await service.assign(playingGame.id, { courtId: court.id });
    const [a, b, c] = await seedFour(session.id);
    const target = await roster.create(session.id, {
      attendanceIds: [busy.id, a.id, b.id, c.id],
    });
    // a는 다른 조합에도 들어 있다
    const [e, f, g] = await seedFour(session.id);
    await roster.create(session.id, { attendanceIds: [a.id, e.id, f.id, g.id] });

    await service.cancel(target.id);

    expect(await statusOf(busy.id)).toBe('PLAYING'); // 다른 코트 게임은 무관
    expect(await statusOf(a.id)).toBe('MATCHED'); // 남은 조합 유지
    expect(await statusOf(b.id)).toBe('CHECKED_IN'); // 완전히 자유
  });
});

// ===== replacePlayer (선수 교체) =====

describe('replacePlayers (여러 명 교체)', () => {
  it('두 쌍을 한 번에 — 들어온 사람은 짝의 자리를 잇고, 나간 사람은 대기로, 타이머 유지', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });
    const assigned = await service.assign(game.id, { courtId: court.id });
    const slotOf = (id: string) => assigned.players?.find((p) => p.attendanceId === id)?.slot;
    const [inA, inC] = [await seedAttendance(session.id), await seedAttendance(session.id)];

    const replaced = await roster.replacePlayers(game.id, [
      { outAttendanceId: a.id, inAttendanceId: inA.id },
      { outAttendanceId: c.id, inAttendanceId: inC.id },
    ]);

    expect(replaced.startedAt).toEqual(assigned.startedAt);
    expect(replaced.players?.find((p) => p.attendanceId === inA.id)?.slot).toBe(slotOf(a.id));
    expect(replaced.players?.find((p) => p.attendanceId === inC.id)?.slot).toBe(slotOf(c.id));
    const statuses = await prisma.attendance.findMany({ where: { id: { in: [a.id, c.id, inA.id, inC.id] } } });
    expect(statuses.find((s) => s.id === a.id)?.status).toBe('CHECKED_IN');
    expect(statuses.find((s) => s.id === c.id)?.status).toBe('CHECKED_IN');
    expect(statuses.find((s) => s.id === inA.id)?.status).toBe('PLAYING');
    expect(statuses.find((s) => s.id === inC.id)?.status).toBe('PLAYING');
  });

  it('한 쌍이라도 안 되면 아무도 바뀌지 않는다', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });
    await service.assign(game.id, { courtId: court.id });
    const ok = await seedAttendance(session.id);
    const left = await seedAttendance(session.id, { status: 'LEFT' });

    await expect(
      roster.replacePlayers(game.id, [
        { outAttendanceId: a.id, inAttendanceId: ok.id },
        { outAttendanceId: b.id, inAttendanceId: left.id },
      ]),
    ).rejects.toThrow(ConflictException);

    const players = await prisma.gamePlayer.findMany({ where: { gameId: game.id } });
    expect(players.map((p) => p.attendanceId).sort()).toEqual([a.id, b.id, c.id, d.id].sort());
    expect((await prisma.attendance.findUniqueOrThrow({ where: { id: ok.id } })).status).toBe('CHECKED_IN');
  });

  it('같은 사람을 두 번 고르면 400', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });
    const incoming = await seedAttendance(session.id);

    await expect(
      roster.replacePlayers(game.id, [
        { outAttendanceId: a.id, inAttendanceId: incoming.id },
        { outAttendanceId: b.id, inAttendanceId: incoming.id },
      ]),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('replacePlayer', () => {
  it('PLAYING 게임 교체 — out은 CHECKED_IN 복귀(대기시간 보존), in은 PLAYING, 타이머 유지', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    const assigned = await service.assign(game.id, { courtId: court.id });
    const incoming = await seedAttendance(session.id);

    const replaced = await roster.replacePlayer(game.id, {
      outAttendanceId: a.id,
      inAttendanceId: incoming.id,
    });

    expect(replaced.startedAt).toEqual(assigned.startedAt); // 게임을 갈아엎지 않음
    const names = (replaced.players ?? []).map((p) => p.attendanceId);
    expect(names).not.toContain(a.id);
    expect(names).toContain(incoming.id);
    const outRow = await prisma.attendance.findUniqueOrThrow({ where: { id: a.id } });
    expect(outRow.status).toBe('CHECKED_IN');
    expect(outRow.waitingSince.getTime()).toBe(a.waitingSince.getTime()); // 대기시간 보존
    expect(await statusOf(incoming.id)).toBe('PLAYING');
  });

  it('PLAYING 게임엔 다른 코트에서 게임 중인 사람 투입 불가(409)', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    await service.assign(game.id, { courtId: court.id });
    const busy = await seedAttendance(session.id, { status: 'PLAYING' });

    await expect(
      roster.replacePlayer(game.id, { outAttendanceId: a.id, inAttendanceId: busy.id }),
    ).rejects.toThrow(ConflictException);
  });

  it('QUEUED 조합 교체 — 게임 중인 사람 투입 허용(PLAYING 유지), out은 CHECKED_IN·in CHECKED_IN은 MATCHED', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    const busy = await seedAttendance(session.id, { status: 'PLAYING' });

    // 게임 중인 사람을 QUEUED 조합에 투입 — 중복 대기 정책상 허용
    await roster.replacePlayer(game.id, {
      outAttendanceId: a.id,
      inAttendanceId: busy.id,
    });
    expect(await statusOf(busy.id)).toBe('PLAYING'); // 상태 유지
    expect(await statusOf(a.id)).toBe('CHECKED_IN'); // 다른 조합 없으므로 대기 복귀

    // 미배정 대기자를 투입하면 MATCHED로 승격
    const waiting = await seedAttendance(session.id);
    await roster.replacePlayer(game.id, {
      outAttendanceId: b.id,
      inAttendanceId: waiting.id,
    });
    expect(await statusOf(waiting.id)).toBe('MATCHED');
  });

  it('가드 — 게임에 없는 out(409), 이미 게임에 있는 in(409), 같은 사람(400), LEFT 투입(409)', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    const outsider = await seedAttendance(session.id);
    const left = await seedAttendance(session.id, { status: 'LEFT' });

    await expect(
      roster.replacePlayer(game.id, { outAttendanceId: outsider.id, inAttendanceId: a.id }),
    ).rejects.toThrow(ConflictException);
    await expect(
      roster.replacePlayer(game.id, { outAttendanceId: a.id, inAttendanceId: b.id }),
    ).rejects.toThrow(ConflictException);
    await expect(
      roster.replacePlayer(game.id, { outAttendanceId: a.id, inAttendanceId: a.id }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      roster.replacePlayer(game.id, { outAttendanceId: a.id, inAttendanceId: left.id }),
    ).rejects.toThrow(ConflictException);
  });

  it('겹침 out — 다른 QUEUED 조합에 남아 있는 사람이 빠지면 CHECKED_IN이 아니라 MATCHED로', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [a.id, b.id, c.id, d.id],
    });
    // a는 다른 조합에도 들어 있다
    const [e, f, g] = await seedFour(session.id);
    await roster.create(session.id, { attendanceIds: [a.id, e.id, f.id, g.id] });
    const incoming = await seedAttendance(session.id);

    await roster.replacePlayer(game.id, {
      outAttendanceId: a.id,
      inAttendanceId: incoming.id,
    });

    expect(await statusOf(a.id)).toBe('MATCHED'); // 남은 조합 기준으로 재계산
  });
});

describe('게임 알림 호출', () => {
  beforeEach(() => pushStub.notifyGame.mockClear());

  it('조합 생성·코트 배정 시 그 게임으로 알림을 보낸다', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const four = await seedFour(session.id);

    const game = await roster.create(session.id, { attendanceIds: [four[0].id, four[1].id, four[2].id, four[3].id] });
    expect(pushStub.notifyGame).toHaveBeenLastCalledWith(game.id);

    await service.assign(game.id, { courtId: court.id });
    expect(pushStub.notifyGame).toHaveBeenLastCalledWith(game.id);
    expect(pushStub.notifyGame).toHaveBeenCalledTimes(2);
  });

  it('교체는 새로 들어온 1명에게만, 종료·해체는 알림 없음', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const four = await seedFour(session.id);
    const sub = await seedAttendance(session.id);
    const game = await roster.create(session.id, { attendanceIds: [four[0].id, four[1].id, four[2].id, four[3].id] });
    await service.assign(game.id, { courtId: court.id });
    pushStub.notifyGame.mockClear();

    await roster.replacePlayer(game.id, { outAttendanceId: four[0].id, inAttendanceId: sub.id });
    expect(pushStub.notifyGame).toHaveBeenCalledWith(game.id, sub.id);

    pushStub.notifyGame.mockClear();
    await service.finish(game.id);
    const second = await roster.create(session.id, { attendanceIds: [four[0].id, four[1].id, four[2].id, four[3].id] });
    pushStub.notifyGame.mockClear();
    await service.cancel(second.id);
    expect(pushStub.notifyGame).not.toHaveBeenCalled();
  });
});

describe('renotify (코트 다시 알림)', () => {
  it('게임 중인 코트만 다시 알리고, 30초 안 재시도는 429', async () => {
    pushStub.resendGame.mockReset().mockResolvedValue(3);
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const four = await seedFour(session.id);
    const game = await roster.create(session.id, {
      attendanceIds: [four[0].id, four[1].id, four[2].id, four[3].id],
    });

    await expect(service.renotify(game.id)).rejects.toThrow(ConflictException); // 아직 대기 조합

    await service.assign(game.id, { courtId: court.id });
    expect(await service.renotify(game.id)).toEqual({ devices: 3 });
    await expect(service.renotify(game.id)).rejects.toMatchObject({ status: 429 });
    expect(pushStub.resendGame).toHaveBeenCalledTimes(1);
  });
});


// ===== 빈칸 있는 조합 (관제판 끌어서 짜기) =====

describe('빈칸 있는 조합', () => {
  beforeEach(() => pushStub.notifyGame.mockClear());

  it('첫 사람으로 시작 → 큐 맨 뒤, MATCHED, 알림 없음 / 4명째가 들어오면 그때 4명에게 알림', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const [e, f, g, h] = await seedFour(session.id);
    await roster.create(session.id, { attendanceIds: [e.id, f.id, g.id, h.id] });
    pushStub.notifyGame.mockClear();

    const draft = await roster.createDraft(session.id, { attendanceId: a.id });
    expect(draft.status).toBe('QUEUED');
    expect(draft.queueOrder).toBe(2);
    expect(draft.players).toHaveLength(1);
    expect(await statusOf(a.id)).toBe('MATCHED');

    await roster.addPlayer(draft.id, { attendanceId: b.id });
    await roster.addPlayer(draft.id, { attendanceId: c.id });
    expect(pushStub.notifyGame).not.toHaveBeenCalled();
    const full = await roster.addPlayer(draft.id, { attendanceId: d.id });
    expect(full.players).toHaveLength(4);
    expect(pushStub.notifyGame).toHaveBeenCalledTimes(1);
    expect(pushStub.notifyGame).toHaveBeenCalledWith(draft.id);
  });

  it('가드 — 이미 든 사람(409), 4명 다 찬 조합(409), 휴식·콕 미확인(409), 같은 4명 대기 중(409)', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const resting = await seedAttendance(session.id, { status: 'RESTING' });
    const unpaid = await seedAttendance(session.id, { shuttleConfirmed: false });

    const draft = await roster.createDraft(session.id, { attendanceId: a.id });
    await expect(roster.addPlayer(draft.id, { attendanceId: a.id })).rejects.toThrow(ConflictException);
    await expect(roster.addPlayer(draft.id, { attendanceId: resting.id })).rejects.toThrow(ConflictException);
    await expect(roster.createDraft(session.id, { attendanceId: unpaid.id })).rejects.toThrow(ConflictException);

    // 같은 4명 조합이 이미 있으면 4명째에서 막힌다
    await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });
    await roster.addPlayer(draft.id, { attendanceId: b.id });
    await roster.addPlayer(draft.id, { attendanceId: c.id });
    await expect(roster.addPlayer(draft.id, { attendanceId: d.id })).rejects.toThrow(ConflictException);

    const e = await seedAttendance(session.id);
    await roster.addPlayer(draft.id, { attendanceId: e.id });
    const f = await seedAttendance(session.id);
    await expect(roster.addPlayer(draft.id, { attendanceId: f.id })).rejects.toThrow(ConflictException);
  });

  it('두 기기가 마지막 빈칸을 동시에 채워도 4명을 넘지 않는다', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const e = await seedAttendance(session.id);
    const draft = await roster.createDraft(session.id, { attendanceId: a.id });
    await roster.addPlayer(draft.id, { attendanceId: b.id });
    await roster.addPlayer(draft.id, { attendanceId: c.id });

    const results = await Promise.allSettled([
      roster.addPlayer(draft.id, { attendanceId: d.id }),
      roster.addPlayer(draft.id, { attendanceId: e.id }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.gamePlayer.count({ where: { gameId: draft.id } })).toBe(4);
  });

  it('빼기 — 4명 조합도 빈칸으로 돌아가고, 빠진 사람은 대기 복귀(다른 조합에 있으면 MATCHED), 0명이면 해체', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });
    const other = await roster.createDraft(session.id, { attendanceId: b.id });

    const three = await roster.removePlayer(game.id, a.id);
    expect(three.status).toBe('QUEUED');
    expect(three.players).toHaveLength(3);
    expect(await statusOf(a.id)).toBe('CHECKED_IN');

    await roster.removePlayer(game.id, b.id);
    expect(await statusOf(b.id)).toBe('MATCHED'); // other 조합에 남아 있다

    await expect(roster.removePlayer(game.id, a.id)).rejects.toThrow(ConflictException);

    const empty = await roster.removePlayer(other.id, b.id);
    expect(empty.status).toBe('CANCELED');
    expect(empty.queueOrder).toBeNull();
    expect(await statusOf(b.id)).toBe('CHECKED_IN');
  });

  it('빈칸 조합은 코트 배정 불가(409), 빈 코트 채우기는 건너뜀 안내 없이 다음 조합을 넣는다', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const draft = await roster.createDraft(session.id, { attendanceId: a.id });
    const full = await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });

    await expect(service.assign(draft.id, { courtId: court.id })).rejects.toThrow(ConflictException);
    const result = await service.fillCourts(session.id);
    expect(result.assigned.map((x) => x.gameId)).toEqual([full.id]);
    expect(result.skipped).toEqual([]);
  });

  it('한 번에 순서 바꾸기 — 대기 조합 전부를 새 순서로, 빠지거나 남는 게 있으면 409', async () => {
    const session = await seedSession();
    const [a, b, c] = await seedFour(session.id);
    const g1 = await roster.createDraft(session.id, { attendanceId: a.id });
    const g2 = await roster.createDraft(session.id, { attendanceId: b.id });
    const g3 = await roster.createDraft(session.id, { attendanceId: c.id });

    const reordered = await roster.reorder(session.id, { gameIds: [g3.id, g1.id, g2.id] });
    expect(reordered.map((g) => [g.id, g.queueOrder])).toEqual([
      [g3.id, 1],
      [g1.id, 2],
      [g2.id, 3],
    ]);
    await expect(roster.reorder(session.id, { gameIds: [g1.id, g2.id] })).rejects.toThrow(ConflictException);
  });
});

describe('게임 자리(팀)', () => {
  const slotsOf = (game: { players?: { attendanceId: string; slot: number }[] }) =>
    Object.fromEntries((game.players ?? []).map((p) => [p.attendanceId, p.slot]));

  it('조합을 만들면 고른 순서대로 자리 0~3, 교체하면 나간 사람 자리에 들어온다', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);
    const e = await seedAttendance(session.id);

    const game = await roster.create(session.id, { attendanceIds: [c.id, a.id, d.id, b.id] });
    expect(slotsOf(game)).toEqual({ [c.id]: 0, [a.id]: 1, [d.id]: 2, [b.id]: 3 });
    expect(game.players?.map((p) => p.slot)).toEqual([0, 1, 2, 3]); // 응답은 자리 순

    const replaced = await roster.replacePlayer(game.id, { outAttendanceId: d.id, inAttendanceId: e.id });
    expect(slotsOf(replaced)[e.id]).toBe(2);
  });

  it('빈칸에 넣을 때 자리를 고르면 그 자리, 이미 찼거나 안 고르면 첫 빈자리', async () => {
    const session = await seedSession();
    const [a, b, c, d] = await seedFour(session.id);

    const draft = await roster.createDraft(session.id, { attendanceId: a.id });
    expect(slotsOf(draft)[a.id]).toBe(0);
    const withB = await roster.addPlayer(draft.id, { attendanceId: b.id, slot: 3 });
    expect(slotsOf(withB)[b.id]).toBe(3);
    const withC = await roster.addPlayer(draft.id, { attendanceId: c.id, slot: 3 }); // 이미 찬 자리 → 첫 빈자리
    expect(slotsOf(withC)[c.id]).toBe(1);
    const full = await roster.addPlayer(draft.id, { attendanceId: d.id });
    expect(slotsOf(full)[d.id]).toBe(2);
  });

  it('자리가 비어 있는 예전 데이터는 남는 자리를 들어온 순서대로 채워 본다', () => {
    const rows = [
      { id: 'a', slot: null },
      { id: 'b', slot: null },
      { id: 'c', slot: 0 },
      { id: 'd', slot: null },
    ];
    expect(withSlots(rows).map((r) => `${r.id}${r.slot}`)).toEqual(['c0', 'a1', 'b2', 'd3']);
    expect(pickFreeSlot([{ slot: 0 }, { slot: 2 }], 2)).toBe(1);
    expect(pickFreeSlot([{ slot: 0 }, { slot: 1 }, { slot: 2 }, { slot: 3 }])).toBeNull();
  });
});

describe('moveSlot (자리 옮기기)', () => {
  const slotsOf = (game: { players?: { attendanceId: string; slot: number }[] }) =>
    Object.fromEntries((game.players ?? []).map((p) => [p.attendanceId, p.slot]));

  it('사람이 있는 자리면 맞바꾸고, 빈자리면 옮긴다 — 게임 중에도 된다', async () => {
    const session = await seedSession();
    const court = await seedCourt(session.id);
    const [a, b, c, d] = await seedFour(session.id);
    const game = await roster.create(session.id, { attendanceIds: [a.id, b.id, c.id, d.id] });

    const swapped = await roster.moveSlot(game.id, { attendanceId: b.id, slot: 2 });
    expect(slotsOf(swapped)).toEqual({ [a.id]: 0, [c.id]: 1, [b.id]: 2, [d.id]: 3 });

    await service.assign(game.id, { courtId: court.id });
    const playing = await roster.moveSlot(game.id, { attendanceId: a.id, slot: 3 });
    expect(slotsOf(playing)).toEqual({ [d.id]: 0, [c.id]: 1, [b.id]: 2, [a.id]: 3 });
  });

  it('빈칸 있는 조합에서 빈자리로 옮기기, 게임에 없는 사람은 409', async () => {
    const session = await seedSession();
    const [a, b] = await seedFour(session.id);
    const draft = await roster.createDraft(session.id, { attendanceId: a.id });
    await roster.addPlayer(draft.id, { attendanceId: b.id });

    const moved = await roster.moveSlot(draft.id, { attendanceId: a.id, slot: 3 });
    expect(slotsOf(moved)).toEqual({ [b.id]: 1, [a.id]: 3 });
    await expect(roster.moveSlot(draft.id, { attendanceId: 'nobody', slot: 0 })).rejects.toThrow(ConflictException);
  });
});
