// The prompt gallery: 16 real jobs, grouped by the team that asks for them.
// Each card fills its chips into plain sentences, so a person edits names and
// dates before the plan is made. No blank-page start.

export type GalleryCategory =
  | "sales"
  | "partner"
  | "ops"
  | "customer"
  | "internal";

export const galleryCategories: { key: GalleryCategory; label: string }[] = [
  { key: "sales", label: "Sales POCs" },
  { key: "partner", label: "Partner and events" },
  { key: "ops", label: "Ops consoles" },
  { key: "customer", label: "Customer apps" },
  { key: "internal", label: "Internal tools" },
];

export type GalleryChip = { key: string; label: string; value: string };

export type GalleryPrompt = {
  id: string;
  category: GalleryCategory;
  outcome: string;
  template: string;
  chips: GalleryChip[];
  preview:
    | "dashboard"
    | "approval"
    | "integration"
    | "portal"
    | "tracker"
    | "board"
    | "poll"
    | "checklist";
};

export const galleryPrompts: GalleryPrompt[] = [
  // Sales POCs
  {
    id: "poc-dashboard",
    category: "sales",
    outcome: "A live POC dashboard a prospect can open after the call",
    template:
      "Build a POC dashboard for {prospect} from the {object} map object: key numbers, one chart over time and a table of accounts. Show that it ends on {end}.",
    chips: [
      { key: "prospect", label: "Prospect", value: "Acme Logistics" },
      { key: "object", label: "Map object", value: "Usage" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "dashboard",
  },
  {
    id: "discount-approval",
    category: "sales",
    outcome: "Deals over the discount limit wait for one decision",
    template:
      "Build a discount approval flow for {team}: deals over {limit}% discount need a decision. Each deal gets one request, and the team approves or rejects it with a reason. The app ends when the deal reaches Closed Won.",
    chips: [
      { key: "team", label: "Team", value: "Sales" },
      { key: "limit", label: "Limit", value: "20" },
    ],
    preview: "approval",
  },
  {
    id: "integration-preview",
    category: "sales",
    outcome: "Show a prospect's records flowing into the tool they use",
    template:
      "Build an integration preview for {prospect}: show the Tickets map object flowing into {target}, with a mapping table, a run button and a log of every sync. The app ends on {end}.",
    chips: [
      { key: "prospect", label: "Prospect", value: "Acme" },
      { key: "target", label: "Target tool", value: "Jira" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "integration",
  },

  // Partner and events
  {
    id: "summit-portal",
    category: "partner",
    outcome: "Partners register their team and seats for a summit",
    template:
      "Build a registration portal for {event} on {date}. Partners register company, contact, email and seats up to {seats}. Show a live list and the total seats taken. The app ends on {date}.",
    chips: [
      { key: "event", label: "Event", value: "Q1 Partner Summit" },
      { key: "date", label: "Date", value: "2027-03-12" },
      { key: "seats", label: "Seats per partner", value: "4" },
    ],
    preview: "portal",
  },
  {
    id: "hackathon-judging",
    category: "partner",
    outcome: "Teams submit, judges score, a leaderboard ranks them",
    template:
      "Build a hackathon portal for {event}: teams submit a project and repo, judges score each entry from 1 to 5, and a leaderboard ranks them. The app ends on {date}.",
    chips: [
      { key: "event", label: "Event", value: "Spring Build Day" },
      { key: "date", label: "Date", value: "2027-04-09" },
    ],
    preview: "board",
  },
  {
    id: "event-checkin",
    category: "partner",
    outcome: "Guests check in at the door and the desk closes after the event",
    template:
      "Build an event check-in desk for {event}: guests check in at the door, walk-ins add a name and team, and everyone sees who has arrived and who is still missing. Close the desk after the event on {date}.",
    chips: [
      { key: "event", label: "Event", value: "Customer Night" },
      { key: "date", label: "Date", value: "2027-02-20" },
    ],
    preview: "tracker",
  },

  // Ops consoles
  {
    id: "incident-board",
    category: "ops",
    outcome: "One war room timeline for each incident until it is resolved",
    template:
      "Build an incident war room for {team}: pick an open incident, post status updates and mitigations on one timeline, and mark it resolved with what fixed it. The app ends at resolution by {end}.",
    chips: [
      { key: "team", label: "Team", value: "Field Support" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "board",
  },
  {
    id: "inventory-console",
    category: "ops",
    outcome: "Stock counts that refuse an order below zero",
    template:
      "Build an inventory console for {warehouse}: products with stock and a reorder point of {low}. Staff place orders that reduce stock, and an order is refused when stock would go below zero. The app ends on {end}.",
    chips: [
      { key: "warehouse", label: "Warehouse", value: "Main" },
      { key: "low", label: "Reorder at", value: "10" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "dashboard",
  },
  {
    id: "admin-console",
    category: "ops",
    outcome: "Change records with a before and after and an audit log",
    template:
      "Build an admin console over the {object} map object: pick a record, change its allowed fields with a before and after preview, save with a reason, and keep an audit log. The app ends on {end}.",
    chips: [
      { key: "object", label: "Map object", value: "Accounts" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "tracker",
  },
  {
    id: "triage-queue",
    category: "ops",
    outcome: "A support queue with assign, close and a ticket for real bugs",
    template:
      "Build a triage queue for {queue} tickets: a list with priority and owner, assign and close with a note, and create a {target} ticket for real bugs. The app ends on {end}.",
    chips: [
      { key: "queue", label: "Queue", value: "Support" },
      { key: "target", label: "Target tool", value: "Jira" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "approval",
  },

  // Customer apps
  {
    id: "feedback-board",
    category: "customer",
    outcome: "Customers post requests and vote; the team marks what ships",
    template:
      "Build a customer feedback board for {product}: customers add requests with a name, everyone votes once per request, and the team marks each one planned or shipped. The app ends on {end}.",
    chips: [
      { key: "product", label: "Product area", value: "Onboarding" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "board",
  },
  {
    id: "seat-booking",
    category: "customer",
    outcome: "Book seats up to the limit, then a waiting list",
    template:
      "Build a seat booking page for {event} with {seats} seats. People book with a name and email; bookings past the limit join a waiting list and the page says so. The app ends on {date}.",
    chips: [
      { key: "event", label: "Event", value: "Training day" },
      { key: "seats", label: "Seats", value: "24" },
      { key: "date", label: "Date", value: "2027-02-05" },
    ],
    preview: "portal",
  },
  {
    id: "onboarding-tracker",
    category: "customer",
    outcome: "Each new account gets a checklist and a go-live date",
    template:
      "Build a customer onboarding tracker for {customer} accounts: steps with an owner and status, a progress bar per account, and a go-live button that unlocks when every step is done. The app ends at go-live on {end}.",
    chips: [
      { key: "customer", label: "Accounts", value: "new" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "checklist",
  },

  // Internal tools
  {
    id: "renewal-tracker",
    category: "internal",
    outcome: "At-risk accounts with a save plan and a renewal date",
    template:
      "Build a renewal risk review for {owner}: accounts from the map with renewal date and risk, a save plan with an owner on each account, and a mark renewed action. The app ends at the renewal date on {end}.",
    chips: [
      { key: "owner", label: "Owner", value: "My team" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "checklist",
  },
  {
    id: "lunch-poll",
    category: "internal",
    outcome: "Everyone votes, live counts, one winner",
    template:
      "Build a team lunch poll with five places to pick from: Thai Garden, Pizza Corner, Dosa House, Noodle Bar and Salad Stop. Each person enters a name and picks one place, can change the pick later, and sees live counts and the winner. The app ends on {end}.",
    chips: [{ key: "end", label: "End date", value: "2027-01-31" }],
    preview: "poll",
  },
  {
    id: "equipment-loan",
    category: "internal",
    outcome: "Who has which item, due dates, overdue flagged",
    template:
      "Build an equipment loan log for {team}: items with who has them and due dates, checkout and return actions, and overdue items highlighted. The app ends on {end}.",
    chips: [
      { key: "team", label: "Team", value: "Operations" },
      { key: "end", label: "End date", value: "2027-01-31" },
    ],
    preview: "tracker",
  },
];

export function fillPrompt(prompt: GalleryPrompt, values: Record<string, string>) {
  return prompt.template.replace(/\{(\w+)\}/g, (whole, key: string) => {
    const chip = prompt.chips.find((c) => c.key === key);
    const value = (values[prompt.id + ":" + key] ?? chip?.value ?? "").trim();
    return value || whole;
  });
}
