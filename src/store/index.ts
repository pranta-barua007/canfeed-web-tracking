import { create } from 'zustand';

import { type CommentType } from '@/app/api/comments/types';

export interface AppState {
  isCommentMode: boolean;
  toggleCommentMode: () => void;
  setCommentMode: (mode: boolean) => void;

  comments: CommentType[];
  addComment: (comment: CommentType) => void;
  replaceComment: (tempId: string, comment: CommentType) => void;
  removeComment: (id: string) => void;
  appendComments: (comments: CommentType[]) => void;
  setComments: (comments: CommentType[]) => void;

  deviceScale: number;
  setDeviceScale: (scale: number) => void;

  activeCommentId: string | null;
  setActiveCommentId: (id: string | null) => void;

  toggleCommentResolve: (id: string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  isCommentMode: false,
  toggleCommentMode: () => set((state) => ({
    isCommentMode: !state.isCommentMode,
    activeCommentId: null,
  })),
  setCommentMode: (mode) => set({
    isCommentMode: mode,
    activeCommentId: null,
  }),

  comments: [],
  addComment: (c) => set((state) => ({ comments: [...state.comments, c] })),
  replaceComment: (tempId, nextComment) => set((state) => ({
    comments: state.comments.map((c) => (c.id === tempId ? nextComment : c)),
  })),
  removeComment: (id) => set((state) => ({
    comments: state.comments.filter((c) => c.id !== id),
  })),
  appendComments: (cs) => set((state) => ({ comments: [...state.comments, ...cs] })),
  setComments: (cs) => set({ comments: cs }),

  deviceScale: 1,
  setDeviceScale: (s) => set({ deviceScale: s }),

  activeCommentId: null,
  setActiveCommentId: (id) => set({ activeCommentId: id }),

  toggleCommentResolve: (id) => set((state) => ({
    comments: state.comments.map((c) =>
      c.id === id ? { ...c, resolved: !c.resolved } : c,
    ),
  })),
}));
