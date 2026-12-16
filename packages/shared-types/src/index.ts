// 렛츠콕 공유 타입 — 서버(Prisma enum)와 웹이 동일한 값을 참조한다

// ===== Enums =====

export const Grade = {
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
  E: 'E',
  F: 'F',
} as const;
export type Grade = (typeof Grade)[keyof typeof Grade];

// 복식 종목 구성용 성별 — null(미지정)은 추천 시 와일드카드로 처리
export const Gender = {
  MALE: 'MALE',
  FEMALE: 'FEMALE',
} as const;
export type Gender = (typeof Gender)[keyof typeof Gender];

// 모임 내 역할 — 표시·명단 관리용 구분. 인증 권한은 단일 패스코드 그대로(별도 권한 단계 없음)
export const MemberRole = {
  LEADER: 'LEADER', // 모임장
  MANAGER: 'MANAGER', // 운영진
  MEMBER: 'MEMBER', // 모임원
} as const;
export type MemberRole = (typeof MemberRole)[keyof typeof MemberRole];

// 콕 면제권 종류 — 이달의 출석 공지에서 발급
export const ShuttleWaiverKind = {
  FULL: 'FULL', // 그날 콕 전부 면제(MVP)
  ONE: 'ONE', // 콕 1개 면제(다회 출석자)
  WAIT: 'WAIT', // 소모임 참석 대기 1회 면제 — 실물 쿠폰(WT)으로만 준다
} as const;
export type ShuttleWaiverKind = (typeof ShuttleWaiverKind)[keyof typeof ShuttleWaiverKind];

// 실물 쿠폰 번호의 앞 글자 — 쿠폰 번호는 "SC-004" 꼴이고 종류와 앞 글자가 맞아야 한다. 하루 면제는 쿠폰이 없다
export const WAIVER_COUPON_PREFIX: Partial<Record<ShuttleWaiverKind, string>> = { ONE: 'SC', WAIT: 'WT' };
export const WAIVER_COUPON_NO_MAX = 999;

// 면제권을 받은 이유 — 이유가 다르면 같은 기간에 여러 장을 가질 수 있다
export const ShuttleWaiverReason = {
  ATTENDANCE: 'ATTENDANCE', // 이달의 출석 공지(MVP·다회 출석자)
  TOURNAMENT: 'TOURNAMENT', // 자체 대회 상품
  BIRTHDAY: 'BIRTHDAY', // 생일
  ETC: 'ETC', // 그 밖에 운영진이 직접 준 것
} as const;
export type ShuttleWaiverReason = (typeof ShuttleWaiverReason)[keyof typeof ShuttleWaiverReason];

export const SessionStatus = {
  OPEN: 'OPEN',
  CLOSED: 'CLOSED',
} as const;
export type SessionStatus = (typeof SessionStatus)[keyof typeof SessionStatus];

export const CourtStatus = {
  IDLE: 'IDLE',
  IN_GAME: 'IN_GAME',
} as const;
export type CourtStatus = (typeof CourtStatus)[keyof typeof CourtStatus];

export const AttendanceStatus = {
  CHECKED_IN: 'CHECKED_IN', // 미배정 대기
  MATCHED: 'MATCHED', // 4인 조합에 포함되어 코트 대기
  PLAYING: 'PLAYING', // 게임 중
  RESTING: 'RESTING', // 잠깐 휴식 — 조합 대상에서 제외, 복귀 시 대기시간 리셋
  LEFT: 'LEFT', // 퇴장 (재입장 시 CHECKED_IN 복귀)
} as const;
export type AttendanceStatus = (typeof AttendanceStatus)[keyof typeof AttendanceStatus];

export const GameStatus = {
  QUEUED: 'QUEUED', // 대기 조합 (코트 미배정)
  PLAYING: 'PLAYING',
  FINISHED: 'FINISHED',
  CANCELED: 'CANCELED', // 조합 해체
} as const;
export type GameStatus = (typeof GameStatus)[keyof typeof GameStatus];

// 동명이인 꼬리표(회원 id → "97"·"①") — 이름이 똑같은 사람이 둘 이상일 때만 생긴다
// 같은 이름끼리 출생 연도가 겹치지 않으면 연도 두 자리, 겹치거나 없으면 order 가 빠른 순 번호(보드는 체크인 순, 기록 화면은 등록 순)
const SAME_NAME_ORDINALS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];
export function sameNameTags(
  people: { id: string; name: string; birthYear: number | null; order: string }[],
): Map<string, string> {
  const groups = new Map<string, typeof people>();
  for (const person of people) {
    const group = groups.get(person.name) ?? [];
    group.push(person);
    groups.set(person.name, group);
  }
  const tags = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const years = group.map((person) => person.birthYear);
    const rest = group
      .filter((person) => {
        const year = person.birthYear;
        if (year === null || years.filter((y) => y === year).length > 1) return true;
        tags.set(person.id, String(year).slice(2));
        return false;
      })
      .sort((a, b) => a.order.localeCompare(b.order));
    rest.forEach((person, i) => tags.set(person.id, SAME_NAME_ORDINALS[i] ?? `${i + 1}`));
  }
  return tags;
}

// ===== Entities =====

export interface IMember {
  id: string;
  name: string;
  birthDate: string | null; // YYYY-MM-DD — 운영진 응답에만 실린다. 공개 응답(이름 검색·보드)과 게스트·모름은 null
  birthYear: number | null; // 출생 연도 — 동명이인 구분용("97년생"). 공개 응답(이름 검색·보드)엔 같은 이름이 있을 때만, 생년월일이 없으면 null
  grade: Grade;
  gender: Gender | null; // null = 미지정 (도입 전 기존 회원)
  isGuest: boolean;
  // 아래 세 값은 운영진 응답에만 다 실린다. 공개 이름 검색엔 셋 다 없고, 보드(현황)엔 role만 있다(관제판 왕관·정렬)
  role?: MemberRole; // 모임장/운영진/모임원 — 게스트는 항상 MEMBER
  joinedAt: string | null; // YYYY-MM-DD — 소모임 가입일(표시용). 모르면 null
  consented?: boolean; // 개인정보 동의 이력 — 공개 응답엔 없다. 체크인은 서버가 동의가 필요하면 403(CONSENT_REQUIRED)으로 알린다
  createdAt?: string;
}

// 명단 관리 목록 행 — 회원 정보 + 출석 집계 (관제판 [모임원 관리] 전용, AdminGuard 뒤)
export interface IMemberSummary extends IMember {
  role: MemberRole; // 운영진 응답이라 늘 실린다
  deletedAt: string | null; // 삭제된 회원도 목록에 실어 복구를 지원한다
  lastAttendedAt: string | null; // 마지막 출석 세션 날짜 (YYYY-MM-DD) — 없으면 미출석
  totalSessions: number;
  totalGames: number;
  noShowCount: number; // 운영진이 적은 노쇼 횟수
  createdAt: string; // 등록 시각(ISO) — 최근 등록순 정렬
}

