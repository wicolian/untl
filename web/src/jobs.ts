import { useEffect, useState } from "react";
import { optional } from "./optional";

// The job a workspace said it came to do, asked once at sign-up: "What will
// you build first?". Home shows template chips for it.
export type JobKey = "sales-poc" | "partner-portal" | "ops-console" | "other";

export const jobs: { key: JobKey; label: string; detail: string }[] = [
  { key: "sales-poc", label: "Sales POC", detail: "A proof of concept for one prospect, on their data" },
  { key: "partner-portal", label: "Partner portal", detail: "Deal registration and shared numbers for partners" },
  { key: "ops-console", label: "Ops console", detail: "Approvals and fixes on live data for your team" },
  { key: "other", label: "Something else", detail: "Start from a blank prompt" },
];

export const jobChips: Record<Exclude<JobKey, "other">, { label: string; prompt: string }[]> = {
  "sales-poc": [
    {
      label: "Usage dashboard for a prospect",
      prompt:
        "Build a usage dashboard for one prospect. Show their accounts, seats used and weekly active users from the CRM deal, with a short summary at the top.",
    },
    {
      label: "Mutual action plan",
      prompt:
        "Build a mutual action plan for a deal: steps, owner on each side, due date and status. The prospect can tick off their own steps.",
    },
    {
      label: "ROI calculator",
      prompt:
        "Build an ROI calculator for a prospect. They enter team size and hours saved per week, and see the yearly saving next to our price.",
    },
    {
      label: "Security questions tracker",
      prompt:
        "Build a tracker for a prospect's security questions: question, answer, who answered, and status. The prospect can add questions.",
    },
  ],
  "partner-portal": [
    {
      label: "Deal registration",
      prompt:
        "Build a deal registration portal. A partner signs in, registers a deal with company, size and close date, and sees the status of their deals.",
    },
    {
      label: "Partner leaderboard",
      prompt: "Build a partner leaderboard that ranks partners by registered and closed deals this quarter.",
    },
    {
      label: "Co-marketing requests",
      prompt:
        "Build a co-marketing request form for partners, with a board where our team approves or declines each request.",
    },
  ],
  "ops-console": [
    {
      label: "Refund approvals",
      prompt:
        "Build a refund approval console. Show pending refunds with the order and customer, and let a lead approve or decline each with a note.",
    },
    {
      label: "Account fixes",
      prompt:
        "Build a console to fix customer accounts: search a customer, change their plan or owner, and keep a log of every change.",
    },
    {
      label: "Incident board",
      prompt:
        "Build a field incident board. AI rates severity and spots repeats, and the team sees a live board.",
    },
  ],
};

const KEY = "untl-job";

export function rememberJob(job: JobKey) {
  try {
    localStorage.setItem(KEY, job);
  } catch {
    // Private mode: the server copy still holds it.
  }
}

function storedJob(): JobKey | null {
  try {
    const v = localStorage.getItem(KEY);
    return jobs.some((j) => j.key === v) ? (v as JobKey) : null;
  } catch {
    return null;
  }
}

// The workspace's job: the server copy when the route exists, else the one
// this browser picked at sign-up.
export function useWorkspaceJob(): JobKey | null {
  const [job, setJob] = useState<JobKey | null>(storedJob);
  useEffect(() => {
    let alive = true;
    void optional<{ job?: string | null }>("/api/workspace/job").then((r) => {
      if (!alive || r.state !== "ok") return;
      const v = r.data.job;
      if (v && jobs.some((j) => j.key === v)) setJob(v as JobKey);
    });
    return () => {
      alive = false;
    };
  }, []);
  return job;
}
