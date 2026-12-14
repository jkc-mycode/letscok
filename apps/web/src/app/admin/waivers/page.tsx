'use client';

import Link from 'next/link';
import { AdminGate } from '@/components/admin-gate';
import { WaiverList } from '@/components/attendance-notice-sheet';
import { InstallPrompt } from '@/components/install-prompt';

export default function WaiversPage() {
  return (
    <AdminGate title="콕 면제권">
      <main className="fade-in mx-auto flex min-h-dvh w-full max-w-lg flex-col gap-4 p-6 sm:max-w-2xl">
        {/* 태블릿·컴퓨터에서는 넓게 — 쿠폰 번호와 사용 기간이 붙은 긴 줄도 한 줄에 들어간다 */}
        <InstallPrompt app="admin" />
        <header>
          {/* 설치된 관제판 앱에는 브라우저 뒤로가기가 없다 — 이 링크로 운영 화면에 돌아간다 */}
          <Link href="/admin" className="text-sm text-dim transition-opacity hover:opacity-70">
            ← 운영 화면
          </Link>
          <h1 className="mt-1 text-2xl font-bold">콕 면제권</h1>
        </header>
        <div className="flex flex-col gap-3">
          <WaiverList />
        </div>
      </main>
    </AdminGate>
  );
}
