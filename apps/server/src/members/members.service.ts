import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  IMember,
  IMemberPage,
  IMemberSummary,
  MEMBER_PAGE_SIZE,
  MemberListFilter,
  MemberListSort,
  IMemberAlias,
  hasChoseong,
  matchesName,
  LiveTopic,
} from '@letscok/shared-types';
import { normalizeName } from '../common/utils/name.util';
import { toMemberResponse, toPublicMemberResponse } from '../common/mappers/entity.mappers';
import { toDateString, todayKst } from '../common/utils/date.util';
import { memberAttendanceStats } from '../common/utils/member-stats';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { CreateMemberDto } from './dto/create-member.dto';
import { MemberPageQueryDto } from './dto/member-page-query.dto';
import { UpdateMemberDto } from './dto/update-member.dto';

const STALE_GUEST_DAYS = 90; // 이 기간 미출석 게스트를 "오래 안 온" 정리 대상으로 본다

@Injectable()
export class MembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  async create(dto: CreateMemberDto): Promise<IMember> {
    // 게스트는 생년월일 없이 등록 (보내와도 무시하고 null 저장 — 게스트 정책)
    // 모임원도 모르면 비워 둘 수 있다 — 그땐 동명이인을 구분할 수 없어 같은 이름 자체를 막는다
    const birthDate = dto.isGuest || !dto.birthDate ? null : new Date(dto.birthDate);

    if (!dto.isGuest && !birthDate) await this.assertNameFree(dto.name);
    else await this.assertNoDuplicate(dto.name, birthDate);