// 모임원 관리 목록 — 탭(전체·모임원·게스트·삭제됨) + 이름 검색 + 100명씩 페이지
export type MemberListFilter = 'ALL' | 'REGULAR' | 'GUEST' | 'DELETED';
// 정렬 — 최근 출석(기본)·이름·출석 많은 순·최근 등록·급수(A→F)·노쇼 많은 순(노쇼가 있는 사람만 보인다)
export type MemberListSort = 'RECENT' | 'NAME' | 'ATTENDANCE' | 'CREATED' | 'GRADE' | 'NO_SHOW';
export const MEMBER_PAGE_SIZE = 100;

export interface IMemberPage {
  items: IMemberSummary[]; // 이 페이지의 최대 100명 — 최근 출석순(미출석은 맨 아래), 동률은 이름순
  total: number; // 지금 탭·검색에 맞는 전체 인원(페이지 수 계산용)
  page: number; // 1부터
  pageSize: number;
  counts: Record<MemberListFilter, number>; // 탭별 진짜 전체 인원 — 검색과 상관없이
}

// 회원 정보 수정 — 모든 필드 선택적(보낸 것만 반영). isGuest는 false만 허용(게스트→모임원 승격 전용)
export interface IUpdateMemberDto {
  name?: string;
  birthDate?: string; // YYYY-MM-DD
  grade?: Grade;
  gender?: Gender;
  role?: MemberRole;
  isGuest?: boolean;
  joinedAt?: string | null; // YYYY-MM-DD, null이면 지운다
}

export interface ISession {
  id: string;
  date: string; // YYYY-MM-DD
  status: SessionStatus;
  label: string | null; // 동시에 여는 모임 이름(여복·남복 등). 하나만 열 땐 보통 null
  openedAt: string;
  closedAt: string | null;
}

// 모임 시작 — 같은 날 종료한 모임이 있으면 기본은 그 모임을 다시 연다(실수 종료 복구).
// fresh: true면 같은 날이어도 새 모임으로 시작(장소·모임원이 다른 두 번째 모임)
// label: 다른 모임이 열려 있을 때 같이 열려면 필수(열린 모임끼리 겹치면 안 됨). 이때는 재개하지 않고 늘 새 모임
// resumeId: 오늘 끝낸 모임 중 고른 것을 다시 연다 — 다른 모임이 열려 있어도 된다(이름은 label 또는 그 모임 이름)
export interface IOpenSessionDto {
  fresh?: boolean;
  label?: string;
  resumeId?: string;
}

// 모임 이름 바꾸기 (운영진 전용) — 빈 문자열이면 이름을 지운다
export interface IUpdateSessionLabelDto {
  label: string;
}

// 지금 열려 있는 모임 — 화면 위쪽 모임 전환에 쓴다(먼저 연 순서)
export interface IOpenSessionBrief {
  id: string;
  label: string | null;
}

// 오늘 종료한 모임 하나 — 고르는 창에서 어느 모임을 되살릴지 보여 준다
export interface IClosedTodaySession {
  session: ISession;
  attendeeCount: number; // 그 모임에 출석했던 인원 (고르는 창 안내용)
}

// 오늘 종료한 모임 목록 (운영진 전용) — 비어 있지 않으면 관제판이 [이어서 하기]/[새 모임] 고르는 창을 띄운다
export interface IClosedTodayResponse {
  sessions: IClosedTodaySession[]; // 늦게 끝난 순
  sessionCountToday: number; // 오늘 모임 수 — 새로 시작하면 이 다음 번째가 된다
}

export interface ICourt {
  id: string;
  sessionId: string;
  courtNo: number; // 체육관 실제 코트 번호
  status: CourtStatus;
  isShared: boolean; // 다른 모임과 번갈아 쓰는 공유 코트 여부
  ourTurn: boolean; // 공유 코트의 현재 차례 (비공유 코트는 항상 true)
}

export interface IAttendance {
  id: string;
  sessionId: string;
  memberId: string;
  status: AttendanceStatus;
  checkedInAt: string;
  waitingSince: string; // 대기 시작 시각 (게임 종료·재입장·콕 확인 시 갱신)
  gamesPlayed: number; // 오늘 완료한 게임 수
  leftAt: string | null;
  shuttleConfirmedAt: string | null; // 콕 제출 확인 시각 — null이면 게임 배정 불가
  partnerAttendanceId: string | null; // 대회 연습 파트너(그날만) — 게임 추천이 같은 게임에 넣는 쪽으로 가점
  member?: IMember;
}

// 대회 연습 파트너 지정 — 두 사람의 출석 id
export interface ISetPartnerDto {
  attendanceIds: string[];
}

export interface IGame {
  id: string;
  sessionId: string;
  courtId: string | null; // QUEUED 상태에서는 null
  status: GameStatus;
  queuedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  queueOrder: number | null; // 대기 조합 정렬 순서
  players?: IGamePlayer[];
}

export interface IGamePlayer {
  id: string;
  gameId: string;
  attendanceId: string;
  slot: number; // 자리 0~3 — 0·1이 한 팀, 2·3이 상대(응답은 자리 순으로 정렬돼 온다)
  attendance?: IAttendance;
}

// ===== DTOs =====

// 운영진 로그인 응답 — token=null이면 서버에 토큰 비밀값이 없어 패스코드 헤더 방식으로 계속
export interface IAdminTokenResponse {
  token: string | null;
  expiresAt: string | null; // ISO
  deviceToken: string | null; // 신뢰 기기 표시 — 로그아웃해도 남겨 두고 로그인할 때 보낸다
}

export interface ICreateMemberDto {
  name: string;
  birthDate?: string; // YYYY-MM-DD — 생략 가능(모르면 비워 두고 나중에 채움, 게스트는 늘 null). 비우면 같은 이름이 있을 때 409
  grade: Grade;
  gender: Gender; // 신규 등록은 필수 (남/여)
  isGuest: boolean;
  joinedAt?: string; // YYYY-MM-DD 소모임 가입일 — 모임원만, 생략하면 등록한 날(게스트는 늘 null)
}

export interface ICheckInDto {
  memberId: string;
  code?: string; // 체크인 코드(공지 작성월일 4자리) — 세션에 코드가 있으면 서버가 대조, 불일치·누락 시 거부
  consent?: boolean; // 동의 이력이 없는 회원(운영진 대리 등록)의 첫 체크인에만 필요
  // 대리 체크인 — 이 폰에 연결된 사람(폰 주인) id. x-member-token에 그 사람의 확인 값을 싣는다
  // 대신 출석만 시키고 동의는 기록하지 않는다(동의는 본인이 자기 폰에서)
  byMemberId?: string;
}

// 본인 확인 값 받기 — 입장 코드가 맞아야 준다. 휴식/복귀·알림 등록 때 x-member-token 헤더로 싣는다
export interface IIssueMemberTokenDto {
  memberId: string;
  code?: string; // 체크인과 같은 코드 — 코드 없는 레거시 세션이면 생략
}

export interface IMemberTokenResponse {
  token: string;
}

