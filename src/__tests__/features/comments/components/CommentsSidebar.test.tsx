import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi, mock } from 'bun:test';
import type { AppState } from '@/store';

const mockUseAppStore = vi.fn();
const mockUseSearchParams = vi.fn();

mock.module('@/store', () => ({
  useAppStore: mockUseAppStore,
}));

mock.module('next/navigation', () => ({
  useSearchParams: mockUseSearchParams,
}));

mock.module('react-intersection-observer', () => ({
  useInView: () => ({
    ref: vi.fn(),
    inView: true,
    entry: undefined,
  }),
}));

mock.module('@/features/comments/components/SearchInput', () => ({
  SearchInput: () => <div data-testid="search-input" />,
}));

mock.module('@/features/comments/components/FilterMenu', () => ({
  FilterMenu: () => <div data-testid="filter-menu" />,
}));

mock.module('@/features/comments/components/CommentTabs', () => ({
  CommentTabs: ({ onTabChange }: { showResolved: boolean; onTabChange: (v: boolean) => void }) => (
    <div data-testid="comment-tabs">
      <button onClick={() => onTabChange(false)}>Active</button>
      <button onClick={() => onTabChange(true)}>Resolved</button>
    </div>
  ),
}));

const { default: CommentsSidebar } = await import(
  '@/features/comments/components/CommentsSidebar'
);

describe('CommentsSidebar', () => {
  const mockStore: Partial<AppState> = {
    comments: [],
    activeCommentId: null,
    setActiveCommentId: vi.fn(),
    toggleCommentResolve: vi.fn(),
    appendComments: vi.fn(),
    setComments: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAppStore.mockReturnValue(mockStore as AppState);
    mockUseSearchParams.mockReturnValue({
      get: vi.fn().mockReturnValue(null),
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders correctly with no comments', async () => {
    render(<CommentsSidebar />);
    await waitFor(() => {
      expect(screen.getByText(/Comments \(0\)/)).toBeInTheDocument();
    });
  });

  it('renders comments when they exist', async () => {
    mockUseAppStore.mockReturnValue({
      ...mockStore,
      comments: [
        {
          id: '1',
          content: 'Test comment 1',
          url: 'https://example.com',
          x: 0.5,
          y: 0.5,
          resolved: false,
          createdAt: new Date().toISOString(),
        },
      ],
    } as unknown as AppState);

    render(<CommentsSidebar />);
    await waitFor(() => {
      expect(screen.getByText(/Comments \(1\)/)).toBeInTheDocument();
      expect(screen.getByText('Test comment 1')).toBeInTheDocument();
    });
  });
});