    const member = await this.prisma.member.create({
      data: {
        name: dto.name,
        birthDate,
        grade: dto.grade,
        gender: dto.gender,
        isGuest: dto.isGuest,
        joinedAt: dto.isGuest ? null : dto.joinedAt ? new Date(dto.joinedAt) : todayKst(), // 모르면 등록한 날
        // 운영진 대리 등록이라 여기서 동의를 받을 수 없다 — 본인이 처음 체크인할 때 받아 기록한다
        consentedAt: null,
      },
    });
    this.realtime.notifyDataChanged(LiveTopic.MEMBERS);
    return toMemberResponse(member);
  }

  async search(name: string, full = false): Promise<IMember[]> {
    // 부분 일치 검색 — 목록에 생년월일·급수를 함께 내려 동명이인을 본인이 구분하게 한다
    // 초성("ㄱㅁㅅ")은 DB에서 비교할 수 없어 삭제 안 된 전원을 받아 거른다(소모임 규모)
    const members = hasChoseong(name)
      ? (await this.prisma.member.findMany({ where: { deletedAt: null } }))
          .filter((m) => matchesName(m.name, name))
          .slice(0, 20)
      : await this.prisma.member.findMany({
          where: { name: { contains: name }, deletedAt: null },
          take: 20, // 한 글자 검색 등 과다 결과 방지
        });
    // 최근 출석순 정렬 — 자주 오는 사람이 위로, 한 번 오고 만 게스트는 아래로 (게스트 일괄 숨김 대신 택한 해법)
    const stats = await memberAttendanceStats(this.prisma, { memberIds: members.map((m) => m.id) });
    const sorted = members.sort((a, b) => {
      const dateA = stats.get(a.id)?.lastDate.getTime() ?? 0;
      const dateB = stats.get(b.id)?.lastDate.getTime() ?? 0;
      if (dateA !== dateB) return dateB - dateA;
      return a.name.localeCompare(b.name, 'ko');
    });
    if (full) return sorted.map(toMemberResponse);
    // 누구나 부르는 검색 — 출생 연도는 결과에 같은 이름이 있을 때만(동명이인 구분), 아니면 이름·급수·성별만
    const nameCount = new Map<string, number>();
    for (const m of sorted) nameCount.set(m.name, (nameCount.get(m.name) ?? 0) + 1);
    return sorted.map((m) => {
      const pub = toPublicMemberResponse(m);
      // 역할도 뺀다 — 검색은 보드와 달리 출석하지 않은 사람까지 훑을 수 있다
      const { role: _role, ...rest } = pub;
      return nameCount.get(m.name)! > 1 ? rest : { ...rest, birthYear: null };
    });
  }

  // 명단 목록 (운영진 전용) — 삭제된 회원 포함(복구 지원), 출석 집계 동봉. 생일 캘린더가 전체를 쓴다
  async list(): Promise<IMemberSummary[]> {
    return this.summaries();
  }

  // 모임원 관리 목록 — 탭·검색에 맞는 100명 + 탭별 진짜 전체 인원(검색과 상관없이)
  async page(query: MemberPageQueryDto): Promise<IMemberPage> {
    const sort = query.sort ?? 'RECENT';
    const all = sortSummaries(await this.summaries(), sort);
    const filter = query.filter ?? 'ALL';
    const keyword = query.q?.trim() ?? '';
    const page = Number(query.page ?? 1);

    const counts: Record<MemberListFilter, number> = { ALL: 0, REGULAR: 0, GUEST: 0, DELETED: 0 };
    for (const member of all) {
      if (member.deletedAt) {
        counts.DELETED += 1;
        continue;
      }
      counts.ALL += 1;
      counts[member.isGuest ? 'GUEST' : 'REGULAR'] += 1;
    }

    const matched = all.filter((member) => {
      if (keyword && !matchesName(member.name, keyword)) return false;
      // 노쇼 많은 순은 노쇼한 사람을 따로 보려는 정렬 — 한 번도 없는 사람은 뺀다
      if (sort === 'NO_SHOW' && member.noShowCount === 0) return false;
      // 삭제 회원은 전용 탭에서만 — 평소 목록을 어지럽히지 않는다
      if (filter === 'DELETED') return member.deletedAt !== null;
      if (member.deletedAt) return false;
      if (filter === 'REGULAR') return !member.isGuest;
      if (filter === 'GUEST') return member.isGuest;
      return true;
    });
    const start = (page - 1) * MEMBER_PAGE_SIZE;
    return {
      items: matched.slice(start, start + MEMBER_PAGE_SIZE),
      total: matched.length,
      page,
      pageSize: MEMBER_PAGE_SIZE,
      counts,
    };
  }

  // 오래 안 온 게스트(90일 넘게 미출석, 또는 등록만 하고 한 번도 안 옴) — 정리 시트는 페이지와 상관없이 전부 필요
  async staleGuests(): Promise<IMemberSummary[]> {
    const limit = Date.now() - STALE_GUEST_DAYS * 24 * 60 * 60 * 1000;
    return (await this.summaries()).filter(
      (member) =>
        member.isGuest &&
        !member.deletedAt &&
        (!member.lastAttendedAt || new Date(member.lastAttendedAt).getTime() < limit),
    );
  }

  // 회원 + 출석 집계, 최근 출석순
  private async summaries(): Promise<IMemberSummary[]> {
    const [members, byMember, noShows] = await Promise.all([
      this.prisma.member.findMany(),
      memberAttendanceStats(this.prisma),
      this.prisma.noShow.groupBy({ by: ['memberId'], _count: { _all: true } }),
    ]);
    const noShowCounts = new Map(noShows.map((row) => [row.memberId, row._count._all]));

    return members
      .map((member) => {
        const stat = byMember.get(member.id);
        return {
          ...toMemberResponse(member),
          deletedAt: member.deletedAt?.toISOString() ?? null,
          lastAttendedAt: stat?.lastDate ? toDateString(stat.lastDate) : null,
          totalSessions: stat?.totalSessions ?? 0,
          totalGames: stat?.totalGames ?? 0,
          noShowCount: noShowCounts.get(member.id) ?? 0,
          createdAt: member.createdAt.toISOString(),
        };
      })
      .sort((a, b) => {
        // 최근 출석순 — 오래 안 온 사람이 아래로, 미출석은 맨 아래. 동률은 이름순
        const dateA = a.lastAttendedAt ?? '';
        const dateB = b.lastAttendedAt ?? '';
        if (dateA !== dateB) return dateB.localeCompare(dateA);
        return a.name.localeCompare(b.name, 'ko');
      });
  }

  // 정보 수정 — 이름·생년월일·급수·성별·역할·가입일 + 게스트→모임원 승격(isGuest:false + birthDate)
  async update(id: string, dto: UpdateMemberDto): Promise<IMember> {
    const member = await this.findActiveMemberOrThrow(id);

    // 승격 검증 — 게스트는 생년월일이 null이라 승격 시 반드시 함께 받는다 (동명이인 구분 복원)
    const promoting = member.isGuest && dto.isGuest === false;
    if (promoting && !dto.birthDate) {
      throw new ConflictException('게스트를 모임원으로 바꾸려면 생년월일이 필요합니다.');
    }
    // 게스트인 채로 생년월일만 넣는 건 게스트 정책(미수집) 위반이라 승격과 함께만 허용
    if (!promoting && member.isGuest && dto.birthDate) {
      throw new ConflictException(
        '게스트는 생년월일을 저장하지 않습니다. 모임원으로 바꿀 때 함께 입력해주세요.',
      );
    }
    // 역할은 모임원 전용 — 게스트에게 모임장·운영진을 달 수 없다
    if (dto.role && dto.role !== 'MEMBER' && member.isGuest && !promoting) {
      throw new ConflictException('게스트에게는 역할을 부여할 수 없습니다.');
    }

    // 이름·생년월일이 바뀌면 등록과 같은 중복 검사를 다시 — 기존 회원과 같은 (이름, 생년월일)이 되면 안 된다
    const nextName = dto.name ?? member.name;
    const nextBirth = dto.birthDate ? new Date(dto.birthDate) : member.birthDate;
    if (
      nextName !== member.name ||
      nextBirth?.getTime() !== member.birthDate?.getTime()
    ) {
      await this.assertNoDuplicate(nextName, nextBirth, member.id);
      // 생년월일 없는 모임원은 이름만으로 구분된다 — 같은 이름이 생기면 안 된다
      if (!member.isGuest && !promoting && !nextBirth) await this.assertNameFree(nextName, member.id);
    }

    const updated = await this.prisma.member.update({
      where: { id: member.id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.birthDate !== undefined && { birthDate: new Date(dto.birthDate) }),
        ...(dto.grade !== undefined && { grade: dto.grade }),
        ...(dto.gender !== undefined && { gender: dto.gender }),
        ...(dto.role !== undefined && { role: dto.role }),
        ...(dto.joinedAt !== undefined && { joinedAt: dto.joinedAt ? new Date(dto.joinedAt) : null }),
        // 게스트가 모임원이 되는 날을 가입일로 — 따로 넣었거나 이미 있으면 그대로
        ...(promoting && dto.joinedAt === undefined && !member.joinedAt && { joinedAt: todayKst() }),
        ...(promoting && { isGuest: false }),
      },
    });
    // 진행 중 모임에 출석 중이면 보드에도 즉시 반영 — 급수 배지가 이전 값으로 남지 않게
    // (급수는 게임 추천에도 쓰이므로 화면과 실제가 어긋나면 운영진이 헷갈린다)
    await this.broadcastIfInOpenSession(member.id);
    this.realtime.notifyDataChanged(LiveTopic.MEMBERS);
    return toMemberResponse(updated);
  }

  // 삭제(soft) — 진행 중 모임에 체크인된 사람은 차단: 보드에 유령이 남는다, 퇴장 처리가 먼저
  async remove(id: string): Promise<IMember> {
    const member = await this.findActiveMemberOrThrow(id);
    await this.assertNotInOpenSession(member.id);

    // 푸시 구독도 함께 정리 — 삭제된 사람에게 알림이 가면 안 된다 (복구 시엔 본인이 다시 켠다)
    const [, removed] = await this.prisma.$transaction([
      this.prisma.pushSubscription.deleteMany({ where: { memberId: member.id } }),
      this.prisma.member.update({
        where: { id: member.id },
        data: { deletedAt: new Date() },
      }),
    ]);
    this.realtime.notifyDataChanged(LiveTopic.MEMBERS);
    return toMemberResponse(removed);
  }

  // 복구 — 실수 삭제 대비. 삭제 사이 같은 (이름, 생년월일)이 새로 등록됐으면 중복이라 막는다
  async restore(id: string): Promise<IMember> {
    const member = await this.prisma.member.findUnique({ where: { id } });
    if (!member || !member.deletedAt) {
      throw new NotFoundException('삭제된 모임원이 아닙니다.');
    }
    await this.assertNoDuplicate(member.name, member.birthDate, member.id);

    const restored = await this.prisma.member.update({
      where: { id: member.id },
      data: { deletedAt: null },
    });
    this.realtime.notifyDataChanged(LiveTopic.MEMBERS);
    return toMemberResponse(restored);
  }

  // 익명화 삭제 — 본인의 개인정보 삭제 요청용 ("지체 없이 삭제" 약속 이행)
  // 이름·생년월일·성별을 지우고 출석·게임 행은 유지 — 통계·지난 기록이 깨지지 않는다. 복구 불가
  async anonymize(id: string): Promise<IMember> {
    const member = await this.prisma.member.findUnique({ where: { id } });
    if (!member) {
      throw new NotFoundException('등록되지 않은 모임원입니다.');
    }
    if (!member.deletedAt) {
      // 활성 회원이면 삭제와 같은 게이트 적용 (진행 중 모임 체크인 차단)
      await this.assertNotInOpenSession(member.id);
    }

    // 기기 주소(푸시 구독)도 본인을 가리키는 정보라 함께 지운다
    const [, , anonymized] = await this.prisma.$transaction([
      this.prisma.pushSubscription.deleteMany({ where: { memberId: member.id } }),
      this.prisma.memberAlias.deleteMany({ where: { memberId: member.id } }), // 소모임 표기도 본인을 가리키는 정보
      this.prisma.member.update({
        where: { id: member.id },
        data: {
          name: '탈퇴한 모임원',
          birthDate: null,
          gender: null,
          role: 'MEMBER',
          consentedAt: null,
          deletedAt: member.deletedAt ?? new Date(),
        },
      }),
    ]);
    this.realtime.notifyDataChanged(LiveTopic.MEMBERS);
    return toMemberResponse(anonymized);
  }

  // (이름, 생년월일) 중복 방지 — 등록·수정·복구가 같은 규칙을 공유한다
  // 게스트는 이름+null 매칭이라 같은 이름 게스트 재등록도 걸린다
  // 소모임 표기(AI 출석에서 기억한 "강민"·"콕콕이") — 모임원 수정 화면에서 보고 지우고 직접 추가
  async listAliases(id: string): Promise<IMemberAlias[]> {
    await this.findActiveMemberOrThrow(id);
    const rows = await this.prisma.memberAlias.findMany({ where: { memberId: id }, orderBy: { createdAt: 'asc' } });
    return rows.map((r) => ({ id: r.id, alias: r.alias, createdAt: r.createdAt.toISOString() }));
  }

  // 같은 표기가 다른 사람에게 있으면 409 — 직접 추가는 확인 절차가 없으니 남의 것을 조용히 빼앗지 않는다
  async addAlias(id: string, raw: string): Promise<IMemberAlias[]> {
    await this.findActiveMemberOrThrow(id);
    const alias = normalizeName(raw);
    if (!alias) throw new ConflictException('소모임 이름이 비어 있어요.');
    const existing = await this.prisma.memberAlias.findUnique({ where: { alias }, include: { member: true } });
    if (existing && existing.memberId !== id) {
      throw new ConflictException(`'${raw.trim()}'은(는) 이미 ${existing.member.name}님에게 연결돼 있어요.`);
    }
    if (!existing) await this.prisma.memberAlias.create({ data: { alias, memberId: id } });
    return this.listAliases(id);
  }

  async removeAlias(id: string, aliasId: string): Promise<IMemberAlias[]> {
    await this.prisma.memberAlias.deleteMany({ where: { id: aliasId, memberId: id } });
    return this.listAliases(id);
  }

  // 같은 이름의 사람이 하나라도 있으면(모임원·게스트, 삭제 제외) 막는다 — 생년월일 없이 등록할 때
  private async assertNameFree(name: string, excludeId?: string) {
    const same = await this.prisma.member.findFirst({
      where: { name, deletedAt: null, ...(excludeId && { id: { not: excludeId } }) },
    });
    if (same) {
      throw new ConflictException('같은 이름이 이미 있어요. 생년월일을 넣어 구분해 주세요.');
    }
  }

  private async assertNoDuplicate(
    name: string,
    birthDate: Date | null,
    excludeId?: string,
  ) {
    const duplicate = await this.prisma.member.findFirst({
      where: {
        name,
        birthDate,
        deletedAt: null,
        ...(excludeId && { id: { not: excludeId } }),
      },
    });
    if (duplicate) {
      throw new ConflictException(
        '이미 등록된 모임원입니다. 이름 검색으로 본인을 선택해주세요.',
      );
    }
  }

  // 회원 정보가 바뀐 사람이 진행 중 모임에 출석 중이면 스냅샷 재전파
  // 삭제·익명화는 체크인 중이면 애초에 막히므로(assertNotInOpenSession) 수정 경로만 필요하다
  // 동시에 연 모임에서 한쪽은 퇴장했어도 명단엔 남아 있으니 출석 행이 있는 모임 전부
  private async broadcastIfInOpenSession(memberId: string) {
    const rows = await this.prisma.attendance.findMany({
      where: { memberId, session: { status: 'OPEN' } },
      select: { sessionId: true },
    });
    for (const { sessionId } of rows) this.realtime.broadcastSnapshot(sessionId);
  }

  private async assertNotInOpenSession(memberId: string) {
    const active = await this.prisma.attendance.findFirst({
      where: {
        memberId,
        status: { not: 'LEFT' },
        session: { status: 'OPEN' },
      },
    });
    if (active) {
      throw new ConflictException(
        '진행 중인 모임에 출석한 모임원입니다. 퇴장 처리 후 삭제해주세요.',
      );
    }
  }

  private async findActiveMemberOrThrow(id: string) {
    const member = await this.prisma.member.findFirst({
      where: { id, deletedAt: null },
    });
    if (!member) {
      throw new NotFoundException('등록되지 않은 모임원입니다.');
    }
    return member;
  }
}

