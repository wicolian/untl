# Generator evaluation: generator-round2-old-normal-1

Method: 36 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 27 passed every check. Failures: JS error 0, main action 2, state saved 6, state restored 9, overflow 0, generation 0. Generation time median 3.7 s (max 5.8 s), tokens total 250613, cost total $0.246660. Retries: 0 of 36 generations needed more than one Nexus call (36 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 3.1 | 6098 | $0.005548 | radio:Pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 5.8 | 7338 | $0.007420 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 5.8 | 6952 | $0.006841 | radio:morning \| title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 3.1 | 6026 | $0.005452 | radio:morning \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 3.6 | 7050 | $0.006996 | select:select=food; checkbox:Packed: Tent and stakes; checkbox:Packed: Ground tarp \| title: Two-Day Camping Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.6 | 6046 | $0.005485 | checkbox:Turn on the espresso machine and let it warm up \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.3 | 7433 | $0.007568 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.7 | 9527 | $0.010730 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: only 1 of 3 saved values shown after reload | ok | 3.9 | 6727 | $0.006528 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 3.6 | 6100 | $0.005591 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.5 | 6013 | $0.005447 | select:select=2; select:select=07:30 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 3.5 | 6869 | $0.006733 | select:select=Beacon \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.7 | 5408 | $0.004546 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.6 | 6681 | $0.006453 | select:select=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 3.6 | 5349 | $0.004460 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.5 | 6103 | $0.005591 | title: Guess the Number |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 4.1 | 6985 | $0.006837 | title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.0 | 6184 | $0.005645 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.6 | 6069 | $0.005470 | radio:rice \| title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.6 | 6480 | $0.006053 | checkbox:காலைக் கூட்டத்திற்கான தயாரிப்பு \| title: இன்றைய வேலைப் பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.9 | 9826 | $0.011206 | select:select=high; select:Filter tasks=all; select:Sort tasks=priority \| title: Team Pulse — shared board for a small … |
| p22 | vague | A little tool for my shop. | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 5.6 | 10385 | $0.012046 | select:select=card; select:Filter by payment=cash; select:Filter by day=today \| title: Corner Shop — Till &amp; Ledger |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 4.5 | 8357 | $0.008719 | select:session=afternoon; checkbox:veg \| title: Community Coding Day — Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 5.2 | 8913 | $0.009706 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 3.7 | 6382 | $0.006007 | title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.7 | 6671 | $0.006443 | checkbox:needMat \| title: Saturday Morning Yoga — Sign-up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | FAIL: no visible or saved change after clicked "Add task" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.3 | 8044 | $0.008505 | checkbox:Clean inside oven and stovetop in Kitchen \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 5.1 | 7073 | $0.007044 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 5.6 | 7136 | $0.007138 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 4.6 | 7269 | $0.007331 | select:select=Birch \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | FAIL: no visible or saved change after clicked "Add entry" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.6 | 7241 | $0.007305 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | ok | ok | 3.4 | 6291 | $0.005876 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 4.4 | 6567 | $0.006225 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.8 | 6043 | $0.005434 | title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 3.8 | 5601 | $0.004867 | title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.9 | 7376 | $0.007414 | title: Community Garden Plot Planner |
