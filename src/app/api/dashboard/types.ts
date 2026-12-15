export interface WorkspaceUrlStatRecord {
  url: string;
  lastActive: Date;
  count: number;
}

export interface WorkspacePage {
  url: string;
  path: string;
  commentCount: number;
  lastActiveIso: string;
}

export interface GroupedWorkspace {
  domain: string;
  favicon: string;
  lastActiveIso: string;
  totalComments: number;
  pages: WorkspacePage[];
}