// 운영진 수동 체크인 — 코드 대조 없음(AdminGuard 뒤). 사전 등록·현장 대리 등 예외 상황용
export interface IManualCheckInDto {
  memberId: string;
}

// 관제판 운영 메모 (운영진 전용 — 이름·건강 정보가 적히므로 공개 응답엔 절대 미포함)
// 세션 무관 전역: 모임 종료에도 유지, 삭제 = 완료 처리
export interface IAdminMemo {
  id: string;
  content: string;
  createdAt: string;
}

export interface ICreateMemoDto {
  content: string;
}

// 진행 중 세션의 체크인 코드 (운영진 전용 조회 — 관제판 표시·변경용). 공개 스냅샷엔 절대 미포함
export interface ICheckInCodeResponse {
  code: string | null;
}

// 코드 변경 (운영진 전용) — 영문 대문자·숫자 4~8자. 변경값은 다음 모임에 승계된다
export interface IUpdateCheckInCodeDto {
  code: string;
}

export interface ICreateCourtDto {
  courtNo: number;
}

// 공유 코트 설정 — 다른 모임과 번갈아 쓰는 코트 지정/해제 (해제 시 차례도 우리로 리셋)
export interface IUpdateCourtSharedDto {
  isShared: boolean;
}

// 공유 코트 차례 변경 — 상대 게임이 끝나면 운영진이 우리 차례로 되돌린다 (멱등하게 값 지정)
export interface IUpdateCourtTurnDto {
  ourTurn: boolean;
}

export interface ICreateGameDto {
  attendanceIds: [string, string, string, string]; // 정확히 4명
}

export interface IAssignGameDto {
  courtId: string;
  pressedAt?: string; // 운영진이 누른 시각(ISO) — 화면이 먼저 돌린 타이머와 게임 시작 시각을 맞춘다
}

// 빈 코트 채우기 요청
export interface IFillCourtsDto {
  pressedAt?: string;
}

// 종료 되돌리기 — 코트를 안 주면 원래 코트로(종료 직후 알림), 주면 그 빈 코트로(게임 기록 길게 누르기)
export interface IReopenGameDto {
  courtId?: string;
}

// 빈칸 있는 조합(1~3명) — 관제판에서 사람을 한 명씩 끌어다 놓아 짠다. 4명이 차면 일반 조합
// 모임원 앱·코트 배정·빈 코트 채우기는 4명 다 찬 조합만 다룬다
export const GAME_SIZE = 4;

// 새 조합 자리에 첫 사람을 놓기
export interface ICreateDraftGameDto {
  attendanceId: string;
}

// 대기 조합의 빈칸에 한 명 넣기
// 게임 안 자리 옮기기 — slot에 다른 사람이 있으면 서로 맞바꾸고, 비어 있으면 그 자리로 옮긴다(팀 바꾸기)
export interface IMoveGameSlotDto {
  attendanceId: string;
  slot: number; // 0~3 — 0·1 한 팀, 2·3 상대
}

export interface IAddGamePlayerDto {
  attendanceId: string;
  slot?: number; // 넣을 자리 0~3 — 비었으면 그 자리, 아니면(또는 생략) 첫 빈자리
}

// 대기 조합 전체 순서를 한 번에 — 끌어서 놓은 최종 순서(지금 대기 중인 조합 전부)
export interface IReorderGamesDto {
  gameIds: string[];
}

// 선수 교체 (게임 중·대기 조합 공용) — 부상·급한 일로 한 명만 바꿀 때
export interface IReplaceGamePlayerDto {
  outAttendanceId: string; // 빠지는 사람 (이 게임의 플레이어)
  inAttendanceId: string; // 들어오는 사람
}

// 여러 명 교체 — 전부 되거나 전부 안 된다(일부만 바뀌지 않게). 들어온 사람은 짝인 나간 사람의 자리를 잇는다
export interface IReplaceGamePlayersDto {
  replacements: IReplaceGamePlayerDto[];
}

// ===== 게임 추천 (GET /sessions/:id/game-recommendations) =====

// 후보 성격 — 클라이언트가 한국어 라벨로 표시 (공정성/새 조합)
// 추천 종목 필터 — 모달 탭과 1:1. ALL이 기본(성별 무관 최적, 미지정 포함)
export const RecommendationCategory = {
  ALL: 'ALL', // 제한 없음 — 기존 동작 (미지정 포함, 표준 복식 소프트 선호)
  MENS: 'MENS', // 남복 4:0
  WOMENS: 'WOMENS', // 여복 0:4
  MIXED: 'MIXED', // 혼복 2:2 (3:1은 탭 없이 운영진이 직접 짠다)
} as const;
export type RecommendationCategory =
  (typeof RecommendationCategory)[keyof typeof RecommendationCategory];

export const RecommendationKind = {
  FAIRNESS: 'FAIRNESS', // 가장 오래 기다린 사람 우선
  FRESH: 'FRESH', // 오늘 안 만난 사람 위주
} as const;
export type RecommendationKind =
  (typeof RecommendationKind)[keyof typeof RecommendationKind];

export interface IRecommendedPlayer {
  attendanceId: string;
  memberId: string;
  name: string;
  grade: Grade;
  gender: Gender | null; // 모달 마커 표시용
  isGuest: boolean;
  role: MemberRole; // 왕관 표시용
  gamesPlayed: number;
  waitingMinutes: number; // 요청 시점 기준 대기 분
  borrowedFrom: 'QUEUED' | 'PLAYING' | null; // null = 미배정 대기에서 선발, 그 외 = 차용 인원
  pinned: boolean; // 운영진이 "이 사람은 꼭 넣어"로 지정한 인원 (AI 명령·고정 추천)
}

export interface IGameRecommendation {
  kind: RecommendationKind;
  players: IRecommendedPlayer[]; // 4명
  repeatPairCount: number; // 4명 중 오늘 이미 같은 게임을 뛴 쌍의 수 (참고 표시용)
  genderLabel: string; // 성별 구성 라벨 (남복/여복/혼복/혼성 N:N/성별 미정 포함)
}

// ===== 히스토리/전적 (GET /history/*, 운영진 전용) =====

// 지난 모임 목록의 한 줄 — 생년월일 등 이 화면에 불필요한 개인정보는 어디에도 안 내려간다
export interface IHistorySessionSummary {
  id: string;
  date: string; // YYYY-MM-DD
  part: number | null; // 같은 날 모임이 둘 이상이면 시작 순서(1부·2부), 하나뿐이면 null
  label: string | null; // 동시에 연 모임 이름(여복·남복) — 있으면 화면은 'N부' 대신 이름을 쓴다
  attendeeCount: number;
  finishedGameCount: number; // FINISHED만 집계 (CANCELED 제외)
}

export interface IHistorySessionListResponse {
  sessions: IHistorySessionSummary[];
  total: number; // 페이지네이션용 전체 CLOSED 세션 수
  page: number;
  limit: number;
}

export interface IHistoryAttendee {
  memberId: string;
  name: string;
  grade: Grade;
  gender: Gender | null;
  isGuest: boolean;
  gamesPlayed: number; // 그날 뛴 게임 수
}

