export type Item = { id: string; title: string; detail: string; team: string };
export type Source = {
  id: string;
  name: string;
  items: Item[];
  createdAt: number;
};
export type Manifest = {
  version: 1;
  kind: "review" | "checkin" | "awards";
  title: string;
  sourceId: string;
  reviewers: string[];
  reviewsPerItem: number;
  rubric: string[];
  deadline: number;
  topN: number;
};
export type Result = Item & {
  score: number | null;
  complete: boolean;
  count: number;
  rank: number | null;
};
export type GuestLink = {
  name: string;
  token: string;
  done: number;
  total: number;
};
export type Run = {
  id: string;
  manifest: Manifest;
  status: "live" | "closed";
  createdAt: number;
  closedAt: number | null;
  reason: string | null;
  done: number;
  total: number;
  guests: GuestLink[];
  results: Result[];
  resultSourceId: string | null;
};
export type State = {
  user: { name: string; email: string };
  /** An anonymous 24-hour sandbox on the hosted builder: drafts only. */
  sandbox?: boolean;
  /** The signed-in person's role here, and the workspace they act on. */
  role?: "owner" | "builder" | "viewer";
  workspace?: { id: number; name: string; shared: boolean };
  sources: Source[];
  runs: Run[];
};
export type Guest = {
  title: string;
  kind: "review" | "checkin" | "awards";
  name: string;
  deadline: number;
  rubric: string[];
  done: number;
  total: number;
  items: Item[];
  closed: boolean;
  ownServer?: boolean;
  recordOffer?: string;
  referralToken?: string;
  reminders?: {
    planned: boolean;
    allowed: boolean | null;
    quiet: boolean;
    shown: boolean;
    id?: number;
    message?: string;
    fallback?: boolean;
  };
};