const GRADE_ORDER = ['A', 'B', 'C', 'D', 'E', 'F'];

// 역할 순서 — 어떤 정렬을 골라도 모임장이 맨 위, 다음 운영진(이름순), 나머지는 고른 정렬대로
const ROLE_RANK: Record<string, number> = { LEADER: 0, MANAGER: 1 };
const roleRank = (m: IMemberSummary) => ROLE_RANK[m.role] ?? 2;

// 모임원 관리 정렬 — summaries()는 이미 최근 출석순(RECENT). 나머지는 동률이면 이름순
function sortSummaries(list: IMemberSummary[], sort: MemberListSort): IMemberSummary[] {
  const byName = (a: IMemberSummary, b: IMemberSummary) => a.name.localeCompare(b.name, 'ko');
  const compare: Record<Exclude<MemberListSort, 'RECENT'>, (a: IMemberSummary, b: IMemberSummary) => number> = {
    NAME: byName,
    ATTENDANCE: (a, b) => b.totalSessions - a.totalSessions || b.totalGames - a.totalGames || byName(a, b),
    CREATED: (a, b) => b.createdAt.localeCompare(a.createdAt) || byName(a, b),
    GRADE: (a, b) => GRADE_ORDER.indexOf(a.grade) - GRADE_ORDER.indexOf(b.grade) || byName(a, b),
    NO_SHOW: (a, b) => b.noShowCount - a.noShowCount || byName(a, b),
  };
  const sorted = sort === 'RECENT' ? [...list] : [...list].sort(compare[sort]);
  // 노쇼 많은 순은 횟수가 기준이라 모임장·운영진을 위로 올리지 않는다
  if (sort === 'NO_SHOW') return sorted;
  // sort는 안정 정렬이라 같은 역할(나머지) 안에서는 위에서 고른 순서가 그대로 남는다
  return sorted.sort((a, b) => {
    const rank = roleRank(a) - roleRank(b);
    if (rank !== 0) return rank;
    return roleRank(a) === 1 ? byName(a, b) : 0;
  });
}
