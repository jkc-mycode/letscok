'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';

// 마지막으로 받은 응답(주소 → 값) — 창을 다시 열 때 이걸 먼저 보여 주고 뒤에서 새로 받는다(열 때마다 '불러오는 중'을 보지 않게)
// 새로고침하면 사라진다. 관제판은 열릴 때 자주 여는 창의 내용을 미리 받아 둔다(prefetchApi)
const lastSeen = new Map<string, unknown>();
export const peekApi = <T,>(path: string): T | null => (lastSeen.get(path) as T | undefined) ?? null;
export const rememberApi = (path: string, value: unknown) => void lastSeen.set(path, value);
// 받는 중인 요청(주소 → 요청) — 미리 받기가 아직 안 끝났을 때 같은 주소를 또 부르면 그 요청에 합류한다(두 번 기다리지 않게)
const loading = new Map<string, Promise<unknown>>();
export const loadApi = <T,>(path: string): Promise<T> => {
  const going = loading.get(path) as Promise<T> | undefined;
  if (going) return going;
  const request = api<T>(path, { admin: true })
    .then((result) => {
      rememberApi(path, result);
      return result;
    })
    .finally(() => loading.delete(path));
  loading.set(path, request);
  return request;
};
export const prefetchApi = (path: string) => void loadApi(path).catch(() => undefined); // 못 받으면 창을 열 때 받는다

// 운영진 화면 공용 한 번 불러오기 — data가 null이고 error도 null이면 불러오는 중
// keep: 지난번에 받은 내용을 먼저 보여 주고 새로 받는다(입장 코드처럼 자주 여닫는 창)
// setData: 저장 뒤 화면에서 바로 고칠 때. 주소가 바뀌면 앞 요청의 응답은 버린다(늦게 온 옛 결과가 지금 결과를 덮지 않게)
// reload: 다른 기기가 바꿨다는 신호를 받았을 때 — 보이던 내용을 비우지 않고 조용히 다시 읽는다(실패하면 그대로 둔다)
export function useApiQuery<T>(path: string, failMessage: string, { keep = false }: { keep?: boolean } = {}) {
  const [data, setData] = useState<T | null>(() => (keep ? peekApi<T>(path) : null));
  const [error, setError] = useState<string | null>(null);
  const current = useRef(path);
  current.current = path;
  const reload = useCallback(() => {
    api<T>(path, { admin: true })
      .then((result) => current.current === path && setData(result))
      .catch(() => undefined);
  }, [path]);
  useEffect(() => {
    let alive = true;
    setData(keep ? peekApi<T>(path) : null);
    setError(null);
    api<T>(path, { admin: true })
      .then((result) => alive && setData(result))
      .catch((e) => alive && setError(e instanceof ApiError ? e.message : failMessage));
    return () => {
      alive = false;
    };
  }, [path, failMessage, keep]);
  // 화면에서 고친 값(setData)도 함께 기억한다
  useEffect(() => {
    if (keep && data !== null) rememberApi(path, data);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 주소가 바뀐 순간의 옛 data를 새 주소에 적지 않게 data만 본다
  }, [data, keep]);
  return { data, error, setData, reload };
}
