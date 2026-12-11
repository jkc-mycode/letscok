import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { WaiversService } from './waivers.service';

// 콕 면제권 통합 테스트 — 실제 Prisma+테스트 DB로 발급·사용·취소를 검증

const prisma = new PrismaService();
const realtime = { notifyWaiversChanged: () => undefined } as unknown as RealtimeService;
const service = new WaiversService(prisma, realtime);

const DECEMBER = { validFrom: '2026-12-01', validUntil: '2026-12-31' };

const seedMember = (name: string) => prisma.member.create({ data: { name, grade: 'C', gender: 'MALE' } });

async function seedAttendance(memberId: string, date: string) {
  const session = await prisma.session.create({ data: { date: new Date(date) } });
  return prisma.attendance.create({ data: { sessionId: session.id, memberId } });
}

beforeEach(async () => {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE shuttle_waivers, game_players, games, attendances, courts, sessions, members CASCADE',
  );
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('issue', () => {
  it('명단대로 발급하고 그 달 목록에 이름순으로 나온다', async () => {
    const mvp = await seedMember('나래');
    const regular = await seedMember('가람');

    await service.issue({ ...DECEMBER, grants: [{ memberId: mvp.id, kind: 'FULL' }, { memberId: regular.id, kind: 'ONE' }] });

    expect((await service.list(2026, 12)).map((w) => [w.name, w.kind, w.validFrom, w.validUntil, w.usedDate])).toEqual([
      ['가람', 'ONE', '2026-12-01', '2026-12-31', null],
      ['나래', 'FULL', '2026-12-01', '2026-12-31', null],
    ]);
    expect(await service.list(2026, 11)).toEqual([]);
  });

  it('같은 기간으로 다시 발급하면 명단을 맞춘다 — 빠진 사람은 지우고 종류는 고치되, 이미 쓴 면제권은 그대로 둔다', async () => {
    const kept = await seedMember('가람');
    const dropped = await seedMember('나래');
    const used = await seedMember('다온');
    await service.issue({
      ...DECEMBER,
      grants: [kept, dropped, used].map((member) => ({ memberId: member.id, kind: 'ONE' as const })),
    });
    await service.use((await seedAttendance(used.id, '2026-12-05')).id);

    await service.issue({ ...DECEMBER, grants: [{ memberId: kept.id, kind: 'FULL' }] });

    expect((await service.list(2026, 12)).map((w) => [w.name, w.kind, w.usedDate])).toEqual([
      ['가람', 'FULL', null],
      ['다온', 'ONE', '2026-12-05'],
    ]);
  });

  it('다시 발급해도 다른 이유로 받은 면제권은 기간이 같아도 그대로 둔다', async () => {
    const member = await seedMember('가람');
    const other = await seedMember('나래');
    const day = new Date(DECEMBER.validFrom);
    await prisma.shuttleWaiver.createMany({
      data: [
        { memberId: member.id, kind: 'FULL', reason: 'BIRTHDAY', validFrom: day, validUntil: new Date(DECEMBER.validUntil) },
        { memberId: other.id, kind: 'ONE', reason: 'TOURNAMENT', validFrom: day, validUntil: new Date(DECEMBER.validUntil) },
      ],
    });

    const issued = await service.issue({ ...DECEMBER, grants: [{ memberId: member.id, kind: 'ONE' }] });

    expect(issued.map((w) => [w.name, w.kind, w.reason])).toEqual([['가람', 'ONE', 'ATTENDANCE']]);
    expect((await service.list(2026, 12)).map((w) => [w.name, w.reason]).sort()).toEqual([
      ['가람', 'ATTENDANCE'],
      ['가람', 'BIRTHDAY'],
      ['나래', 'TOURNAMENT'],
    ]);
  });

  it('삭제된 모임원이나 같은 사람 두 번은 거절한다', async () => {
    const member = await seedMember('가람');
    const gone = await seedMember('나래');
    await prisma.member.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

    await expect(service.issue({ ...DECEMBER, grants: [{ memberId: gone.id, kind: 'ONE' }] })).rejects.toThrow(NotFoundException);
    await expect(
      service.issue({ ...DECEMBER, grants: [{ memberId: member.id, kind: 'ONE' }, { memberId: member.id, kind: 'FULL' }] }),
    ).rejects.toThrow('같은 사람이 두 번');
  });
});

describe('grant · update · remove', () => {
  const PRIZE = { kind: 'FULL', reason: 'TOURNAMENT', validFrom: '2026-12-20', validUntil: '2027-01-31' } as const;

  it('이유와 기간을 골라 한 장을 주면 걸친 달마다 목록에 나오고, 그 사람 목록에는 최근 것부터 나온다', async () => {
    const member = await seedMember('가람');
    await service.issue({ ...DECEMBER, grants: [{ memberId: member.id, kind: 'ONE' }] });

    const granted = await service.grant({ memberId: member.id, ...PRIZE });

    expect(granted).toMatchObject({ name: '가람', ...PRIZE, usedDate: null });
    expect((await service.list(2027, 1)).map((w) => w.id)).toEqual([granted.id]);
    expect((await service.list(2026, 12)).map((w) => w.reason)).toEqual(['ATTENDANCE', 'TOURNAMENT']);
    expect((await service.listOfMember(member.id)).map((w) => w.reason)).toEqual(['TOURNAMENT', 'ATTENDANCE']);
  });

  it('같은 이유와 시작일로 두 장은 거절하고, 없는 모임원과 뒤집힌 기간도 거절한다', async () => {
    const member = await seedMember('가람');
    await service.grant({ memberId: member.id, ...PRIZE });

    await expect(service.grant({ memberId: member.id, ...PRIZE, kind: 'ONE' })).rejects.toThrow(ConflictException);
    await expect(service.grant({ memberId: 'none', ...PRIZE })).rejects.toThrow(NotFoundException);
    await expect(service.grant({ memberId: member.id, ...PRIZE, validUntil: '2026-12-01' })).rejects.toThrow('첫날이 끝날보다');
    expect((await service.grant({ memberId: member.id, ...PRIZE, reason: 'ETC' })).reason).toBe('ETC');
  });

  it('종류와 기간을 고칠 수 있지만, 이미 쓴 날이 새 기간 밖이 되면 거절한다', async () => {
    const member = await seedMember('가람');
    const waiver = await service.grant({ memberId: member.id, ...PRIZE });
    await service.use((await seedAttendance(member.id, '2026-12-25')).id);

    expect(await service.update(waiver.id, { ...PRIZE, kind: 'ONE', validUntil: '2026-12-31' })).toMatchObject({
      kind: 'ONE',
      validUntil: '2026-12-31',
      usedDate: '2026-12-25',
    });
    await expect(service.update(waiver.id, { ...PRIZE, validFrom: '2026-12-26' })).rejects.toThrow('이미 쓴 날(2026-12-25)');
    await expect(service.update('none', PRIZE)).rejects.toThrow(NotFoundException);
  });

  it('지우면 목록에서 사라지고, 없는 면제권은 거절한다', async () => {
    const member = await seedMember('가람');
    const waiver = await service.grant({ memberId: member.id, ...PRIZE });

    await service.remove(waiver.id);

    expect(await service.listOfMember(member.id)).toEqual([]);
    await expect(service.remove(waiver.id)).rejects.toThrow(NotFoundException);
  });
});

describe('ensureBirthdayWaivers', () => {
  const born = (name: string, birthDate: string, extra: object = {}) =>
    prisma.member.create({ data: { name, grade: 'C', gender: 'MALE', birthDate: new Date(birthDate), ...extra } });
  const birthdays = async () =>
    (await prisma.shuttleWaiver.findMany({ where: { reason: 'BIRTHDAY' }, include: { member: true }, orderBy: { validFrom: 'asc' } })).map(
      (w) => [w.member.name, w.kind, w.validFrom.toISOString().slice(0, 10), w.validUntil.toISOString().slice(0, 10)],
    );

  it('그달이 생일인 모임원에게만 그달 한 달짜리 하루 면제를 주고, 다시 불러도 늘지 않는다', async () => {
    await born('가람', '1990-02-10');
    await born('나래', '1995-03-01'); // 다른 달
    await born('다온', '1992-02-20', { isGuest: true });
    await born('라온', '1991-02-05', { deletedAt: new Date() });
    await seedMember('마루'); // 생년월일 없음

    await service.ensureBirthdayWaivers(new Date('2027-02-15'));
    await service.ensureBirthdayWaivers(new Date('2027-02-16'));

    expect(await birthdays()).toEqual([['가람', 'FULL', '2027-02-01', '2027-02-28']]);
  });

  it('자동 지급을 시작하기 전의 달에는 저절로 주지 않고, 직접 지급하면 준다(이미 받은 사람은 그대로)', async () => {
    await born('가람', '1990-01-10');
    await service.ensureBirthdayWaivers(new Date('2027-01-31'));
    expect(await birthdays()).toEqual([]);

    const first = await service.issueBirthdayWaivers(new Date('2027-01-15'));
    await born('나래', '1995-01-20'); // 지급 뒤에 등록한 생일자
    const second = await service.issueBirthdayWaivers(new Date('2027-01-16'));

    expect(first.map((w) => [w.name, w.kind, w.reason])).toEqual([['가람', 'FULL', 'BIRTHDAY']]);
    expect(second.map((w) => w.name)).toEqual(['가람', '나래']);
    expect(second[0].id).toBe(first[0].id);
  });

  it('운영진이 지운 생일 면제권은 그달에 되살리지 않는다', async () => {
    const kept = await born('가람', '1990-02-10');
    const removed = await born('나래', '1995-02-11');
    await service.ensureBirthdayWaivers(new Date('2027-02-01'));
    const [target] = await service.listOfMember(removed.id);
    await service.remove(target.id);

    await service.ensureBirthdayWaivers(new Date('2027-02-02'));

    expect((await birthdays()).map(([name]) => name)).toEqual([kept.name]);
  });

  it('달이 바뀌면 지난달 생일 면제권 중 안 쓴 것을 지우고, 쓴 것은 남긴다', async () => {
    const unused = await born('가람', '1990-01-10');
    const used = await born('나래', '1995-01-20');
    await born('다온', '1992-02-03');
    await service.issueBirthdayWaivers(new Date('2027-01-05'));
    await service.use((await seedAttendance(used.id, '2027-01-12')).id);

    await service.ensureBirthdayWaivers(new Date('2027-02-01'));

    expect(await birthdays()).toEqual([
      ['나래', 'FULL', '2027-01-01', '2027-01-31'],
      ['다온', 'FULL', '2027-02-01', '2027-02-28'],
    ]);
    expect(await prisma.shuttleWaiver.count({ where: { memberId: unused.id } })).toBe(0);
  });
});

describe('forSession', () => {
  it('오늘 쓸 수 있는 면제권과 오늘 쓴 면제권만 주고, 기간 밖이거나 다른 날 쓴 것은 뺀다', async () => {
    const [usable, usedToday, usedBefore, expired, none] = await Promise.all(['가', '나', '다', '라', '마'].map(seedMember));
    await service.issue({
      ...DECEMBER,
      grants: [
        { memberId: usable.id, kind: 'FULL' },
        { memberId: usedToday.id, kind: 'ONE' },
        { memberId: usedBefore.id, kind: 'ONE' },
      ],
    });
    await service.issue({ validFrom: '2026-11-01', validUntil: '2026-11-30', grants: [{ memberId: expired.id, kind: 'ONE' }] });
    await service.use((await seedAttendance(usedBefore.id, '2026-12-03')).id);
    const session = await prisma.session.create({ data: { date: new Date('2026-12-10') } });
    const attend = (memberId: string) => prisma.attendance.create({ data: { sessionId: session.id, memberId } });
    const [a, b] = [await attend(usable.id), await attend(usedToday.id)];
    for (const member of [usedBefore, expired, none]) await attend(member.id);
    await service.use(b.id);

    const result = await service.forSession(session.id);

    expect(result.sort((x, y) => x.kind.localeCompare(y.kind))).toMatchObject([
      { attendanceId: a.id, kind: 'FULL', reason: 'ATTENDANCE', used: false },
      { attendanceId: b.id, kind: 'ONE', reason: 'ATTENDANCE', used: true },
    ]);
    expect(result).toHaveLength(2);
  });

  it('한 사람이 여러 장을 가지면 장마다 주고, 골라서 같은 날 여러 장을 쓰거나 한 장만 취소할 수 있다', async () => {
    const member = await seedMember('가람');
    const [monthly] = await service.issue({ ...DECEMBER, grants: [{ memberId: member.id, kind: 'ONE' }] });
    const prize = await service.grant({ memberId: member.id, kind: 'FULL', reason: 'TOURNAMENT', validFrom: '2026-12-01', validUntil: '2027-01-31' });
    const attendance = await seedAttendance(member.id, '2026-12-10');
    const state = async () => (await service.forSession(attendance.sessionId)).map((w) => [w.waiverId, w.used]);

    expect(await state()).toEqual([[monthly.id, false], [prize.id, false]]);

    expect(await service.use(attendance.id, prize.id)).toMatchObject({ id: prize.id, usedDate: '2026-12-10' });
    expect(await state()).toEqual([[monthly.id, false], [prize.id, true]]);
    expect(await service.use(attendance.id, monthly.id)).toMatchObject({ id: monthly.id, usedDate: '2026-12-10' });
    expect(await service.use(attendance.id, monthly.id)).toMatchObject({ id: monthly.id }); // 더블탭
    expect(await state()).toEqual([[monthly.id, true], [prize.id, true]]);

    await service.cancelUse(attendance.id, prize.id);
    expect(await state()).toEqual([[monthly.id, true], [prize.id, false]]);
    await service.cancelUse(attendance.id);
    expect(await state()).toEqual([[monthly.id, false], [prize.id, false]]);
  });

  it('남의 면제권이나 다른 날 이미 쓴 면제권은 골라도 쓸 수 없다', async () => {
    const member = await seedMember('가람');
    const other = await seedMember('나래');
    await service.issue({ ...DECEMBER, grants: [member, other].map((m) => ({ memberId: m.id, kind: 'ONE' as const })) });
    const [mine] = await service.listOfMember(member.id);
    const [theirs] = await service.listOfMember(other.id);
    await service.use((await seedAttendance(member.id, '2026-12-03')).id, mine.id);
    const today = await seedAttendance(member.id, '2026-12-10');

    await expect(service.use(today.id, theirs.id)).rejects.toThrow(ConflictException);
    await expect(service.use(today.id, mine.id)).rejects.toThrow(ConflictException);
  });
});

describe('쿠폰 번호', () => {
  const TODAY = new Date('2026-12-12');
  const COUPON = { kind: 'ONE', reason: 'TOURNAMENT', validFrom: '2026-12-12', validUntil: '2027-01-12', couponNo: 'SC-001' } as const;

  it('한 사람이 같은 날 번호가 다른 쿠폰을 여러 장 받을 수 있고, 목록과 관제판에 번호가 실린다', async () => {
    const member = await seedMember('가람');

    await service.grant({ memberId: member.id, ...COUPON }, TODAY);
    await service.grant({ memberId: member.id, ...COUPON, couponNo: 'SC-002' }, TODAY);
    await service.grant({ memberId: member.id, ...COUPON, kind: 'WAIT', couponNo: 'WT-001' }, TODAY);

    expect((await service.listOfMember(member.id)).map((w) => w.couponNo).sort()).toEqual(['SC-001', 'SC-002', 'WT-001']);
    const attendance = await seedAttendance(member.id, '2026-12-19');
    expect((await service.forSession(attendance.sessionId)).map((w) => [w.kind, w.couponNo]).sort()).toEqual([
      ['ONE', 'SC-001'],
      ['ONE', 'SC-002'],
      ['WAIT', 'WT-001'],
    ]);
  });

  it('누가 가지고 있는 번호는 다른 사람에게 줄 수 없고, 쓰거나 기간이 지나면 다시 줄 수 있다', async () => {
    const first = await seedMember('가람');
    const second = await seedMember('나래');
    const third = await seedMember('다온');
    const held = await service.grant({ memberId: first.id, ...COUPON }, TODAY);

    await expect(service.grant({ memberId: second.id, ...COUPON }, TODAY)).rejects.toThrow('SC-001 쿠폰은 지금 가람 님이 가지고 있습니다.');

    await service.use((await seedAttendance(first.id, '2026-12-19')).id, held.id);
    const regranted = await service.grant({ memberId: second.id, ...COUPON, validFrom: '2026-12-19', validUntil: '2027-01-19' }, new Date('2026-12-19'));
    expect(regranted).toMatchObject({ name: '나래', couponNo: 'SC-001', usedDate: null });

    await expect(service.grant({ memberId: third.id, ...COUPON, validFrom: '2027-01-19' , validUntil: '2027-02-19' }, new Date('2027-01-19'))).rejects.toThrow(ConflictException);
    expect(
      await service.grant({ memberId: third.id, ...COUPON, validFrom: '2027-01-20', validUntil: '2027-02-20' }, new Date('2027-01-20')),
    ).toMatchObject({ name: '다온', couponNo: 'SC-001' });
  });

  it('다시 준 쿠폰은 앞사람의 사용을 취소할 수 없고, 고쳐서 남이 가진 번호로 바꿀 수도 없다', async () => {
    const first = await seedMember('가람');
    const second = await seedMember('나래');
    const used = await service.grant({ memberId: first.id, ...COUPON }, TODAY);
    const attendance = await seedAttendance(first.id, '2026-12-19');
    await service.use(attendance.id, used.id);
    await service.grant({ memberId: second.id, ...COUPON, validFrom: '2026-12-19' }, TODAY);
    const other = await service.grant({ memberId: first.id, ...COUPON, couponNo: 'SC-002' }, TODAY);

    await expect(service.cancelUse(attendance.id, used.id, TODAY)).rejects.toThrow('나래 님이 가지고');
    expect((await service.listOfMember(first.id)).find((w) => w.id === used.id)?.usedDate).toBe('2026-12-19');
    await expect(service.update(other.id, { ...COUPON, validFrom: '2026-12-13' }, TODAY)).rejects.toThrow('나래 님이 가지고');
    expect(await service.update(other.id, { ...COUPON, couponNo: 'SC-003' }, TODAY)).toMatchObject({ couponNo: 'SC-003' });
  });

  it('번호의 앞 글자가 종류와 맞지 않으면 거절하고, 번호 없이 주면 null 로 나온다', async () => {
    const member = await seedMember('가람');

    await expect(service.grant({ memberId: member.id, ...COUPON, couponNo: 'WT-001' }, TODAY)).rejects.toThrow('종류가 맞지 않습니다');
    await expect(service.grant({ memberId: member.id, ...COUPON, kind: 'FULL' }, TODAY)).rejects.toThrow('종류가 맞지 않습니다');
    expect((await service.grant({ memberId: member.id, ...COUPON, couponNo: null }, TODAY)).couponNo).toBeNull();
  });
});

describe('use · cancelUse', () => {
  it('사용 기간 안의 모임에서 쓰면 그날로 기록되고, 한 장을 두 번 쓸 수 없다', async () => {
    const member = await seedMember('가람');
    await service.issue({ ...DECEMBER, grants: [{ memberId: member.id, kind: 'FULL' }] });
    const first = await seedAttendance(member.id, '2026-12-01');
    const second = await seedAttendance(member.id, '2026-12-31');

    expect(await service.use(first.id)).toMatchObject({ usedDate: '2026-12-01', usedAttendanceId: first.id });
    expect(await service.use(first.id)).toMatchObject({ usedDate: '2026-12-01' }); // 더블탭
    await expect(service.use(second.id)).rejects.toThrow(ConflictException);
  });

  it('사용 기간 밖의 모임이나 면제권이 없는 사람은 거절한다', async () => {
    const member = await seedMember('가람');
    const other = await seedMember('나래');
    await service.issue({ ...DECEMBER, grants: [{ memberId: member.id, kind: 'ONE' }] });

    await expect(service.use((await seedAttendance(member.id, '2027-01-01')).id)).rejects.toThrow('쓸 수 있는 면제권이 없습니다.');
    await expect(service.use((await seedAttendance(member.id, '2026-11-30')).id)).rejects.toThrow(ConflictException);
    await expect(service.use((await seedAttendance(other.id, '2026-12-10')).id)).rejects.toThrow(ConflictException);
    await expect(service.use('none')).rejects.toThrow(NotFoundException);
  });

  it('사용을 취소하면 다시 쓸 수 있고, 출석이 지워져도 안 쓴 것으로 돌아간다', async () => {
    const member = await seedMember('가람');
    await service.issue({ ...DECEMBER, grants: [{ memberId: member.id, kind: 'ONE' }] });
    const first = await seedAttendance(member.id, '2026-12-05');
    await service.use(first.id);

    await service.cancelUse(first.id);
    await service.cancelUse(first.id); // 더블탭
    expect((await service.list(2026, 12))[0].usedDate).toBeNull();

    await service.use(first.id);
    await prisma.attendance.delete({ where: { id: first.id } }); // 체크인 취소
    expect((await service.list(2026, 12))[0]).toMatchObject({ usedDate: null, usedAttendanceId: null });
  });
});

describe('usableDays', () => {
  it('사용 기간 안에 그 사람이 나온 모임만 오래된 순으로 주고, 고른 날로 뒤늦게 사용을 기록할 수 있다', async () => {
    const member = await seedMember('가람');
    const other = await seedMember('나래');
    await service.issue({ ...DECEMBER, grants: [{ memberId: member.id, kind: 'ONE' }] });
    const [waiver] = await service.list(2026, 12);
    const late = await seedAttendance(member.id, '2026-12-20');
    const early = await seedAttendance(member.id, '2026-12-03');
    await seedAttendance(member.id, '2026-11-30'); // 기간 밖
    await seedAttendance(other.id, '2026-12-10'); // 다른 사람

    expect(await service.usableDays(waiver.id)).toEqual([
      { attendanceId: early.id, date: '2026-12-03', label: null },
      { attendanceId: late.id, date: '2026-12-20', label: null },
    ]);
    expect(await service.use(early.id)).toMatchObject({ id: waiver.id, usedDate: '2026-12-03' });
    await expect(service.usableDays('none')).rejects.toThrow(NotFoundException);
  });
});
