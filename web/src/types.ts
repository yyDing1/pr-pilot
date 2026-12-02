export type ThemeMode = 'dark' | 'light';

export interface RepoItem {
  repo_id: string;
  default_branch: string;
  last_synced_at: string | null;
  open_pr_count: number;
}

export interface PRItem {
  number: number;
  title: string;
  body: string;
  url: string;
  is_draft: boolean;
  author: string;
  base_ref: string;
  head_ref: string;
  head_sha: string;
  additions: number;
  deletions: number;
  changed_files_count: number;
  mergeable: string;
  review_decision: string;
  ci_state: string;
  comments_count: number;
  created_at: string;
  updated_at: string;
  areas: string[];
  has_pty?: boolean;
  pinned: boolean;
  delta_status: 'new_pr' | 'new_commit' | 'seen';
  new_comments: number;
}

export interface PromptTemplate {
  id: string;
  label: string;
  prompt: string;
}
