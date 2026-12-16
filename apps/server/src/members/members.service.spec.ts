import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { CreateMemberDto } from './dto/create-member.dto';
import { toDateString, todayKst } from '../common/utils/date.util';
import { MembersService } from './members.service';

// 회원 등록 통합 테스트 — 실제 Prisma+테스트 DB로 검증한다
// (게스트 정책: 생년월일 없이 등록, 모임원은 기존대로 생년월일 포함)

// 브로드캐스트는 원장 변경과 무관 — 소켓 없이 서비스만 조립하기 위한 스텁
const realtimeStub = {
  broadcastSnapshot: () => undefined,
  notifyDataChanged: () => undefined,
} as unknown as RealtimeService;

const prisma = new PrismaService();
const service = new MembersService(prisma, realtimeStub);

const memberDto = (over: Partial<CreateMemberDto> = {}): CreateMemberDto => ({
  name: '홍길동',
  birthDate: '1997-03-12',
  grade: 'C',
  gender: 'MALE',
  isGuest: false,
  ...over,
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE admin_memos, game_players, games, attendances, courts, sessions, members CASCADE',
  );
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('create', () => {
  it('모임원은 생년월일 포함으로 등록된다 (기존 동작 회귀)', async () => {
    const member = await service.create(memberDto());

    expect(member.birthDate).toBe('1997-03-12');
    expect(member.isGuest).toBe(false);
  });

  it('게스트는 생년월일 없이 등록되고 응답 birthDate는 null', async () => {
    const guest = await service.create(
      memberDto({ name: '김게스트', birthDate: undefined, isGuest: true }),
    );

    expect(guest.birthDate).toBeNull();
    expect(guest.isGuest).toBe(true);
  });

  it('게스트가 생년월일을 보내와도 무시하고 null 저장', async () => {
    const guest = await service.create(memberDto({ name: '김게스트', isGuest: true }));
    expect(guest.birthDate).toBeNull();
  });

  it('같은 이름 게스트 재등록은 409 — 더블탭 중복 방지', async () => {
    await service.create(memberDto({ name: '김게스트', birthDate: undefined, isGuest: true }));

    await expect(
      service.create(memberDto({ name: '김게스트', birthDate: undefined, isGuest: true })),
    ).rejects.toThrow(ConflictException);
  });

  it('이름이 같아도 모임원(생년월일 있음)과 게스트는 서로 중복이 아니다', async () => {
    await service.create(memberDto({ name: '박중복' }));

    const guest = await service.create(
      memberDto({ name: '박중복', birthDate: undefined, isGuest: true }),
    );
    expect(guest.isGuest).toBe(true);
  });

  it('모임원 이름+생년월일 중복은 여전히 409 (기존 동작 회귀)', async () => {
    await service.create(memberDto());
    await expect(service.create(memberDto())).rejects.toThrow(ConflictException);
  });
});

describe('search', () => {
  it('검색 결과에 게스트(null 생년월일)도 정상 포함된다', async () => {
    await service.create(memberDto({ name: '나정회' }));
    await service.create(memberDto({ name: '나게스', birthDate: undefined, isGuest: true }));

    const results = await service.search('나');

    expect(results).toHaveLength(2);
    expect(results.find((m) => m.name === '나게스')?.birthDate).toBeNull();
  });

  it('초성으로도 찾는다 — 초성만, 글자와 초성 섞기, 중간부터', async () => {
    await service.create(memberDto({ name: '김민수' }));
    await service.create(memberDto({ name: '김민지', birthDate: '1998-01-01' }));
    await service.create(memberDto({ name: '박서연', birthDate: '1999-01-01' }));

    const names = async (q: string) => (await service.search(q)).map((m) => m.name).sort();

    expect(await names('ㄱㅁㅅ')).toEqual(['김민수']);
    expect(await names('김ㅁ')).toEqual(['김민수', '김민지']);
    expect(await names('ㅅㅇ')).toEqual(['박서연']);
    expect(await names('ㅎㅎ')).toEqual([]);
  });

  it('초성 검색도 삭제된 회원은 빼고 찾는다', async () => {
    const deleted = await service.create(memberDto({ name: '최지우' }));
    await prisma.member.update({ where: { id: deleted.id }, data: { deletedAt: new Date() } });

    expect(await service.search('ㅊㅈㅇ')).toHaveLength(0);
  });
});

// ===== 명단 관리 (수정·삭제·복구·승격·익명화) =====

async function seedOpenSessionWith(memberId: string) {
  const session = await prisma.session.create({
    data: { date: new Date('2026-01-01'), checkInCode: '0101' },
  });
  await prisma.attendance.create({
    data: { sessionId: session.id, memberId, waitingSince: new Date() },
  });
  return session;
}

describe('update', () => {
  it('급수·성별·역할이 반영된다', async () => {
    const member = await service.create(memberDto());

    const updated = await service.update(member.id, {
      grade: 'A',
      gender: 'FEMALE',
      role: 'MANAGER',
    });

    expect(updated.grade).toBe('A');
    expect(updated.gender).toBe('FEMALE');
    expect(updated.role).toBe('MANAGER');
  });

  it('등록 때 가입일을 안 주면 등록한 날, 주면 그 날, 게스트는 비운다. 게스트가 모임원이 되면 그날', async () => {
    const today = toDateString(todayKst());
    expect((await service.create(memberDto({ name: '김오늘' }))).joinedAt).toBe(today);
    expect((await service.create(memberDto({ name: '김지정', joinedAt: '2026-05-25' }))).joinedAt).toBe('2026-05-25');
    const guest = await service.create(memberDto({ name: '박게스트', isGuest: true, joinedAt: '2026-05-25' }));
    expect(guest.joinedAt).toBeNull();

    const promoted = await service.update(guest.id, { isGuest: false, birthDate: '1999-01-01' });
    expect(promoted.joinedAt).toBe(today);
  });

  it('가입일을 넣고, null이면 지운다', async () => {
    const member = await service.create(memberDto());

    expect((await service.update(member.id, { joinedAt: '2024-03-15' })).joinedAt).toBe('2024-03-15');
    expect((await service.update(member.id, { grade: 'B' })).joinedAt).toBe('2024-03-15'); // 안 보내면 그대로
    expect((await service.update(member.id, { joinedAt: null })).joinedAt).toBeNull();
  });

  it('이름 변경으로 기존 회원과 (이름, 생년월일)이 겹치면 409 — 등록과 같은 중복 재검사', async () => {
    await service.create(memberDto({ name: '김기존' }));
    const other = await service.create(memberDto({ name: '김변경' }));

    await expect(service.update(other.id, { name: '김기존' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('게스트 승격은 생년월일 필수, 승격하면 isGuest가 풀린다', async () => {
    const guest = await service.create(
      memberDto({ name: '김게스트', birthDate: undefined, isGuest: true }),
    );

    await expect(service.update(guest.id, { isGuest: false })).rejects.toThrow(
      ConflictException,
    );

    const promoted = await service.update(guest.id, {
      isGuest: false,
      birthDate: '1999-05-05',
    });
    expect(promoted.isGuest).toBe(false);
    expect(promoted.birthDate).toBe('1999-05-05');
  });

  it('게스트에게 역할 부여는 409 — 역할은 모임원 전용', async () => {
    const guest = await service.create(
      memberDto({ name: '김게스트', birthDate: undefined, isGuest: true }),
    );
    await expect(service.update(guest.id, { role: 'MANAGER' })).rejects.toThrow(
      ConflictException,
    );
  });
});

describe('remove / restore', () => {
  it('삭제하면 검색에서 빠지고, 복구하면 돌아온다', async () => {
    const member = await service.create(memberDto({ name: '한삭제' }));

    await service.remove(member.id);
    expect(await service.search('한삭제')).toHaveLength(0);

    await service.restore(member.id);
    expect(await service.search('한삭제')).toHaveLength(1);
  });

  it('진행 중 모임에 체크인된 회원은 삭제 409 — 보드에 유령이 남는다', async () => {
    const member = await service.create(memberDto({ name: '한출석' }));
    await seedOpenSessionWith(member.id);

    await expect(service.remove(member.id)).rejects.toThrow(ConflictException);
  });

  it('삭제 사이 같은 (이름, 생년월일)이 새로 등록됐으면 복구 409', async () => {
    const member = await service.create(memberDto({ name: '한중복' }));
    await service.remove(member.id);
    await service.create(memberDto({ name: '한중복' })); // 같은 이름+생년월일 재등록

    await expect(service.restore(member.id)).rejects.toThrow(ConflictException);
  });
});

describe('anonymize', () => {
  it('이름·생년월일·성별이 지워지고 출석 기록은 남는다', async () => {
    const member = await service.create(memberDto({ name: '한탈퇴' }));
    const session = await seedOpenSessionWith(member.id);
    await prisma.session.update({ where: { id: session.id }, data: { status: 'CLOSED' } });

    await service.anonymize(member.id);

    const after = await prisma.member.findUniqueOrThrow({ where: { id: member.id } });
    expect(after.name).toBe('탈퇴한 모임원');
    expect(after.birthDate).toBeNull();
    expect(after.gender).toBeNull();
    expect(after.deletedAt).not.toBeNull(); // 명단·검색에서도 빠진다
    expect(
      await prisma.attendance.count({ where: { memberId: member.id } }),
    ).toBe(1); // 통계 무결성 — 기록 보존
  });
});

describe('list', () => {
  it('삭제 회원 포함 + 출석 집계(마지막 출석일·게임 수)가 실린다', async () => {
    const active = await service.create(memberDto({ name: '집계활성' }));
    const removed = await service.create(memberDto({ name: '집계삭제', birthDate: '1998-01-01' }));
    await service.remove(removed.id);
    const session = await seedOpenSessionWith(active.id);
    await prisma.attendance.updateMany({
      where: { memberId: active.id },
      data: { gamesPlayed: 3, shuttleConfirmedAt: new Date() },
    });
    await prisma.session.update({ where: { id: session.id }, data: { status: 'CLOSED' } });

    const list = await service.list();

    const activeRow = list.find((m) => m.id === active.id);
    expect(activeRow?.lastAttendedAt).toBe('2026-01-01');
    expect(activeRow?.totalSessions).toBe(1);
    expect(activeRow?.totalGames).toBe(3);
    const removedRow = list.find((m) => m.id === removed.id);
    expect(removedRow?.deletedAt).not.toBeNull(); // 복구 지원용으로 목록에 남는다
  });
});

describe('page (모임원 관리 목록)', () => {
  it('탭별 진짜 전체 인원(검색과 상관없이) + 탭·검색 거르기', async () => {
    await service.create(memberDto({ name: '김모임' }));
    await service.create(memberDto({ name: '이모임', birthDate: '1998-01-01' }));
    await service.create(memberDto({ name: '박손님', isGuest: true }));
    const removed = await service.create(memberDto({ name: '최삭제', birthDate: '1999-01-01' }));
    await service.remove(removed.id);

    const all = await service.page({});
    expect(all.counts).toEqual({ ALL: 3, REGULAR: 2, GUEST: 1, DELETED: 1 });
    expect(all.total).toBe(3);

    const searched = await service.page({ filter: 'REGULAR', q: '김' });
    expect(searched.items.map((m) => m.name)).toEqual(['김모임']);
    expect(searched.total).toBe(1);
    expect(searched.counts).toEqual(all.counts); // 검색해도 탭 숫자는 전체 그대로

    const byChoseong = await service.page({ q: 'ㅇㅁㅇ' });
    expect(byChoseong.items.map((m) => m.name)).toEqual(['이모임']);

    const deleted = await service.page({ filter: 'DELETED' });
    expect(deleted.items.map((m) => m.name)).toEqual(['최삭제']);
  });

  it('100명씩 나눠 준다 — 101명이면 2쪽에 1명', async () => {
    await prisma.member.createMany({
      data: Array.from({ length: 101 }, (_, i) => ({
        name: `회원${String(i).padStart(3, '0')}`,
        grade: 'C' as const,
        gender: 'MALE' as const,
        birthDate: new Date('2000-01-01'),
      })),
    });

    const first = await service.page({ page: '1' });
    const second = await service.page({ page: '2' });

    expect(first.items).toHaveLength(100);
    expect(second.items).toHaveLength(1);
    expect(first.total).toBe(101);
    expect(second.items[0].name).toBe('회원100'); // 미출석끼리는 이름순
  });

  it('오래 안 온 게스트 — 한 번도 안 왔거나 90일 넘게 미출석, 모임원·삭제는 제외', async () => {
    const never = await service.create(memberDto({ name: '안온게스트', isGuest: true }));
    await service.create(memberDto({ name: '모임원', birthDate: '1990-01-01' }));
    const recent = await service.create(memberDto({ name: '최근게스트', isGuest: true }));
    const session = await prisma.session.create({
      data: { date: new Date(), checkInCode: '0101', status: 'CLOSED' },
    });
    await prisma.attendance.create({ data: { sessionId: session.id, memberId: recent.id, shuttleConfirmedAt: new Date() } });

    const stale = await service.staleGuests();

    expect(stale.map((m) => m.id)).toEqual([never.id]);
  });
});

describe('생년월일 모름', () => {
  it('모임원도 생년월일 없이 등록되고, 그땐 같은 이름(모임원·게스트)이 있으면 409', async () => {
    const unknown = await service.create(memberDto({ name: '모름이', birthDate: undefined }));
    expect(unknown.birthDate).toBeNull();
    expect(unknown.isGuest).toBe(false);

    await expect(service.create(memberDto({ name: '모름이', birthDate: undefined }))).rejects.toThrow(
      '같은 이름이 이미 있어요',
    );
    await service.create(memberDto({ name: '손님', isGuest: true }));
    await expect(service.create(memberDto({ name: '손님', birthDate: undefined }))).rejects.toThrow(ConflictException);
    // 생년월일을 넣으면 구분되므로 같은 이름이어도 된다
    const known = await service.create(memberDto({ name: '모름이', birthDate: '1991-01-01' }));
    expect(known.birthDate).toBe('1991-01-01');
  });

  it('생년월일 없는 모임원의 이름을 다른 사람 이름으로 바꾸면 409', async () => {
    await service.create(memberDto({ name: '김가나' }));
    const unknown = await service.create(memberDto({ name: '박다라', birthDate: undefined }));
    await expect(service.update(unknown.id, { name: '김가나' })).rejects.toThrow('같은 이름이 이미 있어요');
  });
});

describe('page 정렬', () => {
  it('이름순·급수순·출석 많은 순·최근 등록순', async () => {
    const b = await service.create(memberDto({ name: '나영', grade: 'A', birthDate: '1990-01-01' }));
    const a = await service.create(memberDto({ name: '가영', grade: 'C', birthDate: '1990-01-02' }));
    const c = await service.create(memberDto({ name: '다영', grade: 'B', birthDate: '1990-01-03' }));
    const session = await prisma.session.create({ data: { date: new Date('2026-01-01'), checkInCode: '0101', status: 'CLOSED' } });
    await prisma.attendance.create({ data: { sessionId: session.id, memberId: c.id, shuttleConfirmedAt: new Date() } });
    // 등록 시각을 직접 벌려 둔다 — 같은 밀리초에 만들어지면 순서가 흔들린다
    for (const [i, m] of [b, a, c].entries()) {
      await prisma.member.update({ where: { id: m.id }, data: { createdAt: new Date(Date.UTC(2026, 0, 1 + i)) } });
    }

    const names = async (sort: 'NAME' | 'GRADE' | 'ATTENDANCE' | 'CREATED') =>
      (await service.page({ sort })).items.map((m) => m.name);

    expect(await names('NAME')).toEqual(['가영', '나영', '다영']);
    expect(await names('GRADE')).toEqual(['나영', '다영', '가영']);
    expect((await names('ATTENDANCE'))[0]).toBe('다영');
    expect(await names('CREATED')).toEqual(['다영', '가영', '나영']);
  });

  it('노쇼 많은 순 — 노쇼가 있는 사람만, 모임장도 위로 올리지 않는다', async () => {
    const leader = await service.create(memberDto({ name: '하모임장', birthDate: '1990-01-01' }));
    const twice = await service.create(memberDto({ name: '나두번', birthDate: '1990-01-02' }));
    await service.create(memberDto({ name: '가없음', birthDate: '1990-01-03' }));
    await service.update(leader.id, { role: 'LEADER' });
    const dates = ['2026-01-01', '2026-01-02'];
    const sessions = await Promise.all(
      dates.map((date, i) => prisma.session.create({ data: { date: new Date(date), checkInCode: `020${i}`, status: 'CLOSED' } })),
    );
    await prisma.noShow.createMany({
      data: [
        { sessionId: sessions[0].id, memberId: twice.id },
        { sessionId: sessions[1].id, memberId: twice.id },
        { sessionId: sessions[0].id, memberId: leader.id },
      ],
    });

    const page = await service.page({ sort: 'NO_SHOW' });
    expect(page.items.map((m) => m.name)).toEqual(['나두번', '하모임장']);
    expect(page.total).toBe(2);
    // 탭 숫자는 정렬과 상관없이 전체 인원
    expect(page.counts.ALL).toBe(3);
  });
});

describe('search 공개 응답', () => {
  it('공개 검색은 생년월일·가입일을 빼고, 운영진 검색은 전체', async () => {
    await service.create(memberDto({ name: '공개테스트', birthDate: '1997-03-12', joinedAt: '2024-03-15' }));

    const [pub] = await service.search('공개테스트');
    expect(pub.birthDate).toBeNull();
    expect(pub.joinedAt).toBeNull();

    const [full] = await service.search('공개테스트', true);
    expect(full.birthDate).toBe('1997-03-12');
    expect(full.birthYear).toBe(1997);
    expect(full.joinedAt).toBe('2024-03-15');
  });

  it('공개 검색의 출생 연도는 결과에 같은 이름이 있을 때만 — 혼자면 비운다', async () => {
    await service.create(memberDto({ name: '홀로이름', birthDate: '1995-05-05' }));
    await service.create(memberDto({ name: '같은이름', birthDate: '1990-01-01' }));
    await service.create(memberDto({ name: '같은이름', birthDate: '1999-09-09' }));

    const [alone] = await service.search('홀로이름');
    expect(alone.birthYear).toBeNull();
    const [aloneFull] = await service.search('홀로이름', true);
    expect(aloneFull.birthYear).toBe(1995);

    const pair = await service.search('같은이름');
    expect(pair.map((m) => m.birthYear).sort()).toEqual([1990, 1999]);
  });
});

describe('page 정렬 — 모임장·운영진 먼저', () => {
  it('어떤 정렬이든 모임장, 운영진(이름순), 나머지(고른 정렬) 순', async () => {
    const leader = await service.create(memberDto({ name: '하모임장', grade: 'F', birthDate: '1990-01-01' }));
    const m2 = await service.create(memberDto({ name: '다운영', grade: 'E', birthDate: '1990-01-02' }));
    const m1 = await service.create(memberDto({ name: '가운영', grade: 'D', birthDate: '1990-01-03' }));
    await service.create(memberDto({ name: '나일반', grade: 'A', birthDate: '1990-01-04' }));
    await service.create(memberDto({ name: '라일반', grade: 'B', birthDate: '1990-01-05' }));
    await service.update(leader.id, { role: 'LEADER' });
    await service.update(m1.id, { role: 'MANAGER' });
    await service.update(m2.id, { role: 'MANAGER' });

    const names = async (sort: 'NAME' | 'GRADE' | 'RECENT') => (await service.page({ sort })).items.map((m) => m.name);
    expect(await names('GRADE')).toEqual(['하모임장', '가운영', '다운영', '나일반', '라일반']);
    expect(await names('NAME')).toEqual(['하모임장', '가운영', '다운영', '나일반', '라일반']);
    expect((await names('RECENT')).slice(0, 3)).toEqual(['하모임장', '가운영', '다운영']);
  });
});

describe('소모임 이름(별칭)', () => {
  it('직접 추가·목록·삭제, 다른 사람에게 이미 있으면 409', async () => {
    const a = await service.create(memberDto({ name: '김강민', birthDate: '1990-01-01' }));
    const b = await service.create(memberDto({ name: '이강민', birthDate: '1990-01-02' }));

    const added = await service.addAlias(a.id, ' 강 민 ');
    expect(added.map((x) => x.alias)).toEqual(['강민']);
    await expect(service.addAlias(b.id, '강민')).rejects.toThrow('이미 김강민님에게 연결돼 있어요');
    expect(await service.removeAlias(a.id, added[0].id)).toEqual([]);
  });
});
