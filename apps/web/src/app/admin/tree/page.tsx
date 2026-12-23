'use client';

import { AdminGate } from '@/components/admin-gate';
import { ChristmasTree } from '@/components/admin/christmas-tree';

export default function TreePage() {
  return (
    <AdminGate title="크리스마스 트리">
      <ChristmasTree />
    </AdminGate>
  );
}
