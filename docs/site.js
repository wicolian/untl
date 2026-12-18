const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const one = (s) => document.querySelector(s),
  all = (s) => Array.from(document.querySelectorAll(s));
const root = document.documentElement,
  nav = one("nav"),
  menu = one(".menu");
function setMenu(value) {
  nav.toggleAttribute("data-open", value);
  menu.setAttribute("aria-expanded", value);
}
menu.onclick = () => setMenu(!nav.hasAttribute("data-open"));
document.addEventListener("click", (e) => {
  if (!menu.contains(e.target)) setMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && nav.hasAttribute("data-open")) {
    setMenu(false);
    menu.focus();
  }
});
nav.addEventListener("focusout", (e) => {
  if (!nav.contains(e.relatedTarget)) setMenu(false);
});
const cases = [
  [
    "“Review new pull requests in our web repo until our usual reviewer comes back online.”",
    [
      "AI builds a reviewer and tests it on a sample pull request.",
      "Allows comments on one repository. Blocks merges.",
      "Starts an isolated worker for incoming pull requests.",
      "Start reviewer",
    ],
    [
      "AI reviewed 8 pull requests and left 3 comments.",
      "Checks whether the regular reviewer has recovered.",
      "One worker is listening for new pull requests.",
      "Simulate recovery",
    ],
    [
      "AI verified that the regular reviewer is back and saved a review log.",
      "Ends the temporary reviewer’s repository access.",
      "Worker stopped. The 3 comments stay on the original pull requests.",
      "Replay demo",
    ],
  ],
  [
    "“Build a check-in app for our meetup. Give volunteers access until Friday at 6 pm.”",
    [
      "AI builds a guest list with a check-in button and tests duplicate entries.",
      "Lets volunteers check in guests. Only the organizer can export the list.",
      "Prepares a private web app and temporary storage.",
      "Open check-in",
    ],
    [
      "AI counted 86 arrivals out of 100 guests and checked for duplicates.",
      "Keeps the app open until 6 pm local time.",
      "One app is running with an event database.",
      "Skip to 6 pm",
    ],
    [
      "AI reconciled the final count and saved the attendance report.",
      "Revokes volunteer access at 6 pm.",
      "App and temporary storage removed. The organizer keeps the report.",
      "Replay demo",
    ],
  ],
  [
    "“Track 300 migrations for 48 hours. Give support read-only access and cap AI spend at $20.”",
    [
      "AI builds a progress tracker and checks it against sample migration events.",
      "Gives support read-only access. Engineering can flag issues.",
      "Starts a dashboard and a worker that reads migration events.",
      "Start tracking",
    ],
    [
      "AI matched 298 completed migrations and flagged 2 for follow-up.",
      "Keeps the dashboard read-only and checks each model call against the $20 limit.",
      "The dashboard is live. The worker is watching for failed migrations.",
      "Skip to 48 hours",
    ],
    [
      "AI saved the migration report and created 2 follow-up tickets.",
      "Closes the event stream and revokes access after 48 hours.",
      "Dashboard and worker stopped. The tickets stay in the issue tracker.",
      "Replay demo",
    ],
  ],
];
// Example costs and context for the three simulated jobs. No provider calls are made.
const projects = [
  {
    context: "GitHub, Web team’s review rules",
    output: "GitHub, Review comments and report",
    spend: [0.42, 2.38, 2.45],
  },
  {
    context: "Sheets, Guest list and volunteer roles",
    output: "Sheets, Attendance report for the organizer",
    spend: [0.28, 0.74, 0.8],
  },
  {
    context: "Linear, Account IDs and team roles",
    output: "Linear, Migration report and 2 issues",
    spend: [0.65, 11.36, 11.84],
  },
];
const layers = [
  [
    "A sandbox for each job",
    "Each server action runs in a fresh sandbox. When the link closes, the organizer keeps the results.",
  ],
  [
    "AI runs the workflow",
    "Describe the job and select a model. Review the app before launch, then save its code to run again without another model call.",
  ],
  [
    "Your workspace stays",
    "Connect datasets and define how they relate. Choose the fields your app can use and save its results for the next job.",
  ],
];
function showLayer(n) {
  one(".visual").dataset.layer = n;
  all(".layer").forEach((b, i) => b.setAttribute("aria-pressed", n === i));
  one("#layer-title").textContent = layers[n][0];
  one("#layer-copy").textContent = layers[n][1];
  showChange(one("figcaption"));
}
all(".layer").forEach((b, i) => (b.onclick = () => showLayer(i)));
const art = one("#stack");
const small = matchMedia("(max-width:680px)");
function fit() {
  art.setAttribute("viewBox", small.matches ? "148 0 964 398" : "0 0 1260 408");
}
small.addEventListener("change", fit);
fit();
let seed = 197;
const rand = () => {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 4294967296;
};
let lines = "";
for (let side of [-1, 1]) {
  lines +=
    '<g transform="translate(630 0) scale(' +
    side +
    ' 1)" stroke="var(--accent)" stroke-width="1" fill="none">';
  for (let j = -5; j <= 5; j++) {
    const start = 210 + j * 7,
      dx = 160 + (7 - Math.abs(j)) * 8,
      dy = j * 16,
      end = start + dy;
    const length = 485 + rand() * 173,
      highlight = j === 0 || Math.abs(j) === 4;
    const line =
      "M58 " + start + "H" + dx + "l" + Math.abs(dy) + " " + dy + "H" + length;
    lines +=
      '<path d="' +
      line +
      '" opacity="' +
      (highlight ? 0.48 : 0.12 + rand() * 0.1) +
      '"/><circle cx="' +
      length +
      '" cy="' +
      end +
      '" r="3" fill="var(--accent)" opacity=".6"/>';
    if (highlight)
      lines +=
        '<path class="pulse" d="' +
        line +
        '" stroke-width="2" stroke-dasharray="22 660" style="animation-delay:' +
        -rand() * 4 +
        's"/>';
  }
  for (let i = 0; i < 185; i++) {
    const d = rand(),
      x = 315 + 310 * d,
      y = 210 + (rand() - 0.49) * (105 + d * 310);
    const size = 1 + rand() * rand() * 6;
    lines +=
      '<rect x="' +
      Math.floor(x) +
      '" y="' +
      Math.floor(y) +
      '" width="' +
      size +
      '" height="' +
      size +
      '" fill="var(--accent)" stroke="none" opacity="' +
      (0.08 + rand() * 0.5) +
      '"/>';
  }
  lines += "</g>";
}
one("#wires").innerHTML = lines;
let dark = false;
const theme = one(".theme");
function setTheme(v) {
  dark = v;
  root.dataset.mode = dark ? "dark" : "light";
  theme.setAttribute(
    "aria-label",
    "Switch to " + (dark ? "light" : "dark") + " mode",
  );
  one('meta[name="theme-color"]').content = dark ? "#101218" : "#fafbfc";
}
theme.onclick = () => {
  setTheme(!dark);
  try {
    localStorage.setItem("untl-theme", root.dataset.mode);
  } catch {}
};
try {
  setTheme(localStorage.getItem("untl-theme") === "dark");
} catch {
  setTheme(false);
}
const records = [
  [
    "reviews",
    "pull_request,comment",
    [
      "Check the empty state",
      "Preserve the filter on refresh",
      "Add an accessible label",
    ].map((text, i) => [630 + i, text]),
  ],
  [
    "check-in",
    "guest_id,status",
    Array.from({ length: 100 }, (_, i) => [
      "Guest-" + (i + 1),
      i < 86 ? "Checked in" : "Absent",
    ]),
  ],
  [
    "migration",
    "account_id,result,issue",
    Array.from({ length: 300 }, (_, i) => [
      "Account-" + (i + 1),
      i < 298 ? "Moved" : "Follow up",
      i < 298 ? "" : "MIG-" + (i - 297),
    ]),
  ],
];
let selected = 0,
  phase = 0;
