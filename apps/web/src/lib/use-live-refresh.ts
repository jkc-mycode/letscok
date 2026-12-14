'use client';

// 현황(스냅샷)에 실리지 않는 운영진 화면용 — 서버가 "이 종류가 바뀌었다"는 신호를 보내면 그 화면이 다시 읽는다
// 창마다 연결을 따로 열지 않게 연결 하나를 같이 쓰고, 듣는 화면이 없어지면 닫는다

import { IDataChangedPayload, LiveTopic, SocketEvents } from '@letscok/shared-types';
import { useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { API_URL } from './api';

let socket: Socket | null = null;
let users = 0;

export function useLiveRefresh(topic: LiveTopic, onChange: () => void) {
  const handler = useRef(onChange);
  handler.current = onChange;
  useEffect(() => {
    socket ??= io(API_URL, { transports: ['websocket'] });
    users += 1;
    const shared = socket;
    const onData = (payload?: IDataChangedPayload) => {
      if (payload?.topic === topic) handler.current();
    };
    // 다시 붙으면 끊긴 사이 놓친 신호가 있을 수 있어 한 번 읽는다. 첫 접속은 화면이 방금 읽었으니 건너뛴다
    let seen = shared.connected;
    const onConnect = () => {
      if (seen) handler.current();
      seen = true;
    };
    shared.on(SocketEvents.DATA_CHANGED, onData);
    shared.on('connect', onConnect);
    return () => {
      shared.off(SocketEvents.DATA_CHANGED, onData);
      shared.off('connect', onConnect);
      users -= 1;
      if (users === 0) {
        shared.close();
        socket = null;
      }
    };
  }, [topic]);
}
