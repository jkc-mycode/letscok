import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  IApiResponse,
  IHistoryMemberGame,
  IHistoryMemberSessionPage,
  IHistoryMemberStats,
  IHistoryMonthlyAttendance,
  IHistoryNoShow,
  IHistoryRankingEntry,
  IHistorySessionDetail,
  IHistorySessionListResponse,
} from '@letscok/shared-types';
import { AdminGuard } from '../common/guards/admin.guard';
import { AddNoShowDto } from './dto/add-no-show.dto';
import { HistoryService } from './history.service';

// 'YYYY-MM-DD' 를 모임 날짜(@db.Date)와 비교할 값으로 — 형식이 다르거나 없는 날짜(2월 30일)는 거절
function parseDay(value: string): Date {
  const date = new Date(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('날짜는 2026-11-05 형식으로 보내주세요.');
  }
  return date;
}

// 기간은 시작일과 끝일을 같이 보내야 한다 — 둘 다 없으면 기간 없음
function parseRange(from?: string, to?: string): { from: Date; to: Date } | undefined {
  if (!from && !to) return undefined;
  if (!from || !to) throw new BadRequestException('시작일과 끝일을 함께 보내주세요.');
  const range = { from: parseDay(from), to: parseDay(to) };
  if (range.from > range.to) throw new BadRequestException('시작일이 끝일보다 늦어요.');
  return range;
}

// 개월 수는 1~24 로 — 없거나 0 이면 기간 없음
const clampMonths = (months?: number) => (months ? Math.min(24, Math.max(1, months)) : undefined);

// 히스토리/전적은 운영진 전용 (공개 범위 결정 2026-07-09)
@Controller('history')
@UseGuards(AdminGuard)
export class HistoryController {
  constructor(private readonly historyService: HistoryService) {}

  @Get('sessions')
  async listSessions(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ): Promise<IApiResponse<IHistorySessionListResponse>> {
    return {
      success: true,
      // 음수·과대 값 방어 — 페이지네이션 파라미터는 신뢰하지 않는다
      data: await this.historyService.listSessions(
        Math.max(1, page),
        Math.min(50, Math.max(1, limit)),
      ),
    };
  }

  // 참여 랭킹 — months 생략 시 전체 누적, 지정 시 최근 N개월만
  // from·to(YYYY-MM-DD, 양 끝 포함)를 같이 보내면 그 기간만 집계하고 months 는 무시한다
  @Get('ranking')
  async getRanking(
    @Query('months', new ParseIntPipe({ optional: true })) months?: number,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ): Promise<IApiResponse<IHistoryRankingEntry[]>> {
    return {
      success: true,
      data: await this.historyService.getRanking(clampMonths(months), parseRange(from, to)),
    };
  }

  // 모임이 있던 날짜 목록 — 랭킹 기간 달력의 점 표시용
  @Get('session-dates')
  async listSessionDates(): Promise<IApiResponse<string[]>> {
    return { success: true, data: await this.historyService.listSessionDates() };
  }

  // 한 달 출석표 — 이달의 출석 공지용. month 는 2026-11 형식
  @Get('monthly-attendance')
  async getMonthlyAttendance(@Query('month') month?: string): Promise<IApiResponse<IHistoryMonthlyAttendance>> {
    const [, year, monthNo] = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month ?? '') ?? [];
    if (!year) throw new BadRequestException('달은 2026-11 형식으로 보내주세요.');
    return { success: true, data: await this.historyService.getMonthlyAttendance(Number(year), Number(monthNo)) };
  }

  @Get('sessions/:id')
  async getSessionDetail(
    @Param('id') id: string,
  ): Promise<IApiResponse<IHistorySessionDetail>> {
    return { success: true, data: await this.historyService.getSessionDetail(id) };
  }

  // 노쇼 — 끝난 모임에 운영진이 직접 적고 지운다
  @Post('sessions/:id/no-shows')
  async addNoShow(@Param('id') id: string, @Body() dto: AddNoShowDto): Promise<IApiResponse<IHistoryNoShow>> {
    return { success: true, data: await this.historyService.addNoShow(id, dto.memberId) };
  }

  @Delete('no-shows/:noShowId')
  async removeNoShow(@Param('noShowId') noShowId: string): Promise<IApiResponse<null>> {
    await this.historyService.removeNoShow(noShowId);
    return { success: true, data: null };
  }

  // 개인 전적 — months·from·to 는 랭킹과 같다. 주면 그 기간의 기록만 센다
  @Get('members/:id')
  async getMemberStats(
    @Param('id') id: string,
    @Query('months', new ParseIntPipe({ optional: true })) months?: number,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ): Promise<IApiResponse<IHistoryMemberStats>> {
    return { success: true, data: await this.historyService.getMemberStats(id, clampMonths(months), parseRange(from, to)) };
  }

  // 개인 출석 이력 — 전체를 최신순으로 쪽 단위(무한 스크롤)
  @Get('members/:id/sessions')
  async getMemberSessions(
    @Param('id') id: string,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
  ): Promise<IApiResponse<IHistoryMemberSessionPage>> {
    return {
      success: true,
      data: await this.historyService.getMemberSessions(
        id,
        Math.max(1, page),
        Math.min(50, Math.max(1, limit)),
      ),
    };
  }

  // 개인 출석 이력의 한 날짜 — 그날 이 사람이 뛴 게임과 팀원·상대
  @Get('members/:id/sessions/:sessionId/games')
  async getMemberSessionGames(
    @Param('id') id: string,
    @Param('sessionId') sessionId: string,
  ): Promise<IApiResponse<IHistoryMemberGame[]>> {
    return { success: true, data: await this.historyService.getMemberSessionGames(id, sessionId) };
  }
}
