import { Suspense } from "react";
import { UrlInput } from "@/features/dashboard/components/UrlInput";
import RecentWorkspaces, { RecentWorkspacesSkeleton } from "@/features/dashboard/components/RecentWorkspaces";
import { loadGroupedWorkspacesAction } from "@/features/dashboard/actions/server-actions";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default function Home() {
  const workspacesPromise = loadGroupedWorkspacesAction();

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-zinc-50 dark:bg-zinc-950 p-4 gap-8">
      <UrlInput />
      <Suspense fallback={<RecentWorkspacesSkeleton />}>
        <RecentWorkspaces workspacesPromise={workspacesPromise} />
      </Suspense>
    </div>
  );
}