export interface IHistoryGamePlayer {
  name: string;
  grade: Grade; // 동명이인 구분용
}

export interface IHistoryGame {
  id: string;
  courtNo: number | null; // 해제(soft-delete)된 코트여도 번호는 표시
  startedAt: string | null;
  endedAt: string | null;
  players: IHistoryGamePlayer[]; // 4인
  lineup: { attendanceId: string; slot: number }[]; // 관제판 게임 기록에서 되돌릴 때 누르자마자 그 코트에 보여 주려고(운영진 전용 응답)
}

// 노쇼 한 건 — 참석을 누르고 연락 없이 안 온 사람. 운영진이 끝난 모임에 직접 적는다
export interface IHistoryNoShow {
  id: string;
  memberId: string;
  name: string;
  grade: Grade;
  gender: Gender | null;
  isGuest: boolean;
}

export interface IAddNoShowDto {
  memberId: string;
}

export interface IHistorySessionDetail {
  session: IHistorySessionSummary;
  attendees: IHistoryAttendee[]; // 그날 많이 뛴 순
  games: IHistoryGame[]; // 시작 시각 순
  noShows: IHistoryNoShow[]; // 이름순
}

export interface IHistoryPartner {
  memberId: string;
  name: string;
  role: MemberRole;
  sameNameTag: string | null;
  gamesTogether: number; // 같은 게임(FINISHED)에서 함께 뛴 횟수
}

export interface IHistoryMemberStats {
  memberId: string;
  name: string;
  grade: Grade;
  gender: Gender | null;
  isGuest: boolean;
  role: MemberRole;
  sameNameTag: string | null;
  totalSessions: number; // 총 출석 (콕 확인한 날 수 — 같은 날 두 모임은 하루 1회)
  totalGames: number; // 총 게임 수 (세션별 gamesPlayed 합)
  lastAttendedDate: string | null; // 최근 출석일
  topPartners: IHistoryPartner[]; // 함께 뛴 top 5
  noShows: { sessionId: string; date: string; part: number | null; label: string | null }[]; // 노쇼한 모임, 최신순 — 기간을 골라 조회하면 그 기간만
  recentSessions: { sessionId: string; date: string; part: number | null; label: string | null; gamesPlayed: number }[]; // 최근 모임 10개의 게임 수 — 기간을 골라 조회하면 그 기간의 모임 전부
}

// 개인 출석 이력 한 쪽 — [모임원 관리]에서 무한 스크롤로 전체 출석을 최신순으로 본다
export interface IHistoryMemberSessionPage {
  items: { sessionId: string; date: string; part: number | null; label: string | null; gamesPlayed: number }[]; // part·label은 IHistorySessionSummary와 같음
  total: number; // 전체 출석 수(더 불러올지 판단용)
  noShows: { sessionId: string; date: string; part: number | null; label: string | null }[]; // 노쇼한 모임 전부, 최신순 — 몇 건 안 돼 쪽마다 통째로 준다
  page: number;
  limit: number;
}

// 개인 출석 이력에서 날짜를 펼치면 — 그날 이 사람이 뛴 게임(완료)을 시작 순으로
export interface IHistoryMemberGame {
  id: string;
  courtNo: number | null;
  startedAt: string | null;
  endedAt: string | null;
  teamsKnown: boolean; // false = 자리(팀) 도입 전 게임 — partners에 함께 뛴 3명 전부, opponents는 빈 배열
  partners: IHistoryGamePlayer[]; // 같은 팀(보통 1명)
  opponents: IHistoryGamePlayer[];
}

// 참여 랭킹 한 줄 — 승패가 아니라 참여(출석·게임 수) 기준. 0회 멤버도 포함(멤버 색인 겸용)
// 날짜 기간(from·to)을 골라 조회하면 그 기간에 안 나온 사람은 빠진다
export interface IHistoryRankingEntry {
  memberId: string;
  name: string;
  grade: Grade;
  gender: Gender | null;
  isGuest: boolean;
  role: MemberRole; // 모임장·운영진 왕관용
  sameNameTag: string | null; // 동명이인 꼬리표("97"·"①") — 명단에 같은 이름이 없으면 null
  totalSessions: number; // 출석 수 (months 지정 시 기간 내)
  totalGames: number; // gamesPlayed 합 (동일 기간 기준)
  lastAttendedDate: string | null; // 기간 내 최근 출석일
}

// 한 달 출석표 — 이달의 출석 공지를 만들 때 쓴다. 모임을 골라 빼고 셀 수 있게 사람별로 출석한 모임을 그대로 준다
export interface IHistoryMonthlyAttendance {
  sessions: { id: string; date: string; part: number | null; label: string | null }[]; // 콕 확인한 출석이 있는 모임, 오래된 순
  // 그 달에 한 번이라도 나온 사람. role 은 공지에서 모임장·운영진을 빼는 데 쓴다
  members: {
    memberId: string;
    name: string;
    isGuest: boolean;
    role: MemberRole;
    sameNameTag: string | null;
    sessionIds: string[];
  }[];
}

// 면제권을 쓴 날로 고를 수 있는 출석 — 관제판에서 기록을 놓쳤거나 잘못 취소했을 때 현황 팝업에서 고른다
export interface IWaiverUsableDay {
  attendanceId: string;
  date: string; // YYYY-MM-DD
  label: string | null; // 모임 이름표(여복·남복 등)
}

// 콕 면제권 한 장 — 운영진 전용 응답. 한 사람은 같은 이유로 한 사용 기간에 한 장
export interface IShuttleWaiver {
  id: string;
  memberId: string;
  name: string;
  sameNameTag: string | null;
  kind: ShuttleWaiverKind;
  reason: ShuttleWaiverReason;
  validFrom: string; // YYYY-MM-DD
  validUntil: string; // YYYY-MM-DD, 그날 포함
  usedDate: string | null; // 쓴 모임 날짜 — 안 썼으면 null
  usedAttendanceId: string | null;
  couponNo: string | null; // 실물 쿠폰 번호("SC-004") — 쿠폰 없이 준 것은 null
}

// 관제판용 — 이 모임에 출석한 사람 중 오늘 쓸 수 있는(또는 오늘 쓴) 면제권. 현황(스냅샷)은 누구나 받으므로 따로 운영진만 읽는다
// 한 사람이 여러 장을 가지면 장마다 한 줄씩 온다
export interface ISessionWaiver {
  attendanceId: string;
  waiverId?: string; // 여러 장 중 어느 것인지 — 서버가 옛 버전이면 없다(그때는 서버가 고른 한 장)
  kind: ShuttleWaiverKind;
  reason?: ShuttleWaiverReason;
  couponNo?: string | null; // 실물 쿠폰 번호 — 받을 때 실물과 맞춰 본다
  used: boolean; // 이 출석에 썼나
}

// 이달의 출석 면제권 발급 — 사용 기간과 받을 사람 명단. 같은 기간으로 다시 보내면 명단을 이것으로 맞춘다(이미 쓴 면제권과 다른 이유로 받은 면제권은 그대로 둔다)
export interface IIssueShuttleWaiversDto {
  validFrom: string;
  validUntil: string;
  grants: { memberId: string; kind: ShuttleWaiverKind }[];
}

