import {
  IAddGamePlayerDto,
  IAssignGameDto,
  IFillCourtsDto,
  ICreateDraftGameDto,
  ICreateGameDto,
  IReorderGamesDto,
  IReopenGameDto,
  IMoveGameSlotDto,
  IReplaceGamePlayerDto,
  IReplaceGamePlayersDto,
  RecommendationCategory,
} from '@letscok/shared-types';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

// 조합 생성 요청 — 정확히 4명(중복은 서비스에서 별도 검증). 회원 id가 아니라 출석 id
export class CreateGameDto implements ICreateGameDto {
  @IsArray()
  @ArrayMinSize(4, { message: '게임은 4명으로 구성해야 합니다.' })
  @ArrayMaxSize(4, { message: '게임은 4명으로 구성해야 합니다.' })
  @IsString({ each: true })
  attendanceIds: [string, string, string, string];
}

// 추천 종목 필터 쿼리 — 생략 시 ALL(기존 동작, 하위 호환)
export class RecommendGamesQueryDto {
  @IsOptional()
  @IsEnum(RecommendationCategory, { message: '올바르지 않은 종목입니다.' })
  category?: RecommendationCategory;

  // 꼭 넣을 출석 id들, 쉼표로 구분 — AI 명령에서 이름을 고른 뒤 다시 추천받을 때(최대 4명은 서비스가 검사)
  @IsOptional()
  @IsString({ message: '올바르지 않은 지정 인원입니다.' })
  fixed?: string;

  // [다시 추천]을 누른 횟수 — 후보가 끝나면 서비스가 처음으로 돌린다
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '올바르지 않은 추천 순서입니다.' })
  @Min(0, { message: '올바르지 않은 추천 순서입니다.' })
  page?: number;
}

// 코트 배정 요청 — 대기 조합을 올릴 코트 id
export class AssignGameDto implements IAssignGameDto {
  @IsString({ message: '배정할 코트를 선택해주세요.' })
  courtId: string;

  @IsOptional()
  @IsISO8601()
  pressedAt?: string;
}

export class FillCourtsDto implements IFillCourtsDto {
  @IsOptional()
  @IsISO8601()
  pressedAt?: string;
}

// 종료 되돌리기 — 코트를 안 주면 원래 코트로
export class ReopenGameDto implements IReopenGameDto {
  @IsOptional()
  @IsString({ message: '되돌릴 코트를 선택해주세요.' })
  courtId?: string;
}

// 빈칸 있는 조합 시작 — 첫 사람의 출석 id
export class CreateDraftGameDto implements ICreateDraftGameDto {
  @IsString({ message: '모임원을 선택해주세요.' })
  attendanceId: string;
}

// 대기 조합 빈칸에 넣을 사람의 출석 id
export class AddGamePlayerDto implements IAddGamePlayerDto {
  @IsString({ message: '모임원을 선택해주세요.' })
  attendanceId: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  slot?: number;
}

export class MoveGameSlotDto implements IMoveGameSlotDto {
  @IsString({ message: '옮길 사람을 선택해주세요.' })
  attendanceId: string;

  @IsInt()
  @Min(0)
  @Max(3)
  slot: number;
}

// 대기 조합 전체 순서 — 지금 대기 중인 조합 id 전부를 새 순서대로(빠지거나 남는 게 있으면 서비스가 409)
export class ReorderGamesDto implements IReorderGamesDto {
  @IsArray()
  @ArrayMinSize(1, { message: '바꿀 조합이 없습니다.' })
  @ArrayUnique({ message: '같은 조합이 중복되었습니다.' })
  @IsString({ each: true })
  gameIds: string[];
}

// 선수 교체 요청 — 나가는 사람/들어오는 사람 출석 id 한 쌍
export class ReplaceGamePlayerDto implements IReplaceGamePlayerDto {
  @IsString({ message: '빠질 모임원을 선택해주세요.' })
  outAttendanceId: string;

  @IsString({ message: '들어올 모임원을 선택해주세요.' })
  inAttendanceId: string;
}

// 여러 명 교체 — 한 게임은 4명이라 최대 4쌍
export class ReplaceGamePlayersDto implements IReplaceGamePlayersDto {
  @IsArray()
  @ArrayMinSize(1, { message: '교체할 모임원을 선택해주세요.' })
  @ArrayMaxSize(4, { message: '한 게임에서 4명까지 교체할 수 있습니다.' })
  @ValidateNested({ each: true })
  @Type(() => ReplaceGamePlayerDto)
  replacements: ReplaceGamePlayerDto[];
}
