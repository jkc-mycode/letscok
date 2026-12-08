import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { IApiResponse, ISessionWaiver, IShuttleWaiver, IWaiverUsableDay } from '@letscok/shared-types';
import { AdminGuard } from '../common/guards/admin.guard';
import { GrantWaiverDto, IssueWaiversDto, SaveWaiverDto } from './dto/issue-waivers.dto';
import { WaiversService } from './waivers.service';

// 콕 면제권 — 누가 받았고 썼는지는 운영진만 본다
@Controller()
@UseGuards(AdminGuard)
export class WaiversController {
  constructor(private readonly waiversService: WaiversService) {}

  // 사용 기간이 그 달에 걸치는 면제권 목록. month 는 2026-12 형식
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

  // 이달 생일자에게 생일 면제권 주기 — 자동 지급 전의 달이나 뒤늦게 등록한 생일자용. 그달 생일 면제권 전부를 돌려준다
  @Post('waivers/birthdays')
  async issueBirthdays(): Promise<IApiResponse<IShuttleWaiver[]>> {
    return { success: true, data: await this.waiversService.issueBirthdayWaivers() };
  }

  // 한 장 직접 주기(대회 상품 등)와 고치기·지우기
  @Post('waivers')
  async grant(@Body() dto: GrantWaiverDto): Promise<IApiResponse<IShuttleWaiver>> {
    return { success: true, data: await this.waiversService.grant(dto) };
  }

  @Patch('waivers/:id')
  async update(@Param('id') id: string, @Body() dto: SaveWaiverDto): Promise<IApiResponse<IShuttleWaiver>> {
    return { success: true, data: await this.waiversService.update(id, dto) };
  }

  @Delete('waivers/:id')
  async remove(@Param('id') id: string): Promise<IApiResponse<null>> {
    await this.waiversService.remove(id);
    return { success: true, data: null };
  }

  // 모임원 상세 — 그 사람이 받은 면제권 전부
  @Get('members/:memberId/waivers')
  async listOfMember(@Param('memberId') memberId: string): Promise<IApiResponse<IShuttleWaiver[]>> {
    return { success: true, data: await this.waiversService.listOfMember(memberId) };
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

  // 관제판 콕 확인 자리에서 — 고른 면제권(waiverId)을 그날 출석에 쓴다. 여러 장이면 한 장씩 부른다
  @Post('attendances/:id/waiver')
  async use(@Param('id') id: string, @Query('waiverId') waiverId?: string): Promise<IApiResponse<IShuttleWaiver>> {
    return { success: true, data: await this.waiversService.use(id, waiverId || undefined) };
  }

  @Delete('attendances/:id/waiver')
  async cancelUse(@Param('id') id: string, @Query('waiverId') waiverId?: string): Promise<IApiResponse<null>> {
    await this.waiversService.cancelUse(id, waiverId || undefined);
    return { success: true, data: null };
  }
}
