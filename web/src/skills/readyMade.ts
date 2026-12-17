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
import eventCheckin from "./event-checkin.html?raw";
import teamPoll from "./team-poll.html?raw";
import stockFollowup from "./stock-followup.html?raw";
import shiftSwap from "./shift-swap.html?raw";
import customerFeedback from "./customer-feedback.html?raw";
import equipmentLoan from "./equipment-loan.html?raw";
import trainingSignup from "./training-signup.html?raw";
import incidentLog from "./incident-log.html?raw";

export const readyMade = [
  {
    title: "Event check-in",
    detail: "Guests check in and the team sees who arrived",
    html: eventCheckin,
    icon: ClipboardCheck,
  },
  {
    title: "Team poll",
    detail: "Everyone votes on a lunch place and the leader shows",
    html: teamPoll,
    icon: Vote,
  },
  {
    title: "Stock count follow-up",
    detail: "Count items and highlight shortages and overages",
    html: stockFollowup,
    icon: PackageCheck,
  },
  {
    title: "Shift swap",
    detail: "Post a shift and let a teammate offer cover",
    html: shiftSwap,
    icon: RefreshCw,
  },
  {
    title: "Customer feedback",
    detail: "Collect ratings and comments and see the average",
    html: customerFeedback,
    icon: MessageSquareText,
  },
  {
    title: "Equipment loan",
    detail: "Check equipment out, return it and see who has it",
    html: equipmentLoan,
    icon: Layers3,
  },
  {
    title: "Training sign-up",
    detail: "Sign people up for sessions and waitlist when full",
    html: trainingSignup,
    icon: CalendarCheck,
  },
  {
    title: "Incident log",
    detail: "Log incidents and mark them resolved with a note",
    html: incidentLog,
    icon: Clipboard,
  },
];
