import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { IApiResponse, ISessionWaiver, IShuttleWaiver, IWaiverUsableDay } from '@letscok/shared-types';
import { AdminGuard } from '../common/guards/admin.guard';
import { IssueWaiversDto } from './dto/issue-waivers.dto';
import { WaiversService } from './waivers.service';

// 콕 면제권 — 누가 받았고 썼는지는 운영진만 본다
@Controller()
@UseGuards(AdminGuard)
export class WaiversController {
  constructor(private readonly waiversService: WaiversService) {}

  // 사용 기간이 그 달에 시작하는 면제권 목록. month 는 2026-12 형식
  @Get('waivers')
  async list(@Query('month') month?: string): Promise<IApiResponse<IShuttleWaiver[]>> {
    const [, year, monthNo] = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month ?? '') ?? [];
    if (!year) throw new BadRequestException('달은 2026-12 형식으로 보내주세요.');
    return { success: true, data: await this.waiversService.list(Number(year), Number(monthNo)) };
  }

  @Post('waivers/issue')
  async issue(@Body() dto: IssueWaiversDto): Promise<IApiResponse<IShuttleWaiver[]>> {
    return { success: true, data: await this.waiversService.issue(dto) };
  }

  // 현황 팝업에서 뒤늦게 사용을 기록할 때 고를 날짜들
  @Get('waivers/:id/usable-days')
  async usableDays(@Param('id') id: string): Promise<IApiResponse<IWaiverUsableDay[]>> {
    return { success: true, data: await this.waiversService.usableDays(id) };
  }

  // 관제판 — 이 모임 출석자 중 면제권을 쓸 수 있는 사람과 오늘 쓴 사람
  @Get('sessions/:sessionId/waivers')
  async forSession(@Param('sessionId') sessionId: string): Promise<IApiResponse<ISessionWaiver[]>> {
    return { success: true, data: await this.waiversService.forSession(sessionId) };
  }

  // 관제판 콕 확인 자리에서 — 그 사람이 지금 쓸 수 있는 면제권을 그날 출석에 쓴다
  @Post('attendances/:id/waiver')
  async use(@Param('id') id: string): Promise<IApiResponse<IShuttleWaiver>> {
    return { success: true, data: await this.waiversService.use(id) };
  }

  @Delete('attendances/:id/waiver')
  async cancelUse(@Param('id') id: string): Promise<IApiResponse<null>> {
    await this.waiversService.cancelUse(id);
    return { success: true, data: null };
  }
}