// 면제권 한 장의 내용 — 운영진이 직접 주거나 고칠 때
export interface ISaveShuttleWaiverDto {
  kind: ShuttleWaiverKind;
  reason: ShuttleWaiverReason;
  validFrom: string;
  validUntil: string;
  couponNo?: string | null; // 실물 쿠폰으로 줄 때만 — 안 쓰고 기간도 안 지난 같은 번호가 있으면 거절된다
}

export interface IGrantShuttleWaiverDto extends ISaveShuttleWaiverDto {
  memberId: string;
}

// ===== 실시간 세션 스냅샷 (GET /sessions/current, 재연결 시 재조회) =====

export interface ISessionSnapshot {
  session: ISession;
  openSessions: IOpenSessionBrief[]; // 이 모임을 포함한 열린 모임 전부 — 둘 이상이면 화면이 전환 칩을 보여 준다
  courts: ICourt[];
  attendances: IAttendance[];
  games: IGame[]; // QUEUED + PLAYING (오늘 FINISHED 포함 여부는 쿼리 옵션)
}

// 빈 코트 채우기 결과 — 가능한 것만 배정하고, 못 넣은 조합은 이유와 함께 돌려준다
export interface IFillCourtsResult {
  assigned: { gameId: string; courtNo: number; names: string[] }[];
  skipped: { gameId: string; reason: string }[]; // 예: "김OO 게임 중"
}

// ===== 웹 푸시 (/push/*) =====

// 서버 비활성(VAPID 키 없음)이면 null — 웹은 구독 UI를 숨긴다
export interface IPushPublicKey {
  publicKey: string | null;
}

// 구독 등록 — 브라우저 PushSubscription을 평평하게 펼쳐 보낸다
// (중첩 객체는 ValidationPipe whitelist가 검증 데코레이터 없는 필드를 조용히 지우므로 피한다)
export interface ISubscribePushDto {
  memberId: string;
  endpoint: string;
  p256dh: string; // subscription.toJSON().keys.p256dh
  auth: string; // subscription.toJSON().keys.auth
}

// 구독 해지 — endpoint 자체가 추측 불가능한 값이라 이것으로 소유를 증명한다
export interface IUnsubscribePushDto {
  endpoint: string;
}

// 운영진 호출·다시 알림 결과 — devices가 0이면 알림을 등록하지 않은 사람(직접 불러야 함)
export interface IPushCallResult {
  devices: number;
}

// 서비스워커가 받아 그대로 알림으로 띄우는 내용
export interface IPushPayload {
  title: string;
  body: string;
  tag: string; // 같은 tag의 이전 알림을 대체 — 알림 센터에 쌓이지 않게
  url: string; // 알림을 누르면 열 경로
}

// ===== AI 체크인 (/ai-check-in/*, 운영진 전용) =====

// 서버에 AI 키가 없으면 enabled=false — 웹은 AI 영역을 숨긴다
export interface IAiCheckInStatus {
  enabled: boolean;
}

export interface IAiCheckInMember {
  memberId: string;
  name: string;
}

// 여복·남복처럼 같이 연 다른 모임에 출석 중이라 체크인하지 못한 사람 — 그 모임에서 퇴장해야 옮길 수 있다
export interface IAiCheckInElsewhere extends IAiCheckInMember {
  sessionLabel: string | null; // 출석 중인 모임 이름(여복·남복). 이름 없이 연 모임이면 null
}

// 소모임 표기를 회원과 연결하고 출석 — 다음부터 같은 표기는 묻지 않고 바로 출석
export interface IAiCheckInLinkDto {
  memberId: string;
  alias: string; // 결과의 alias(정규화 표기) 그대로
}
export interface IAiCheckInLinkResult {
  member: IAiCheckInMember;
  alreadyIn: boolean; // 이미 출석 중이었음(연결만 저장)
}

// 회원에게 연결된 소모임 표기 — 모임원 수정 화면에서 보고 지운다(운영진 전용)
export interface IMemberAlias {
  id: string;
  alias: string;
  createdAt: string;
}

// 운영진 자연어 명령 — 예: "97년생 김민수 체크인해줘"
export interface IAiCheckInCommandDto {
  text: string;
}

// 캡처·명령 처리 결과 — 확실한 사람만 체크인하고 나머지는 운영진이 직접 처리하도록 나눠서 돌려준다
// 왜 묻는지 — 화면 질문 카드의 설명 한 줄
// GIVEN_ONLY 성 없이 이름만(소모임 이름을 이름만 적은 사람) · SAME_NAME 동명이인
// HINT_MISMATCH 적힌 생년·게스트 표시가 명단과 다름 · UNCLEAR AI가 이름인지 확신 못함
export type AiCheckInAmbiguousReason = 'GIVEN_ONLY' | 'SAME_NAME' | 'HINT_MISMATCH' | 'UNCLEAR';

export interface IAiCheckInResult {
  checkedIn: IAiCheckInMember[]; // 이번에 체크인됨
  alreadyIn: IAiCheckInMember[]; // 이미 이 모임에 출석 중 — 실패가 아니라 정보
  inOtherSession: IAiCheckInElsewhere[]; // 같이 연 다른 모임에 출석 중 — 체크인하지 않았다
  notFound: { name: string; alias: string }[]; // 명단에서 못 찾은 표기 — name=캡처 원문, alias=기억할 때 쓰는 정규화 표기
  ambiguous: { name: string; alias: string; reason: AiCheckInAmbiguousReason; candidates: IMember[] }[]; // 동명이인·이름만 표기 — 운영진이 고른다
  message: string; // 서버가 정해진 틀로 조립한 안내 문장 (AI가 쓴 문장이 아님)
}

// ===== 뒤풀이 정산 =====

// 영수증 품목 분류 — 공통(전원)·술(술 마신 사람)·음료(음료 마신 사람)로 나눠 낸다
export type ReceiptCategory = 'common' | 'alcohol' | 'beverage';

export interface IReceiptItem {
  name: string; // 영수증에 적힌 그대로
  amount: number; // 그 줄의 금액(수량 × 단가), 할인 줄은 음수
  quantity: number; // 수량(1 이상) — 웹에서 개인 메뉴를 한 개씩 나눌 때 쓴다
  category: ReceiptCategory;
}

// 영수증 AI 판독 결과 — 계산은 웹이 한다(서버는 읽기만)
export interface IReceiptReadResult {
  items: IReceiptItem[];
  total: number | null; // 영수증의 최종 결제 금액(여러 장이면 합계), 못 읽으면 null
}

// ===== AI 운영 명령 (/sessions/:id/ai-command) — 글·음성 명령을 미리보기로 바꿔 준다(실행은 웹이 확인 후) =====

export interface IAiCommandDto {
  text: string;
}

