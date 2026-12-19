#!/usr/bin/env node
// Regenerates the tables in docs/build-log.md from real GitHub data.
//
// Run from the repo root: node scripts/build-log.mjs
// Needs: gh (signed in, read access to wicolian/untl) and git.
//
// Nexus-built marking. PR bodies and commits carry no machine-readable
// "built through Nexus" marker, so the evidence is the list in docs/nexus.md
// ("Which pull requests"), counted on 19 Dec 2026 from builder session logs by
// matching each git push to the PR branch. If docs/nexus.md changes, update
// NEXUS_RANGES here and run this script again.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const REPO = "wicolian/untl";
const DOC = "docs/build-log.md";

// Ranges from docs/nexus.md: 79 merged PRs whose branch was pushed from a
// Nexus-routed builder session.
const NEXUS_RANGES = [
  [30, 47], [49, 49], [51, 57], [59, 80], [82, 82], [90, 107],
  [112, 112], [114, 116], [119, 119], [123, 123], [133, 136],
  [140, 140], [145, 145],
];

// Started from a Nexus-written draft, finished by Claude through three review
// rounds (docs/nexus.md). Not counted as Nexus-built.
const NEXUS_DRAFT_ONLY = new Set([146]);

const NEXUS = new Set();
for (const [a, b] of NEXUS_RANGES) for (let n = a; n <= b; n++) NEXUS.add(n);