function update(animate = true) {
  const [result, permissions, infra, button] = cases[selected][phase + 1];
  all(".tabs button").forEach((el, i) =>
    el.setAttribute("aria-pressed", i === selected),
  );
  one(".quote").textContent = cases[selected][0];
  all(".steps button").forEach((el, i) =>
    el.setAttribute("aria-pressed", i === phase),
  );
  const project = projects[selected];
  const cost = project.spend[phase];
  const budget = one("#budget");
  budget.value = cost;
  one("#spend").textContent = `$${cost.toFixed(2)} of $${budget.max}`;
  one("#context-state").textContent =
    phase === 2 ? project.output : project.context;
  one("#harness-state").textContent = permissions;
  one("#infra-state").textContent = infra;
  one("#result").textContent = result;
  one("#next span").textContent = button;
  if (animate) showChange(one(".scene [aria-live]"));
  const file = one("#output"),
    [name, header, rows] = records[selected];
  file.hidden = phase !== 2;
  if (phase === 2) {
    file.download = "untl-sample-" + name + ".csv";
    file.href =
      "data:text/csv;charset=utf-8," +
      encodeURIComponent(
        [header, ...rows.map((r) => r.join(","))].join("\r\n"),
      );
  } else file.removeAttribute("href");
}
all(".tabs button").forEach((btn, i) => {
  btn.onclick = () => {
    selected = i;
    phase = 0;
    update();
  };
});
one("#next").onclick = () => {
  phase = (phase + 1) % 3;
  update();
};
update(false);

all(".steps button").forEach(
  (b, i) =>
    (b.onclick = () => {
      phase = i;
      update();
    }),
);

