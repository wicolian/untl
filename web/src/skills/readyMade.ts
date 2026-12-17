import {
  CalendarCheck,
  Clipboard,
  ClipboardCheck,
  Layers3,
  MessageSquareText,
  PackageCheck,
  RefreshCw,
  Vote,
} from "lucide-react";

export const readyMade = [
  {
    title: "Event check-in",
    detail: "Guests check in and the team sees who arrived",
    load: () => import("./event-checkin.html?raw").then((m) => m.default),
    icon: ClipboardCheck,
  },
  {
    title: "Team poll",
    detail: "Everyone votes on a lunch place and the leader shows",
    load: () => import("./team-poll.html?raw").then((m) => m.default),
    icon: Vote,
  },
  {
    title: "Stock count follow-up",
    detail: "Count items and highlight shortages and overages",
    load: () => import("./stock-followup.html?raw").then((m) => m.default),
    icon: PackageCheck,
  },
  {
    title: "Shift swap",
    detail: "Post a shift and let a teammate offer cover",
    load: () => import("./shift-swap.html?raw").then((m) => m.default),
    icon: RefreshCw,
  },
  {
    title: "Customer feedback",
    detail: "Collect ratings and comments and see the average",
    load: () => import("./customer-feedback.html?raw").then((m) => m.default),
    icon: MessageSquareText,
  },
  {
    title: "Equipment loan",
    detail: "Check equipment out, return it and see who has it",
    load: () => import("./equipment-loan.html?raw").then((m) => m.default),
    icon: Layers3,
  },
  {
    title: "Training sign-up",
    detail: "Sign people up for sessions and waitlist when full",
    load: () => import("./training-signup.html?raw").then((m) => m.default),
    icon: CalendarCheck,
  },
  {
    title: "Incident log",
    detail: "Log incidents and mark them resolved",
    load: () => import("./incident-log.html?raw").then((m) => m.default),
    icon: Clipboard,
  },
];