// 미리보기 후 실행하는 동작 — 실행은 기존 API(게임 종료·휴식·복귀·호출)를 그대로 쓴다
export type AiCommandAction = 'make_game' | 'finish_game' | 'rest' | 'resume' | 'call' | 'partner' | 'unpartner';

export interface IAiCommandTarget {
  attendanceId: string;
  name: string;
  detail: string; // 동명이인 구분용 — "C급 · 97년생" / "B급 · 게스트"
}

// 음성 게스트 추가 미리보기 한 줄 — 말한 성별·급수는 미리 채우고, 빠진 것은 운영진이 미리보기에서 고른다
export interface IAiGuestDraft {
  name: string;
  gender: Gender | null;
  grade: Grade | null;
  existingMemberId: string | null; // 같은 이름 게스트가 이미 있으면 새로 만들지 않고 그 사람으로 체크인
  alreadyCheckedIn: boolean; // 오늘 이미 출석 — 할 일 없음
  note: string | null; // "같은 이름의 모임원이 있어요" 등
}

export type IAiCommandResult =
  // 게임 짜기 — 추천 후보(지정 인원은 players[].pinned)
  | { kind: 'game_preview'; category: RecommendationCategory; recommendations: IGameRecommendation[] }
  // 이름이 여러 명과 맞음 — 운영진이 고른 뒤 웹이 이어서 처리(AI 재호출 없음)
  | {
      kind: 'choose';
      action: AiCommandAction;
      category: RecommendationCategory;
      resolved: IAiCommandTarget[];
      unresolved: { name: string; candidates: IAiCommandTarget[] }[];
    }
  // 게임 종료·휴식·복귀·호출 — 대상과 문장을 보여 주고 확인 후 실행
  | {
      kind: 'action_preview';
      action: Exclude<AiCommandAction, 'make_game'>;
      label: string; // "3번 코트 게임 종료 — 김민수, 이준호, …"
      gameId: string | null; // finish_game일 때
      targets: IAiCommandTarget[];
    }
  // 체크인 — 기존 AI 체크인 규칙 그대로(확실한 사람만 바로 체크인, 결과 카드에서 취소 가능)
  | { kind: 'check_in'; result: IAiCheckInResult }
  // 안내만(못 찾음·지원 안 함·못 알아들음) — 문구는 서버 고정, AI가 쓴 문장이 아니다
  | { kind: 'message'; text: string }
  // 질문 답("누가 제일 오래 기다렸어?") — 숫자·문장 모두 서버가 실시간 현황에서 만든다(AI는 질문 종류만 고름)
  | { kind: 'answer'; title: string; lines: string[] }
  // 게스트 추가 — 확인하면 웹이 기존 등록·수동 체크인 API로 실행(콕 확인은 따로)
  | { kind: 'guest_preview'; guests: IAiGuestDraft[] }
  // 코트 추가 — 확인하면 웹이 기존 코트 추가 API로(공유면 공유 설정까지). exists = 이미 있는 번호(건너뜀)
  | { kind: 'court_preview'; courts: { courtNo: number; exists: boolean }[]; shared: boolean }
  // 한 문장에 여러 명령("3번 코트 끝났고 남복 하나 짜줘") — 웹이 말한 순서대로 하나씩 보여 준다(최대 3개)
  | { kind: 'multi'; steps: IAiCommandStep[] };

// 여러 명령의 한 단계 — multi는 다시 들어가지 않는다
export type IAiCommandStep = Exclude<IAiCommandResult, { kind: 'multi' }>;

// ===== 자체 대회(청백전) =====
// 평소 모임(세션)과 따로 여는 대회 — 미리 짠 대진표대로 21점 단판을 치르고 이긴 경기 수로 승자를 가린다

export const TournamentStatus = {
  DRAFT: 'DRAFT', // 준비 중 — 대진표를 넣고 고치는 단계
  OPEN: 'OPEN', // 진행 중 — 모임원 링크가 대회 현황으로 바뀐다
  CLOSED: 'CLOSED',
} as const;
export type TournamentStatus = (typeof TournamentStatus)[keyof typeof TournamentStatus];

export const TournamentTeam = {
  BLUE: 'BLUE', // 청팀
  WHITE: 'WHITE', // 백팀
} as const;
export type TournamentTeam = (typeof TournamentTeam)[keyof typeof TournamentTeam];

export const TournamentMatchType = {
  MENS: 'MENS', // 남복
  WOMENS: 'WOMENS', // 여복
  MIXED: 'MIXED', // 혼복
} as const;
export type TournamentMatchType = (typeof TournamentMatchType)[keyof typeof TournamentMatchType];

export const TournamentMatchStatus = {
  QUEUED: 'QUEUED', // 대기 경기
  PLAYING: 'PLAYING',
  FINISHED: 'FINISHED', // 점수 입력 완료
} as const;
export type TournamentMatchStatus = (typeof TournamentMatchStatus)[keyof typeof TournamentMatchStatus];

// 입장 코드는 여기 싣지 않는다 — 운영진 전용 조회로만 내보낸다(체크인 코드와 같은 규칙)
export interface ITournament {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
  status: TournamentStatus;
  courtCount: number; // 코트 번호는 1부터 이 수까지
  openedAt: string | null;
  closedAt: string | null;
}

export interface ITournamentParticipant {
  id: string;
  memberId: string;
  name: string;
  gender: Gender | null;
  team: TournamentTeam;
  enteredAt: string | null; // 입구 체크인 시각 — null = 아직 안 옴
  raffleNo: number | null; // 추첨권 번호 — 체크인하면 순서대로 매긴다. 운영진 전용 응답에만
}

// 추첨 상품 — 운영진 전용. 당첨 전에는 raffleNo와 당첨자가 비어 있다
export interface ITournamentPrize {
  id: string;
  name: string;
  raffleNo: number | null; // 당첨 번호
  participantId: string | null;
  winnerName: string | null;
  drawnAt: string | null;
}

export interface ITournamentMatchPlayer {
  slot: number; // 0·1이 청팀, 2·3이 백팀
  participantId: string;
  name: string;
  proxyName: string | null; // 지각 대리로 뛴 운영진 — 값이 있으면 이 자리의 팀이 결원 팀
}

export interface ITournamentMatch {
  id: string;
  matchNo: number; // 시트의 번호
  round: number;
  courtNo: number;
  type: TournamentMatchType;
  status: TournamentMatchStatus;
  queueOrder: number;
  blueScore: number | null;
  whiteScore: number | null;
  startedAt: string | null;
  endedAt: string | null;
  players: ITournamentMatchPlayer[]; // slot 순
}

export interface ITournamentDetail {
  tournament: ITournament;
  participants: ITournamentParticipant[]; // 이름순
  matches: ITournamentMatch[]; // 번호순
  prizes: ITournamentPrize[]; // 등록한 순서 — 공개 현황에는 빈 배열
}

export interface ICreateTournamentDto {
  name: string;
  date: string; // YYYY-MM-DD
}

