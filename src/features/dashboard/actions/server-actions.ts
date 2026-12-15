import 'server-only';

import { cache } from 'react';
import { connection } from 'next/server';

import { dashboardService } from '@/app/api/dashboard/service';
import type { GroupedWorkspace } from '@/app/api/dashboard/types';

export const loadGroupedWorkspacesAction = cache(async (): Promise<GroupedWorkspace[]> => {
  await connection();
  return dashboardService.getGroupedWorkspacesCached();
});
