import { IIssueShuttleWaiversDto, ShuttleWaiverKind } from '@letscok/shared-types';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsString, Matches, ValidateNested } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class WaiverGrantDto {
  @IsString()
  memberId: string;

  @IsEnum(ShuttleWaiverKind, { message: '면제권 종류를 확인해주세요.' })
  kind: ShuttleWaiverKind;
}

// 면제권 발급 — 사용 기간과 받을 사람 명단
export class IssueWaiversDto implements IIssueShuttleWaiversDto {
  @Matches(DAY, { message: '날짜는 2026-12-01 형식으로 보내주세요.' })
  validFrom: string;

  @Matches(DAY, { message: '날짜는 2026-12-01 형식으로 보내주세요.' })
  validUntil: string;

  @IsArray()
  @ArrayMaxSize(100, { message: '한 번에 100명까지 발급할 수 있습니다.' })
  @ValidateNested({ each: true })
  @Type(() => WaiverGrantDto)
  grants: WaiverGrantDto[];
}
