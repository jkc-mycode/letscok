import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  IGrantShuttleWaiverDto,
  IIssueShuttleWaiversDto,
  ISaveShuttleWaiverDto,
  ISessionWaiver,
  IShuttleWaiver,
  IWaiverUsableDay,
  ShuttleWaiverKind,
  ShuttleWaiverReason,
  WAIVER_COUPON_PREFIX,
} from '@letscok/shared-types';
import { Prisma } from '../generated/prisma/client';
import { toDateString, todayKst } from '../common/utils/date.util';
import { lockKey } from '../common/utils/lock.util';
import { nameTagsOf } from '../common/utils/member-stats';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';

// 'YYYY-MM-DD' 를 날짜로 — 없는 날짜(2월 30일)는 거절
function parseDay(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('날짜를 확인해주세요.');
  }
  return date;
}

// 생일 면제권을 달마다 저절로 주기 시작하는 달 — 그 전(인원 정리 전)에는 운영진이 버튼으로 직접 준다
const BIRTHDAY_AUTO_FROM = new Date(Date.UTC(2027, 1, 1));

// 콕 면제권 — 이달의 출석 공지에서 발급하거나 운영진이 직접 주고, 생일 면제권은 달마다 저절로 생긴다. 관제판 콕 확인 자리에서 쓴다. 전부 운영진 전용
@Injectable()
export class WaiversService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  // 사용 기간이 그 달에 하루라도 걸치는 면제권 — 달을 넘겨 쓰는 면제권은 걸친 달마다 나온다
  async list(year: number, month: number): Promise<IShuttleWaiver[]> {
    await this.ensureBirthdayWaivers();
    return this.find({ validFrom: { lte: new Date(Date.UTC(year, month, 0)) }, validUntil: { gte: new Date(Date.UTC(year, month - 1, 1)) } });
  }

  // 한 사람이 받은 면제권 전부 — 최근 것부터
  async listOfMember(memberId: string): Promise<IShuttleWaiver[]> {
    await this.ensureBirthdayWaivers();
    return (await this.find({ memberId })).reverse();
  }

  // 한 장 직접 주기 — 대회 상품처럼 공지 명단 밖에서 주는 경우
  async grant(dto: IGrantShuttleWaiverDto, today: Date = todayKst()): Promise<IShuttleWaiver> {
    const period = this.periodOf(dto);
    const couponNo = this.couponOf(dto);
    const member = await this.prisma.member.findFirst({ where: { id: dto.memberId, deletedAt: null } });
    if (!member) throw new NotFoundException('모임원을 찾을 수 없습니다.');
    await this.assertNoTwin(dto.memberId, dto.reason, period.validFrom, couponNo);
    const created = await this.prisma.$transaction(async (tx) => {
      await this.assertCouponFree(tx, couponNo, today);
      return tx.shuttleWaiver.create({ data: { memberId: dto.memberId, kind: dto.kind, reason: dto.reason, couponNo, ...period } });
    });
    await this.notifyOpenSessions();
    return this.one(created.id);
  }

  // 고치기 — 이미 쓴 면제권은 쓴 날이 새 기간 안에 있어야 한다(쓴 기록이 기간 밖에 남으면 안 된다)
  async update(id: string, dto: ISaveShuttleWaiverDto, today: Date = todayKst()): Promise<IShuttleWaiver> {
    const period = this.periodOf(dto);
    const couponNo = this.couponOf(dto);
    const waiver = await this.prisma.shuttleWaiver.findUnique({ where: { id }, include: { usedAttendance: { include: { session: true } } } });
    if (!waiver) throw new NotFoundException('면제권을 찾을 수 없습니다.');
    const usedDay = waiver.usedAttendance?.session.date;
    if (usedDay && (usedDay < period.validFrom || usedDay > period.validUntil)) {
      throw new BadRequestException(`이미 쓴 날(${toDateString(usedDay)})이 사용 기간 안에 있어야 합니다.`);
    }
    await this.assertNoTwin(waiver.memberId, dto.reason, period.validFrom, couponNo, id);
    await this.prisma.$transaction(async (tx) => {
      // 이미 쓴 면제권은 지난 기록이라 그 번호를 지금 누가 가지고 있든 상관없다
      if (!waiver.usedAttendanceId) await this.assertCouponFree(tx, couponNo, today, id);
      await tx.shuttleWaiver.update({ where: { id }, data: { kind: dto.kind, reason: dto.reason, couponNo, ...period } });
    });
    await this.notifyOpenSessions();
    return this.one(id);
  }

  // 지우기 — 쓴 면제권을 지우면 그날 사용 기록도 함께 사라진다(화면이 한 번 더 확인받는다)
  async remove(id: string): Promise<void> {
    const { count } = await this.prisma.shuttleWaiver.deleteMany({ where: { id } });
    if (count === 0) throw new NotFoundException('면제권을 찾을 수 없습니다.');
    await this.notifyOpenSessions();
  }

  // 생일 면제권 자동 지급 — 그달에 면제권을 처음 읽을 때 지급한다(서버가 쉬는 동안에는 1일 0시에 맞춘 작업이 돌지 않는다)
  // 그달 생일 면제권이 한 장이라도 있으면 이미 지급한 달로 본다 — 운영진이 지운 것을 되살리지 않는다(뒤늦게 등록한 생일자는 직접 준다)
  async ensureBirthdayWaivers(today: Date = todayKst()): Promise<void> {
    const validFrom = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    if (validFrom < BIRTHDAY_AUTO_FROM) return;
    if (await this.prisma.shuttleWaiver.count({ where: { reason: ShuttleWaiverReason.BIRTHDAY, validFrom } })) return;
    await this.issueBirthdayWaivers(today);
  }

  // 생일 면제권 지급 — 그달이 생일인 모임원(게스트 제외)에게 그달 한 달 동안 쓰는 하루 면제를 준다. 이미 받은 사람은 그대로 둔다
  // 지급하면서 지난달까지의 생일 면제권 중 안 쓴 것을 지운다. 쓴 것은 그날의 사용 기록이라 남긴다
  // 자동 지급 전의 달이나 뒤늦게 등록한 생일자에게는 현황 팝업의 버튼으로 이것을 직접 부른다
  async issueBirthdayWaivers(today: Date = todayKst()): Promise<IShuttleWaiver[]> {
    const [year, month] = [today.getUTCFullYear(), today.getUTCMonth()];
    const validFrom = new Date(Date.UTC(year, month, 1));
    const reason = ShuttleWaiverReason.BIRTHDAY;
    await this.prisma.shuttleWaiver.deleteMany({ where: { reason, usedAttendanceId: null, validUntil: { lt: validFrom } } });
    const members = await this.prisma.member.findMany({
      where: { deletedAt: null, isGuest: false, birthDate: { not: null } },
      select: { id: true, birthDate: true },
    });
    const validUntil = new Date(Date.UTC(year, month + 1, 0));
    const { count } = await this.prisma.shuttleWaiver.createMany({
      data: members
        .filter((member) => member.birthDate?.getUTCMonth() === month)
        .map((member) => ({ memberId: member.id, kind: ShuttleWaiverKind.FULL, reason, validFrom, validUntil })),
      skipDuplicates: true, // 두 화면이 동시에 눌러도 한 장만 생긴다
    });
    if (count > 0) await this.notifyOpenSessions();
    return this.find({ reason, validFrom });
  }

  // 이달의 출석 발급 — 같은 기간으로 다시 보내면 명단을 이번 것으로 맞춘다(공지 명단을 고쳐 다시 누르는 경우)
  // 대회·생일처럼 다른 이유로 받은 면제권은 기간이 같아도 건드리지 않는다
  // 이미 쓴 면제권은 명단에서 빠져도 지우지 않고 종류도 바꾸지 않는다 — 쓴 기록이 사라지면 안 된다
  async issue(dto: IIssueShuttleWaiversDto): Promise<IShuttleWaiver[]> {
    const { validFrom, validUntil } = this.periodOf(dto);
    const memberIds = dto.grants.map((grant) => grant.memberId);
    if (new Set(memberIds).size !== memberIds.length) throw new BadRequestException('같은 사람이 두 번 들어 있습니다.');
    const found = await this.prisma.member.count({ where: { id: { in: memberIds }, deletedAt: null } });
    if (found !== memberIds.length) throw new NotFoundException('명단에 없는 모임원이 있습니다.');

    const scope = { reason: ShuttleWaiverReason.ATTENDANCE, validFrom };
    await this.prisma.$transaction(async (tx) => {
      await tx.shuttleWaiver.deleteMany({ where: { ...scope, usedAttendanceId: null, memberId: { notIn: memberIds } } });
      const existing = await tx.shuttleWaiver.findMany({ where: { ...scope, memberId: { in: memberIds } } });
      const byMember = new Map(existing.map((waiver) => [waiver.memberId, waiver]));
      await tx.shuttleWaiver.createMany({
        data: dto.grants.filter((grant) => !byMember.has(grant.memberId)).map((grant) => ({ ...grant, ...scope, validUntil })),
      });
      for (const grant of dto.grants) {
        const waiver = byMember.get(grant.memberId);
        if (waiver && !waiver.usedAttendanceId) {
          await tx.shuttleWaiver.update({ where: { id: waiver.id }, data: { kind: grant.kind, validUntil } });
        }
      }
    });
    return this.find(scope);
  }

  // 관제판용 — 이 모임 출석자가 오늘 쓸 수 있는 면제권과 오늘 쓴 면제권 전부(한 사람이 여러 장이면 장마다 한 줄). 없는 사람은 결과에 없다
  async forSession(sessionId: string): Promise<ISessionWaiver[]> {
    await this.ensureBirthdayWaivers();
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      include: { attendances: { select: { id: true, memberId: true } } },
    });
    if (!session) throw new NotFoundException('모임을 찾을 수 없습니다.');
    const attendanceOf = new Map(session.attendances.map((attendance) => [attendance.memberId, attendance.id]));
    const waivers = await this.prisma.shuttleWaiver.findMany({
      where: {
        memberId: { in: [...attendanceOf.keys()] },
        OR: [
          { usedAttendanceId: { in: [...attendanceOf.values()] } },
          { usedAttendanceId: null, validFrom: { lte: session.date }, validUntil: { gte: session.date } },
        ],
      },
      orderBy: [{ validUntil: 'asc' }, { createdAt: 'asc' }], // 먼저 끝나는 것부터 — 화면이 이 순서로 보여 준다
    });
    return waivers.map((waiver) => {
      const attendanceId = attendanceOf.get(waiver.memberId) as string;
      return {
        attendanceId,
        waiverId: waiver.id,
        kind: waiver.kind,
        reason: waiver.reason,
        couponNo: waiver.couponNo || null,
        used: waiver.usedAttendanceId === attendanceId,
      };
    });
  }

  // 사용 — 그날 출석에 묶는다. 모임 날짜가 사용 기간 안이고 아직 안 쓴 면제권이어야 한다
  // waiverId 가 있으면 그 한 장을 쓴다(한 출석에 여러 장을 쓸 수 있다). 없으면 먼저 끝나는 한 장 — 옛 화면이 보내는 방식
  async use(attendanceId: string, waiverId?: string): Promise<IShuttleWaiver> {
    const attendance = await this.prisma.attendance.findUnique({ where: { id: attendanceId }, include: { session: true, usedWaivers: true } });
    if (!attendance) throw new NotFoundException('출석 정보를 찾을 수 없습니다.');
    // 더블탭 — 이미 이 출석에 쓴 것이면 그대로 돌려준다
    const already = waiverId ? attendance.usedWaivers.find((waiver) => waiver.id === waiverId) : attendance.usedWaivers[0];
    if (already) return this.one(already.id);
    const day = attendance.session.date;
    const waiver = await this.prisma.shuttleWaiver.findFirst({
      where: { id: waiverId, memberId: attendance.memberId, usedAttendanceId: null, validFrom: { lte: day }, validUntil: { gte: day } },
      orderBy: { validUntil: 'asc' }, // 기간이 겹치면 먼저 끝나는 것부터
    });
    if (!waiver) throw new ConflictException('쓸 수 있는 면제권이 없습니다.');
    // 두 기기가 같은 면제권을 다른 출석에 동시에 쓰지 못하게 "아직 안 쓴 것"일 때만 바꾼다
    const { count } = await this.prisma.shuttleWaiver.updateMany({
      where: { id: waiver.id, usedAttendanceId: null },
      data: { usedAttendanceId: attendanceId },
    });
    if (count === 0) throw new ConflictException('방금 다른 기기에서 사용 처리했습니다.');
    this.realtime.notifyWaiversChanged(attendance.sessionId);
    return this.one(waiver.id);
  }

  // 사용 취소 — 잘못 누른 경우. waiverId 가 있으면 그 한 장만, 없으면 이 출석에 쓴 것 전부. 쓴 면제권이 없으면 그대로 끝낸다(더블탭 안전)
  // 쿠폰은 쓴 뒤 다른 사람에게 다시 주었을 수 있다 — 그러면 취소할 수 없다(한 번호를 두 사람이 가지게 된다)
  async cancelUse(attendanceId: string, waiverId?: string, today: Date = todayKst()): Promise<void> {
    const attendance = await this.prisma.attendance.findUnique({ where: { id: attendanceId } });
    if (!attendance) throw new NotFoundException('출석 정보를 찾을 수 없습니다.');
    const where = { id: waiverId, usedAttendanceId: attendanceId };
    const count = await this.prisma.$transaction(async (tx) => {
      const coupons = await tx.shuttleWaiver.findMany({ where: { ...where, couponNo: { not: '' } } });
      for (const waiver of coupons) await this.assertCouponFree(tx, waiver.couponNo, today, waiver.id);
      return (await tx.shuttleWaiver.updateMany({ where, data: { usedAttendanceId: null } })).count;
    });
    if (count > 0) this.realtime.notifyWaiversChanged(attendance.sessionId);
  }

  // 이 면제권을 쓴 날로 고를 수 있는 출석 — 사용 기간 안에 그 사람이 나온 모임, 오래된 순
  async usableDays(waiverId: string): Promise<IWaiverUsableDay[]> {
    const waiver = await this.prisma.shuttleWaiver.findUnique({ where: { id: waiverId } });
    if (!waiver) throw new NotFoundException('면제권을 찾을 수 없습니다.');
    const attendances = await this.prisma.attendance.findMany({
      where: { memberId: waiver.memberId, session: { date: { gte: waiver.validFrom, lte: waiver.validUntil } } },
      include: { session: true },
      orderBy: [{ session: { date: 'asc' } }, { session: { openedAt: 'asc' } }],
    });
    return attendances.map((attendance) => ({
      attendanceId: attendance.id,
      date: toDateString(attendance.session.date),
      label: attendance.session.label,
    }));
  }

  private periodOf(dto: { validFrom: string; validUntil: string }): { validFrom: Date; validUntil: Date } {
    const validFrom = parseDay(dto.validFrom);
    const validUntil = parseDay(dto.validUntil);
    if (validFrom > validUntil) throw new BadRequestException('사용 기간의 첫날이 끝날보다 늦어요.');
    return { validFrom, validUntil };
  }

  // 쿠폰 번호 — 없으면 빈 문자열. 번호의 앞 글자는 종류와 맞아야 한다(SC 는 1개 면제, WT 는 대기 면제)
  private couponOf(dto: ISaveShuttleWaiverDto): string {
    if (!dto.couponNo) return '';
    const prefix = WAIVER_COUPON_PREFIX[dto.kind];
    if (!prefix || !dto.couponNo.startsWith(`${prefix}-`)) throw new BadRequestException('쿠폰 번호와 면제권 종류가 맞지 않습니다.');
    return dto.couponNo;
  }

  // 실물 쿠폰은 한 장이라 한 번호는 한 번에 한 사람만 가진다 — 쓴 것과 기간이 지난 것은 돌려받은 쿠폰으로 보고 다시 줄 수 있다
  // 같은 번호를 동시에 두 사람에게 주지 못하게 번호로 줄을 세운 뒤 검사한다
  private async assertCouponFree(tx: Prisma.TransactionClient, couponNo: string, today: Date, exceptId?: string): Promise<void> {
    if (!couponNo) return;
    await lockKey(tx, `waiver-coupon:${couponNo}`);
    const holder = await tx.shuttleWaiver.findFirst({
      where: { couponNo, usedAttendanceId: null, validUntil: { gte: today }, id: { not: exceptId } },
      include: { member: true },
    });
    if (holder) throw new ConflictException(`${couponNo} 쿠폰은 지금 ${holder.member.name} 님이 가지고 있습니다.`);
  }

  // 같은 사람이 같은 이유와 시작일로 두 장을 갖지 못한다(쿠폰은 번호가 다르면 된다) — DB 제약에 걸리기 전에 알아들을 말로 거절
  private async assertNoTwin(memberId: string, reason: ShuttleWaiverReason, validFrom: Date, couponNo: string, exceptId?: string): Promise<void> {
    const twin = await this.prisma.shuttleWaiver.findFirst({ where: { memberId, reason, validFrom, couponNo, id: { not: exceptId } } });
    if (twin) throw new ConflictException('같은 이유와 시작일로 받은 면제권이 이미 있습니다.');
  }

  // 직접 주거나 고치거나 지우면 열린 모임의 관제판이 면제권을 다시 읽게 한다
  private async notifyOpenSessions(): Promise<void> {
    const sessions = await this.prisma.session.findMany({ where: { status: 'OPEN' }, select: { id: true } });
    for (const session of sessions) this.realtime.notifyWaiversChanged(session.id);
  }

  private async one(id: string): Promise<IShuttleWaiver> {
    const [waiver] = await this.find({ id });
    return waiver;
  }

  private async find(where: object): Promise<IShuttleWaiver[]> {
    const [waivers, members] = await Promise.all([
      this.prisma.shuttleWaiver.findMany({
        where,
        include: { member: true, usedAttendance: { include: { session: true } } },
        orderBy: [{ validFrom: 'asc' }, { member: { name: 'asc' } }],
      }),
      this.prisma.member.findMany({ where: { deletedAt: null }, select: { id: true, name: true, birthDate: true, createdAt: true } }),
    ]);
    const tags = nameTagsOf(members);
    return waivers.map((waiver) => ({
      id: waiver.id,
      memberId: waiver.memberId,
      name: waiver.member.name,
      sameNameTag: tags.get(waiver.memberId) ?? null,
      kind: waiver.kind,
      reason: waiver.reason,
      validFrom: toDateString(waiver.validFrom),
      validUntil: toDateString(waiver.validUntil),
      usedDate: waiver.usedAttendance ? toDateString(waiver.usedAttendance.session.date) : null,
      usedAttendanceId: waiver.usedAttendanceId,
      couponNo: waiver.couponNo || null,
    }));
  }
}