// 경기를 코트에 올리기 — courtNo를 생략하면 대진표의 코트. 선수가 다른 코트에서 경기 중이면 409(PLAYER_BUSY)로 알리고, force로 다시 보내면 시작한다
export interface IStartTournamentMatchDto {
  courtNo?: number;
  force?: boolean;
}
export const TOURNAMENT_PLAYER_BUSY = 'PLAYER_BUSY';

// 대기 경기 순서 바꾸기 — 대기 경기 전부의 id를 새 순서대로 보낸다
export interface IReorderTournamentMatchesDto {
  matchIds: string[];
}

// 선수 바꾸기 — 그 자리에 같은 팀의 다른 참가자를 넣는다. swapMatchId를 주면 그 경기에 있던 사람과 맞바꾼다
// 바꾼 결과로 같은 라운드에 두 번 나오거나 다른 코트에서 경기 중이면 409(PLAYER_BUSY)로 알리고, force로 다시 보내면 바꾼다
export interface IReplaceTournamentPlayerDto {
  participantId: string;
  swapMatchId?: string;
  force?: boolean;
}

// 지각 대리 경기 — 그 자리의 선수 대신 뛸 회원을 적는다. 대진표의 선수는 그대로 두고 대리 표시만 붙인다
// 참가자 추가 — 대진표에 없는 회원을 당일에 대타로 넣을 수 있게 팀을 정해 참가자로 올린다
export interface IAddTournamentParticipantDto {
  memberId: string;
  team: TournamentTeam;
}

export interface ISetTournamentProxyDto {
  memberId: string;
}

// 입구 체크인 — 입장과 웰컴 키트·타월·추첨권 지급을 한 번에 기록한다. false로 보내면 잘못 누른 것을 되돌린다
export interface ISetTournamentEntryDto {
  entered: boolean;
}

// 추첨 번호 고치기와 당첨 기록 — 고칠 번호를 다른 사람이 갖고 있으면 두 사람의 번호를 맞바꾼다
export interface ISetTournamentRaffleNoDto {
  raffleNo: number;
}
export const TOURNAMENT_PRIZE_NAME_MAX = 40;
export interface IAddTournamentPrizesDto {
  names: string[];
}

// 점수 입력·수정 — 21점 단판, 듀스 없음: 이긴 팀은 정확히 21점, 진 팀은 0~20점
export const TOURNAMENT_WIN_SCORE = 21;
export interface ISetTournamentScoreDto {
  blueScore: number;
  whiteScore: number;
}

// 시트에서 번호~백팀 선수2(A~H열)를 복사해 붙여 넣은 글자 — 칸은 탭, 줄은 줄바꿈으로 나뉜다
export interface IImportBracketDto {
  text: string;
  picks?: IBracketNamePick[]; // 같은 이름이 여러 명일 때 운영진이 고른 사람
}

export interface IBracketNamePick {
  name: string; // 대진표에 적힌 이름
  memberId: string;
}

// ===== 대회 점수판 (서버·웹 공용 계산) =====

export interface ITournamentTeamStanding {
  wins: number;
  pointsFor: number;
  pointsAgainst: number;
}

export interface ITournamentPlayerStanding {
  participantId: string;
  memberId: string;
  name: string;
  team: TournamentTeam;
  wins: number;
  games: number; // 사람마다 경기 수가 달라 승수와 같이 보여 준다
}

export interface ITournamentStandings {
  blue: ITournamentTeamStanding;
  white: ITournamentTeamStanding;
  leader: TournamentTeam | null; // 이긴 경기 수, 같으면 득실점 차이. 그것도 같으면 null(동률)
  finished: number;
  total: number;
  players: ITournamentPlayerStanding[]; // 승수 많은 순, 같으면 경기 수 적은 순, 이름순
}

// 집계에 쓰는 점수 — 한 팀에만 대리(지각 결원)가 있으면 실제 점수와 상관없이 그 팀의 0:21 패배로 본다
// 끝나지 않은 경기는 null. proxy가 true인 경기는 개인 승수·경기 수에서 뺀다
export function tournamentOfficialScore(
  match: ITournamentMatch,
): { blue: number; white: number; proxy: boolean } | null {
  if (match.status !== TournamentMatchStatus.FINISHED || match.blueScore === null || match.whiteScore === null) return null;
  const blueProxy = match.players.some((player) => player.slot < 2 && player.proxyName !== null);
  const whiteProxy = match.players.some((player) => player.slot >= 2 && player.proxyName !== null);
  if (blueProxy !== whiteProxy) {
    return blueProxy
      ? { blue: 0, white: TOURNAMENT_WIN_SCORE, proxy: true }
      : { blue: TOURNAMENT_WIN_SCORE, white: 0, proxy: true };
  }
  return { blue: match.blueScore, white: match.whiteScore, proxy: blueProxy };
}

export function computeTournamentStandings(detail: ITournamentDetail): ITournamentStandings {
  const blue: ITournamentTeamStanding = { wins: 0, pointsFor: 0, pointsAgainst: 0 };
  const white: ITournamentTeamStanding = { wins: 0, pointsFor: 0, pointsAgainst: 0 };
  const players = new Map<string, ITournamentPlayerStanding>(
    detail.participants.map((p) => [
      p.id,
      { participantId: p.id, memberId: p.memberId, name: p.name, team: p.team, wins: 0, games: 0 },
    ]),
  );
  let finished = 0;

  for (const match of detail.matches) {
    const score = tournamentOfficialScore(match);
    if (!score) continue;
    finished += 1;
    const blueWon = score.blue > score.white;
    (blueWon ? blue : white).wins += 1;
    blue.pointsFor += score.blue;
    blue.pointsAgainst += score.white;
    white.pointsFor += score.white;
    white.pointsAgainst += score.blue;
    if (score.proxy) continue;
    for (const player of match.players) {
      const row = players.get(player.participantId);
      if (!row) continue;
      row.games += 1;
      if (player.slot < 2 === blueWon) row.wins += 1;
    }
  }

  const diff = blue.pointsFor - blue.pointsAgainst;
  const leader =
    blue.wins !== white.wins
      ? blue.wins > white.wins
        ? TournamentTeam.BLUE
        : TournamentTeam.WHITE
      : diff !== 0
        ? diff > 0
          ? TournamentTeam.BLUE
          : TournamentTeam.WHITE
        : null;

  return {
    blue,
    white,
    leader,
    finished,
    total: detail.matches.length,
    players: [...players.values()].sort(
      (a, b) => b.wins - a.wins || a.games - b.games || a.name.localeCompare(b.name, 'ko'),
    ),
  };
}

export interface IBracketRow {
  matchNo: number;
  round: number;
  courtNo: number;
  type: TournamentMatchType;
  blue: [string, string];
  white: [string, string];
}

export const BracketIssueLevel = {
  ERROR: 'ERROR', // 고치기 전에는 등록할 수 없다
  WARN: 'WARN', // 등록은 되지만 확인이 필요하다
} as const;
export type BracketIssueLevel = (typeof BracketIssueLevel)[keyof typeof BracketIssueLevel];