// The workspace remains in place while the app is built and retired.
// Only redraw the slice of the top plate that is changing.
const visual = one(".visual");
const motion = one(".motion");
const reveal = one("#reveal");
const fragments = one("#fragments");
const whole = "M-160 -100H160V100H-160Z";
const strips = Array.from({ length: 40 }, () => rand() * 36 - 18);
const pixels = Array.from({ length: 380 }, () => {
  const u = rand() - 0.5,
    v = rand() - 0.5;
  return {
    x: (u - v) * 150,
    y: (u + v) * 74 + rand() * 14,
    reach: 60 + rand() * 160,
    rise: rand() * 130 - 80,
    size: 2 + rand() * 4,
  };
});
function drawPlate(progress) {
  const edge = 188 - progress * 376;
  let mask = "",
    dust = "";
  for (let row = 0; row < strips.length; row++) {
    const width = Math.max(0, Math.min(320, edge + strips[row] + 160));
    mask += `M-160 ${-100 + row * 5}h${width.toFixed(1)}v5.1h-${width.toFixed(1)}Z`;
  }
  for (const p of pixels) {
    const t = (p.x - edge) / 166;
    if (t <= 0 || t >= 1) continue;
    const x = p.x + p.reach * t * t;
    const y = p.y + p.rise * t;
    const w = Math.round(p.size * (1 - t * t) * 10) / 10;
    const half = w / 2;
    dust += `M${x.toFixed(1)} ${y.toFixed(1)}l${w} ${half}v${w}l-${w} ${half}-${w} -${half}v-${w}Z`;
  }
  reveal.setAttribute("d", mask);
  fragments.setAttribute("d", dust);
  fragments.style.opacity = String((1 - progress ** 6) * 0.94);
}
let elapsed = 0,
  previousTime = 0,
  frame = 0,
  visible = true,
  paused = false;
function restorePlate() {
  reveal.setAttribute("d", whole);
  fragments.removeAttribute("d");
}
function renderFrame(time) {
  if (!previousTime) previousTime = time;
  const dt = time - previousTime;
  if (dt >= 32) {
    previousTime = time;
    elapsed = (elapsed + Math.min(dt, 60)) % 11000;
    if (elapsed < 1550) drawPlate(1 - elapsed / 1550);
    else if (elapsed >= 9000) drawPlate((elapsed - 9000) / 2000);
    else if (reveal.getAttribute("d") !== whole) restorePlate();
  }
  frame = requestAnimationFrame(renderFrame);
}
function syncMotion() {
  cancelAnimationFrame(frame);
  previousTime = 0;
  motion.hidden = reducedMotion.matches;
  visual.classList.toggle("paused", paused);
  visual.classList.toggle("offscreen", !visible);
  motion.setAttribute(
    "aria-label",
    paused ? "Play animation" : "Pause animation",
  );
  if (reducedMotion.matches || paused) {
    restorePlate();
    elapsed = 1700;
    return;
  }
  if (visible && !document.hidden) frame = requestAnimationFrame(renderFrame);
}
if (motion)
  motion.onclick = () => {
    paused = !paused;
    syncMotion();
  };
if (motion) {
  document.addEventListener("visibilitychange", syncMotion);
  reducedMotion.addEventListener("change", syncMotion);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    syncMotion();
  }).observe(art);
  syncMotion();
}
function showChange(target) {
  if (reducedMotion.matches) return;
  target.animate(
    [
      { opacity: 0.4, transform: "translateY(5px)" },
      { opacity: 1, transform: "translateY(0)" },
    ],
    { duration: 320, easing: "cubic-bezier(.22,.7,.2,1)" },
  );
}

// Business map: temporary apps appear and fade while the map stays.
const mapStage = one("#map-stage");
if (mapStage) {
  const tiles = all(".app-tile");
  const mapMotion = one(".map-motion");
  let appIndex = 0,
    appTimer = 0,
    appPaused = false,
    appVisible = true;
  function paintApp() {
    tiles.forEach((tile, i) => tile.classList.toggle("live", i === appIndex));
  }
  function syncApps() {
    clearInterval(appTimer);
    appTimer = 0;
    const still = reducedMotion.matches;
    mapStage.classList.toggle("still", still);
    mapStage.classList.toggle("paused", appPaused);
    if (mapMotion) {
      mapMotion.hidden = still;
      mapMotion.setAttribute(
        "aria-label",
        appPaused ? "Play app animation" : "Pause app animation",
      );
    }
    paintApp();
    if (still) return;
    if (!appPaused && appVisible && !document.hidden) {
      appTimer = setInterval(() => {
        appIndex = (appIndex + 1) % tiles.length;
        paintApp();
      }, 2600);
    }
  }
  if (mapMotion)
    mapMotion.onclick = () => {
      appPaused = !appPaused;
      syncApps();
    };
  document.addEventListener("visibilitychange", syncApps);
  reducedMotion.addEventListener("change", syncApps);
  new IntersectionObserver(([entry]) => {
    appVisible = entry.isIntersecting;
    syncApps();
  }).observe(mapStage);
  syncApps();
}
