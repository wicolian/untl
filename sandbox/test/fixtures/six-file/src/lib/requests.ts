export type Priority = "low" | "normal" | "urgent";
export type Status = "open" | "in progress" | "done";

export type Request = {
  id: string;
  title: string;
  detail: string;
  place: string;
  priority: Priority;
  status: Status;
  at: number;
};

export const PRIORITIES: Priority[] = ["low", "normal", "urgent"];
export const STATUSES: Status[] = ["open", "in progress", "done"];

export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function countBy<T extends string>(items: Request[], key: (r: Request) => T): Record<T, number> {
  const out = {} as Record<T, number>;
  for (const item of items) {
    const k = key(item);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}
