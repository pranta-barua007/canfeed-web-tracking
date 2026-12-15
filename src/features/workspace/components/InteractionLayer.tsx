"use client";

import { CommentPopover } from "./CommentPopover";
import type { CommentType, CreateCommentParams, ToggleResolveOutput } from "@/app/api/comments/types";
import type { ApiResponse } from "@/lib/api/types";

interface InteractionLayerProps {
  activeComment: CommentType | undefined;
  newMarkerPos: { x: number; y: number; selector?: string; relativeX?: number; relativeY?: number } | null;
  width: number;
  height: number;
  scrollTop: number;
  url: string;
  setActiveCommentId: (id: string | null) => void;
  toggleCommentResolve: (id: string) => void;
  toggleResolveComment: (id: string, resolved: boolean) => Promise<ApiResponse<ToggleResolveOutput>>;
  addComment: (comment: CommentType) => void;
  replaceComment: (tempId: string, comment: CommentType) => void;
  removeComment: (id: string) => void;
  setNewMarkerPos: (pos: { x: number; y: number } | null) => void;
  createComment: (params: CreateCommentParams) => Promise<ApiResponse<CommentType>>;
  trackedPositions?: Record<string, { x: number; y: number; visible: boolean }>;
}

export function InteractionLayer({
  activeComment,
  newMarkerPos,
  width,
  height,
  scrollTop,
  url,
  setActiveCommentId,
  toggleCommentResolve,
  toggleResolveComment,
  addComment,
  replaceComment,
  removeComment,
  setNewMarkerPos,
  createComment,
  trackedPositions,
}: InteractionLayerProps) {
  let activeX = 0;
  let activeY = 0;

  if (activeComment) {
    if (activeComment.selector && trackedPositions && trackedPositions[activeComment.id]) {
      activeX = trackedPositions[activeComment.id].x;
      activeY = trackedPositions[activeComment.id].y;
    } else {
      activeX = activeComment.x * width;
      activeY = (activeComment.y * height) - scrollTop;
    }
  }

  return (
    <div className="absolute inset-0 pointer-events-none z-[60]">
      {activeComment && (
        <div className="pointer-events-auto">
          <CommentPopover
            x={activeX}
            y={activeY}
            comment={activeComment}
            onClose={() => setActiveCommentId(null)}
            onResolve={async () => {
              const targetId = activeComment.id;
              toggleCommentResolve(targetId);
              setActiveCommentId(null);
              const result = await toggleResolveComment(targetId, true);
              if (!result.success) {
                toggleCommentResolve(targetId);
              }
            }}
          />
        </div>
      )}

      {newMarkerPos && (
        <div className="pointer-events-auto">
          <CommentPopover
            x={newMarkerPos.x}
            y={newMarkerPos.y}
            isNew
            onClose={() => setNewMarkerPos(null)}
            onSave={async (content) => {
              const tempId = crypto.randomUUID();
              const x = newMarkerPos.x / width;
              const y = (newMarkerPos.y + scrollTop) / height;
              const selectorFallback = newMarkerPos.relativeX
                ? { relativeX: newMarkerPos.relativeX, relativeY: newMarkerPos.relativeY }
                : null;

              const optimistic: CommentType = {
                id: tempId,
                x,
                y,
                content,
                resolved: false,
                author: { name: "Me" },
                url,
                deviceContext: { width, height },
                createdAt: new Date().toISOString(),
                selector: newMarkerPos.selector,
                selectorFallback,
              };

              addComment(optimistic);
              setNewMarkerPos(null);

              const result = await createComment({
                content,
                url,
                x,
                y,
                selector: newMarkerPos.selector,
                selectorFallback,
                deviceContext: { width, height },
              });

              if (result.success) {
                replaceComment(tempId, result.data);
              } else {
                removeComment(tempId);
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
