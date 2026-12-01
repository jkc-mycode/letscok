import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { SentryModule } from '@sentry/nestjs/setup';
import { AiCheckInModule } from './ai-check-in/ai-check-in.module';
import { AiCommandModule } from './ai-command/ai-command.module';
import { AttendancesModule } from './attendances/attendances.module';
import { AuthController } from './auth/auth.controller';
import { AppExceptionFilter } from './common/filters/app-exception.filter';
import { CourtsModule } from './courts/courts.module';
import { GamesModule } from './games/games.module';
import { HealthController } from './health/health.controller';
import { HistoryModule } from './history/history.module';
import { MembersModule } from './members/members.module';
import { MemosModule } from './memos/memos.module';
import { PrismaModule } from './prisma/prisma.module';
import { PushModule } from './push/push.module';
import { RealtimeModule } from './realtime/realtime.module';
import { SessionsModule } from './sessions/sessions.module';
import { SettlementModule } from './settlement/settlement.module';
import { EntryFeesModule } from './entry-fees/entry-fees.module';
import { TournamentsModule } from './tournaments/tournaments.module';
import { WaiversModule } from './waivers/waivers.module';

@Module({
  imports: [
    SentryModule.forRoot(), // 에러 수집 — 초기화 자체는 src/instrument.ts (DSN 없으면 비활성)
    // .env를 읽어 process.env에 채우는 담당 (Prisma CLI 쪽은 prisma.config.ts의 dotenv가 별도 담당)
    // isGlobal: 모든 모듈에서 ConfigModule 재import 없이 ConfigService 주입 가능
    ConfigModule.forRoot({ isGlobal: true }),
    // 전역 rate limit: IP당 분당 60회 — 정상 사용(보드 조작·체크인)엔 안 걸리는 수준
    // 민감 엔드포인트는 @Throttle로 개별 강화 (회원 등록 10/분, 패스코드 검증 5/분)
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }]),
    PrismaModule,
    RealtimeModule,
    PushModule,
    MembersModule,
    SessionsModule,
    AttendancesModule,
    CourtsModule,
    GamesModule,
    HistoryModule,
    MemosModule,
    AiCheckInModule,
    AiCommandModule,
    SettlementModule,
    EntryFeesModule,
    TournamentsModule,
    WaiversModule,
  ],
  controllers: [HealthController, AuthController],
  providers: [
    // 예상 밖 예외(500대)만 Sentry로 보고 — HttpException(우리의 4xx 정상 흐름)은 미전송. 고유 제약 위반은 409로
    { provide: APP_FILTER, useClass: AppExceptionFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard }, // 모든 HTTP 요청에 rate limit 적용
  ],
})
export class AppModule {}