export const BracketIssueCode = {
  BAD_ROW: 'BAD_ROW', // 칸이 모자라거나 읽을 수 없는 줄
  DUPLICATE_MATCH_NO: 'DUPLICATE_MATCH_NO',
  SAME_PLAYER_IN_MATCH: 'SAME_PLAYER_IN_MATCH', // 한 경기에 같은 사람이 두 번
  UNKNOWN_NAME: 'UNKNOWN_NAME', // 회원 명단에 없는 이름
  AMBIGUOUS_NAME: 'AMBIGUOUS_NAME', // 같은 이름이 여러 명 — picks로 골라야 한다
  BOTH_TEAMS: 'BOTH_TEAMS', // 청팀과 백팀에 모두 나오는 사람
  SAME_ROUND_TWICE: 'SAME_ROUND_TWICE', // 같은 라운드에 두 번 나오는 사람
} as const;
export type BracketIssueCode = (typeof BracketIssueCode)[keyof typeof BracketIssueCode];

export interface IBracketNameCandidate {
  memberId: string;
  label: string; // "김민수 (97년생, C)" — 운영진 응답에만 실린다
}

export interface IBracketIssue {
  level: BracketIssueLevel;
  code: BracketIssueCode;
  message: string;
  line?: number; // 붙여 넣은 글자의 줄 번호(1부터) — BAD_ROW
  matchNos?: number[]; // 관련 경기 번호
  name?: string;
  candidates?: IBracketNameCandidate[]; // AMBIGUOUS_NAME
}

export interface IBracketPreview {
  rows: IBracketRow[];
  issues: IBracketIssue[];
  blueNames: string[]; // 청팀으로 정해질 사람 — 이름순
  whiteNames: string[];
  canImport: boolean; // ERROR가 없고 경기가 한 건 이상
}

// ===== 공통 응답 래퍼 =====

export interface IApiResponse<T> {
  success: boolean;
  data: T;
}

// ===== Socket.IO 이벤트 =====

// 서버 → 클라이언트: 어떤 변경이든 전체 스냅샷을 다시 쏜다
// (소모임 규모라 이벤트별 부분 머지 대신 setState(snapshot) 한 번으로 단순화,
//  재연결 복구와 동일 경로가 되어 상태 불일치 여지가 없음)
export const SocketEvents = {
  SNAPSHOT_UPDATED: 'snapshot.updated', // payload: ISessionSnapshot
  SESSION_CLOSED: 'session.closed', // payload: { sessionId: string }
  MEMOS_CHANGED: 'memos.changed', // payload 없음 — 운영 메모가 바뀌었다는 신호만(내용은 운영진이 /memos로 다시 읽는다)
  WAIVERS_CHANGED: 'waivers.changed', // payload 없음 — 면제권 사용이 바뀌었다는 신호만(내용은 운영진이 다시 읽는다)
  TOURNAMENT_CHANGED: 'tournament.changed', // payload 없음 — 대회가 바뀌었다는 신호만. 방 구분 없이 모든 연결에 보내고, 받은 화면이 다시 읽는다
  DATA_CHANGED: 'data.changed', // payload: IDataChangedPayload — 모임 방과 무관한 운영진 화면용. 무엇이 바뀌었는지만 알리고, 그 화면이 다시 읽는다
} as const;
export type SocketEvent = (typeof SocketEvents)[keyof typeof SocketEvents];

// 바뀐 것의 종류 — 현황(스냅샷)에 실리지 않아 열어 둔 창이 낡는 운영진 화면들
export const LiveTopic = {
  ENTRY_FEE: 'entryFee', // 입장비 창
  WAIVERS: 'waivers', // 면제권 현황과 모임원 수정 화면의 면제권 목록
  MEMBERS: 'members', // 모임원 관리 명단
  SESSIONS: 'sessions', // 모임이 열렸다 — 열린 모임이 없어 어느 방에도 들지 못한 "모임 전" 화면용
} as const;
export type LiveTopic = (typeof LiveTopic)[keyof typeof LiveTopic];

export interface IDataChangedPayload {
  topic: LiveTopic;
}

// 클라이언트 → 서버: 세션 룸 입장
export const SocketClientEvents = {
  JOIN_SESSION: 'session.join', // payload: IJoinSessionPayload
} as const;
export type SocketClientEvent =
  (typeof SocketClientEvents)[keyof typeof SocketClientEvents];

export interface IJoinSessionPayload {
  sessionId: string;
}

// ===== 오늘의 입장비 (운영진 전용) =====

export interface IEntryFeeRow {
  attendanceId: string;
  memberId: string;
  name: string;
  isGuest: boolean;
  paid: boolean; // 받는 사람 본인은 항상 true
  paidAt: string | null;
  isPayee: boolean;
  included: boolean; // 입장비 목록에 넣었나 — 받는 사람은 항상 true. false인 행은 [명단에서 고르기] 후보
}

export interface IEntryFee {
  sessionId: string;
  date: string; // YYYY-MM-DD — 안내 문구용
  label: string | null; // 모임 이름(여복·남복) — 동시에 연 모임이면 창 제목·안내 문구에 붙인다
  fee: number | null;
  payeeAttendanceId: string | null;
  account: string | null;
  previous: { fee: number | null; account: string; payeeMemberId: string | null; payeeName: string | null } | null; // 직전 모임 값(불러오기)
  rows: IEntryFeeRow[];
}

export interface IUpdateEntryFeeDto {
  fee: number | null;
  payeeAttendanceId: string | null;
  account: string | null;
}

export interface ISetEntryPaidDto {
  paid: boolean;
}

// 입장비 목록에 넣기·빼기 — 여러 명을 한 번에
export interface ISetEntryMembersDto {
  attendanceIds: string[];
  included: boolean;
}

// ===== 이름 검색 (서버·웹 공용) =====
// 부분 일치에 초성도 받는다 — "ㄱㅁㅅ"·"김ㅁ"·"ㅁㅅ"로 김민수. 초성이 없으면 지금처럼 그대로 포함 검사
const CHOSEONG = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const HANGUL_START = 0xac00;
const HANGUL_COUNT = 11172;
const isChoseong = (c: string) => CHOSEONG.includes(c);
// 완성형 한글이면 첫소리, 아니면 그 글자 그대로
const choseongOf = (c: string) => {
  const offset = c.charCodeAt(0) - HANGUL_START;
  return offset >= 0 && offset < HANGUL_COUNT ? CHOSEONG[Math.floor(offset / 588)] : c;
};

export const hasChoseong = (query: string) => [...query].some(isChoseong);

export function matchesName(name: string, query: string): boolean {
  if (!query) return true;
  if (!hasChoseong(query)) return name.includes(query);
  // 초성이 섞이면 공백은 빼고, 글자마다 초성 자리는 첫소리끼리·나머지는 같은 글자끼리 비교
  const q = [...query.replace(/\s/g, '')];
  const n = [...name.replace(/\s/g, '')];
  for (let start = 0; start + q.length <= n.length; start += 1) {
    if (q.every((c, i) => (isChoseong(c) ? choseongOf(n[start + i]) === c : n[start + i] === c))) return true;
  }
  return false;
}
