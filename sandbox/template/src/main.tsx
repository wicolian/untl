import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import App from "./App";
import "@/kit/kit.css";
import "./index.css";

// Dark mode follows the device when the theme keeps the plain white background (src/kit/kit.css).
// A theme with its own background colour stays as the owner chose it.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const plainBackground = () => {
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--untl-background").trim().toLowerCase();
  const rgb = /^#([0-9a-f]{6})$/.exec(bg)?.[1].match(/../g)?.map((h) => parseInt(h, 16));
  return !bg || (!!rgb && Math.min(...rgb) >= 240 && Math.max(...rgb) - Math.min(...rgb) <= 8);
};
const applyScheme = () => document.documentElement.classList.toggle("dark", dark.matches && plainBackground());
applyScheme();
dark.addEventListener("change", applyScheme);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider>
      <App />
    </TooltipProvider>
    <Toaster />
  </StrictMode>,
);
