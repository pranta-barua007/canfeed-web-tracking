import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import CommentsSidebar from '../../../../features/comments/components/CommentsSidebar';
import { useAppStore, type AppState } from '@/store';
import { useSearchParams, type ReadonlyURLSearchParams } from 'next/navigation';
import * as clientActions from '../../../../features/comments/actions/client-actions';

vi.mock('@/store');
vi.mock('next/navigation');
vi.mock('react-intersection-observer', () => ({
  useInView: () => ({
    ref: vi.fn(),
    inView: true,
    entry: undefined,
  }),
}));

vi.mock('../../../../features/comments/actions/server-actions');
vi.mock('../../../../features/comments/actions/client-actions');

vi.mock('../../../../features/comments/components/SearchInput', () => ({
  SearchInput: () => <div data-testid="search-input" />,
}));
vi.mock('../../../../features/comments/components/FilterMenu', () => ({
  FilterMenu: () => <div data-testid="filter-menu" />,
}));
vi.mock('../../../../features/comments/components/CommentTabs', () => ({
  CommentTabs: ({ onTabChange }: { showResolved: boolean; onTabChange: (v: boolean) => void }) => (
    <div data-testid="comment-tabs">
      <button onClick={() => onTabChange(false)}>Active</button>
      <button onClick={() => onTabChange(true)}>Resolved</button>
    </div>
  ),
}));

const mockedUseAppStore = vi.mocked(useAppStore);
const mockedUseSearchParams = vi.mocked(useSearchParams);
const mockedFetchComments = vi.mocked(clientActions.fetchCommentsAction);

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
    mockedUseAppStore.mockReturnValue(mockStore as AppState);
    mockedUseSearchParams.mockReturnValue({
      get: vi.fn().mockReturnValue(null),
    } as unknown as ReadonlyURLSearchParams);
    mockedFetchComments.mockResolvedValue({ success: true, data: [] });
  });

  it('renders correctly with no comments', async () => {
    render(<CommentsSidebar />);
    await waitFor(() => {
      expect(screen.getByText(/Comments \(0\)/)).toBeInTheDocument();
    });
  });

  it('renders comments when they exist', async () => {
    mockedUseAppStore.mockReturnValue({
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
