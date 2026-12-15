import { useAppStore } from "@/store";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Loader2 } from "lucide-react";
import { useState, useEffect, useEffectEvent, useRef } from "react";
import { toggleResolveCommentAction } from "../actions/server-actions";
import { fetchCommentsAction } from "../actions/client-actions";
import { SearchInput } from "./SearchInput";
import { FilterMenu } from "./FilterMenu";
import { useSearchParams } from "next/navigation";
import { CommentTabs } from "./CommentTabs";
import { CommentEmptyState } from "./CommentEmptyState";
import { CommentItem } from "./CommentItem";
import { useInfiniteScroll } from "@/hooks/use-infinite-scroll";

export default function CommentsSidebar() {
  const { comments, setActiveCommentId, activeCommentId, toggleCommentResolve, appendComments, setComments } = useAppStore();
  const [showResolved, setShowResolved] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const searchParams = useSearchParams();
  const targetUrl = searchParams.get("url") || "https://example.com";
  const paramSearch = searchParams.get("search");
  const paramTime = searchParams.get("time");
  const paramDeviceFilter = searchParams.get("deviceFilter");

  const getSinceDate = (filter: string | null) => {
    if (!filter || filter === "all") return undefined;
    const now = new Date();
    if (filter === "hour") return new Date(now.getTime() - 60 * 60 * 1000);
    if (filter === "day") return new Date(now.getTime() - 24 * 60 * 60 * 1000);
    if (filter === "week") return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    return undefined;
  };

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const { ref: sentinelRef, loading, hasMore, reset } = useInfiniteScroll({
    limit: 20,
    fetchData: async (offset) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const response = await fetchCommentsAction(
        {
          url: targetUrl,
          search: paramSearch || undefined,
          since: getSinceDate(paramTime),
          device: paramDeviceFilter || undefined,
          offset,
          limit: 20,
        },
        controller.signal,
      );

      if (!response.success) {
        return [];
      }

      return response.data;
    },
    onDataLoaded: (newComments, isReset) => {
      if (isReset) {
        setComments(newComments);
      } else {
        appendComments(newComments);
      }
    },
  });

  const onFilterChange = useEffectEvent(() => {
    reset();
  });

  useEffect(() => {
    onFilterChange();
  }, [targetUrl, paramSearch, paramTime, paramDeviceFilter]);

  const filteredComments = comments
    .filter((c) => (showResolved ? Boolean(c.resolved) : !c.resolved))
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

  const handleCommentClick = (commentId: string) => {
    setActiveCommentId(activeCommentId === commentId ? null : commentId);
  };

  const handleResolveToggle = async (e: React.MouseEvent, commentId: string, currentStatus: boolean) => {
    e.stopPropagation();
    toggleCommentResolve(commentId);
    const result = await toggleResolveCommentAction(commentId, !currentStatus);
    if (!result.success) {
      toggleCommentResolve(commentId);
    }
  };

  return (
    <div className="w-80 border-r bg-white h-full flex flex-col dark:bg-zinc-950 dark:border-zinc-800 pb-16">
      <div className="p-4 border-b font-semibold h-14 flex items-center bg-zinc-50/50 dark:bg-zinc-900/50 backdrop-blur-sm shrink-0 justify-between">
        <span>Comments ({comments.length})</span>
      </div>

      <div className="p-3 pb-0 space-y-3">
        <CommentTabs
          showResolved={showResolved}
          onTabChange={setShowResolved}
        />

        <div className="flex items-center gap-2 py-3">
          <SearchInput />
          <FilterMenu />
        </div>
      </div>

      <ScrollArea className="flex-1 h-full w-full pb-28">
        <div className="space-y-3 p-3">
          <CommentEmptyState
            totalComments={comments.length}
            filteredCount={filteredComments.length}
            showResolved={showResolved}
          />

          {filteredComments.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              isActive={activeCommentId === comment.id}
              onClick={() => handleCommentClick(comment.id)}
              onResolveToggle={(e) => handleResolveToggle(e, comment.id, Boolean(comment.resolved))}
            />
          ))}

          {comments.length > 0 && hasMore && (
            <div ref={sentinelRef} className="py-4 flex justify-center">
              {loading ? <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /> : <div className="h-1" />}
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
