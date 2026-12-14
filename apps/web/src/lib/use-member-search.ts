'use client';

import { IMember, IMemberSummary, matchesName } from '@letscok/shared-types';
import { useEffect, useState } from 'react';
import { api } from './api';

const DEBOUNCE_MS = 300; // 입력 후 이만큼 조용하면 검색 — 타이핑마다 요청하지 않게

const RESULT_LIMIT = 20; // 서버 검색과 같은 개수
const ROSTER_FRESH_MS = 10_000; // 이보다 오래된 명단은 검색할 때 뒤에서 다시 받는다(방금 등록한 사람이 곧 잡히게)

// 운영진 화면용 전체 명단 — 한 번 받아 두고 화면에서 바로 찾는다(검색어마다 서버를 기다리지 않게). 최근 출석순으로 온다
let roster: IMemberSummary[] | null = null;
let rosterAt = 0;
let rosterRequest: Promise<void> | null = null;
function loadRoster(): Promise<void> {
  rosterRequest ??= api<IMemberSummary[]>('/members', { admin: true })
    .then((list) => {
      roster = list.filter((m) => !m.deletedAt);
      rosterAt = Date.now();
    })
    .catch(() => {}) // 못 받으면 서버 검색으로 찾는다
    .finally(() => {
      rosterRequest = null;
    });
  return rosterRequest;
}
const searchRoster = (list: IMemberSummary[], name: string) => list.filter((m) => matchesName(m.name, name)).slice(0, RESULT_LIMIT);

// 모임원 이름 검색(초성 포함) — 체크인·수동 체크인·AI 출석 연결·신규 등록 비슷한 이름 공용
// 검색어가 바뀌면 앞서 보낸 요청의 응답은 버린다(늦게 온 옛 결과가 지금 결과를 덮지 않게)
// admin: 운영진 화면 — 전체 생년월일 등 운영진 전용 응답. 받아 둔 명단에서 바로 찾는다
// enabled=false면 검색하지 않고 비운다(접힌 패널 등)
export function useMemberSearch(query: string, { admin = false, enabled = true }: { admin?: boolean; enabled?: boolean } = {}): IMember[] {
  const [results, setResults] = useState<IMember[]>([]);
  useEffect(() => {
    const trimmed = query.trim();
    // 공개 검색은 서버가 두 글자부터 찾는다 — 한 글자에선 요청하지 않는다
    if (!enabled || !trimmed || (!admin && trimmed.length < 2)) {
      setResults([]);
      if (admin && enabled && !roster) void loadRoster(); // 창을 열 때 미리 받아 둔다
      return;
    }
    let alive = true;
    if (admin && roster) {
      setResults(searchRoster(roster, trimmed));
      // 오래된 명단이면 지금 결과를 먼저 보여 주고, 새 명단이 오면 다시 찾는다
      if (Date.now() - rosterAt > ROSTER_FRESH_MS) void loadRoster().then(() => alive && roster && setResults(searchRoster(roster, trimmed)));
      return () => {
        alive = false;
      };
    }
    if (admin) void loadRoster(); // 다음 검색어부터는 화면에서 바로
    const timer = setTimeout(() => {
      api<IMember[]>(`/members/search?name=${encodeURIComponent(trimmed)}`, { admin })
        .then((list) => alive && setResults(list))
        .catch(() => alive && setResults([]));
    }, DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, admin, enabled]);
  return results;
}