// Phases are contiguous PR number ranges. The "delivered" sentences are
// editorial summaries taken from the PR titles and bodies in each range.
const PHASES = [
  {
    name: "Foundation",
    from: 1,
    to: 29,
    delivered: "Built the Untl workspace, the manifest runtime, temporary review rooms, custom apps from selected fields, AWS launches with Slack approvals, sign-up, agent task claiming, and archive export. Built with Codex and Claude directly.",
  },
  {
    name: "Run-time Nexus features",
    from: 30,
    to: 49,
    delivered: "Added Nexus receipts with cost, the hosted demo allowance, Summarize and Ask, Fix with Nexus, Translate, retries, the results report, agent drafts and Run again.",
  },
  {
    name: "Agents, search and hardening",
    from: 51,
    to: 82,
    delivered: "Added the agent quick start and packaged skill with attack tests, generator evaluation rounds, live build progress, draft versions, search across closed apps, budget and limit fixes, starter apps, and benchmarks.",
  },
  {
    name: "Security review",
    from: 83,
    to: 89,
    delivered: "Codex built safer answers and downloads, versioned answers, delegated tasks, signed owner decisions and scoped agent tools.",
  },
  {
    name: "Limits, stand-ins and billing",
    from: 90,
    to: 110,
    delivered: "Added run-again settings, decision history with evidence, stand-in webhooks and recovery, shared scorecards, fair per-workspace build slots, checker version 5, time-limited access links, template import checks, reviewed live product queries, plan tiers with spend limits, and post-build checks.",
  },
  {
    name: "App platform, builder and connectors",
    from: 112,
    to: 143,
    delivered: "Added AI steps and live records, the app assistant, the .untl.html app file with versions, voice input, the new start screen and templates, the full-window editor, app tools, the microVM React project builder, app tables and server functions, self-host, the Postgres, HTTP API and Jira connectors, and the design kit.",
  },
  {
    name: "Business map, sharing and domains",
    from: 144,
    to: 146,
    delivered: "Added the Business map of sources, objects, apps and access, rewrote the landing page around it, and served link apps on the owner's own subdomain with email sign-in.",
  },
  {
    name: "GTM and judge copy",
    from: 147,
    to: 153,
    delivered: "Told one true story for judges in README, docs and site, seeded demo workspaces with a sample company, added map link editing, started the shared object store for self-host, moved Studio to a shadcn foundation, fixed folder pages and 404 on untl.fyi, and corrected final judge copy.",
  },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const IST_OFFSET_MIN = 5 * 60 + 30; // UTC+5:30, no daylight saving
const PST_OFFSET_MIN = -8 * 60; // UTC-8 in December (PST)

function fmtTime(iso, offsetMin) {
  const t = new Date(new Date(iso).getTime() + offsetMin * 60000);
  const mon = MONTHS[t.getUTCMonth()];
  const day = String(t.getUTCDate()).padStart(2, "0");
  const hh = String(t.getUTCHours()).padStart(2, "0");
  const mm = String(t.getUTCMinutes()).padStart(2, "0");
  return `${mon} ${day} ${hh}:${mm}`;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function minutes(a, b) {
  return (new Date(b) - new Date(a)) / 60000;
}

function mark(p) {
  if (NEXUS.has(p.number)) return "yes";
  if (NEXUS_DRAFT_ONLY.has(p.number)) return "draft";
  return "no";
}

function fetchPRs() {
  const raw = execFileSync(
    "gh",
    [
      "pr", "list", "-R", REPO, "--state", "merged", "--limit", "300",
      "--json", "number,title,createdAt,mergedAt,additions,deletions",
    ],
    { maxBuffer: 64 * 1024 * 1024, encoding: "utf8" },
  );
  return JSON.parse(raw).sort((a, b) => a.number - b.number);
}

function firstCommitISO() {
  const raw = execFileSync("git", ["log", "--reverse", "--format=%cI"], {
    encoding: "utf8",
  });
  return raw.split("\n")[0].trim();
}

function renderPhases(prs) {
  const rows = [
    "| Phase | PRs | First opened (PST / IST) | Last merged (PST / IST) | PR count | Nexus-built | Nexus share | Delivered |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | --- |",
  ];
  for (const ph of PHASES) {
    const set = prs.filter((p) => p.number >= ph.from && p.number <= ph.to);
    if (set.length === 0) continue;
    const firstOpen = set.reduce((a, p) => (p.createdAt < a ? p.createdAt : a), set[0].createdAt);
    const lastMerge = set.reduce((a, p) => (p.mergedAt > a ? p.mergedAt : a), set[0].mergedAt);
    const n = set.filter((p) => NEXUS.has(p.number)).length;
    const share = Math.round((n / set.length) * 100);
    rows.push(
      `| ${ph.name} | #${ph.from} to #${ph.to} | ${fmtTime(firstOpen, PST_OFFSET_MIN)} / ${fmtTime(firstOpen, IST_OFFSET_MIN)} | ${fmtTime(lastMerge, PST_OFFSET_MIN)} / ${fmtTime(lastMerge, IST_OFFSET_MIN)} | ${set.length} | ${n} | ${share}% | ${ph.delivered} |`,
    );
  }
  return rows.join("\n");
}

function renderPRs(prs) {
  const rows = [
    "| PR | Title | Opened (PST) | Opened (IST) | Merged (PST) | Merged (IST) | Minutes open | Lines changed | Nexus-built |",
    "| --- | --- | --- | --- | --- | --- | ---: | ---: | --- |",
  ];
  for (const p of prs) {
    const title = p.title.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    const mins = Math.round(minutes(p.createdAt, p.mergedAt) * 10) / 10;
    const lines = (p.additions + p.deletions).toLocaleString("en-US");
    rows.push(
      `| [#${p.number}](https://github.com/${REPO}/pull/${p.number}) | ${title} | ${fmtTime(p.createdAt, PST_OFFSET_MIN)} | ${fmtTime(p.createdAt, IST_OFFSET_MIN)} | ${fmtTime(p.mergedAt, PST_OFFSET_MIN)} | ${fmtTime(p.mergedAt, IST_OFFSET_MIN)} | ${mins} | ${lines} | ${mark(p)} |`,
    );
  }
  return rows.join("\n");
}

function renderTotals(prs, firstCommit) {
  const nexusCount = prs.filter((p) => NEXUS.has(p.number)).length;
  const lines = prs.reduce((a, p) => a + p.additions + p.deletions, 0);
  const openMins = prs.map((p) => minutes(p.createdAt, p.mergedAt));
  const med = Math.round(median(openMins) * 10) / 10;
  const maxMins = Math.round(Math.max(...openMins) * 10) / 10;
  const maxPR = prs.find((p) => minutes(p.createdAt, p.mergedAt) === Math.max(...openMins));
  const firstMerge = prs.reduce((a, p) => (p.mergedAt < a ? p.mergedAt : a), prs[0].mergedAt);
  const lastMerge = prs.reduce((a, p) => (p.mergedAt > a ? p.mergedAt : a), prs[0].mergedAt);
  const rows = [
    "| Measure | Value |",
    "| --- | --- |",
    `| Merged pull requests | ${prs.length} |`,
    `| Nexus-built pull requests | ${nexusCount} |`,
    `| Nexus-built share | ${Math.round((nexusCount / prs.length) * 100)}% |`,
    `| First commit | ${fmtTime(firstCommit, PST_OFFSET_MIN)} PST / ${fmtTime(firstCommit, IST_OFFSET_MIN)} IST |`,
    `| First merge | ${fmtTime(firstMerge, PST_OFFSET_MIN)} PST / ${fmtTime(firstMerge, IST_OFFSET_MIN)} IST |`,
    `| Last merge in this log | ${fmtTime(lastMerge, PST_OFFSET_MIN)} PST / ${fmtTime(lastMerge, IST_OFFSET_MIN)} IST |`,
    `| Total lines changed (additions + deletions) | ${lines.toLocaleString("en-US")} |`,
    `| Median minutes from open to merge | ${med} |`,
    `| Longest open pull request | ${maxMins} minutes (#${maxPR.number}) |`,
  ];
  return rows.join("\n");
}

function replaceBlock(content, id, block) {
  const start = `<!-- build-log:${id}:start -->`;
  const end = `<!-- build-log:${id}:end -->`;
  const i = content.indexOf(start);
  const j = content.indexOf(end);
  if (i === -1 || j === -1 || j < i) {
    throw new Error(`Markers for "${id}" not found in ${DOC}`);
  }
  return content.slice(0, i + start.length) + "\n" + block + "\n" + content.slice(j);
}

const prs = fetchPRs();
const firstCommit = firstCommitISO();
let doc = readFileSync(DOC, "utf8");
doc = replaceBlock(doc, "phases", renderPhases(prs));
doc = replaceBlock(doc, "prs", renderPRs(prs));
doc = replaceBlock(doc, "totals", renderTotals(prs, firstCommit));
writeFileSync(DOC, doc);

const nexusCount = prs.filter((p) => NEXUS.has(p.number)).length;
console.log(
  `Wrote ${DOC}: ${prs.length} merged PRs, ${nexusCount} Nexus-built, first commit ${firstCommit}`,
);
