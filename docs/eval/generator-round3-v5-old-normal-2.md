# Generator evaluation: generator-round3-v5-old-normal-2

Re-scored from the saved HTML of docs/eval/generator-round3-old-normal-2.json without generating again, using checker version 5 (version 5: input type before label, prefilled dates left alone, and one form fill and submit after the first click). Method: 36 prompts through a local Untl server with Nexus Auto, 2 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 5):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 29 passed every check. Failures: JS error 0, main action 1, state saved 3, state restored 6, overflow 1, generation 0. Generation time median 5.0 s (max 20.2 s), tokens total 251449, cost total $0.258997. Retries: 0 of 36 generations needed more than one Nexus call (36 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 5.0 | 5876 | $0.005234 | radio:pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 7.3 | 6409 | $0.006043 | title: Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 5.6 | 6754 | $0.006544 | radio:Morning \| title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 5.0 | 6491 | $0.006150 | radio:morning \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 4.0 | 6599 | $0.006333 | select:Group=food; checkbox:Tent + poles + pegs; checkbox:Tarp / groundsheet \| title: Two-Day Camping Packing List |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 4.5 | 6822 | $0.007496 | checkbox:box; checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.4 | 6711 | $0.006499 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.4 | 8063 | $0.008535 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | ok | ok | 4.8 | 6237 | $0.005781 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 3.5 | 7138 | $0.007148 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 5.0 | 5999 | $0.005426 | input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 6.5 | 7564 | $0.007776 | select:room=Beacon \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 4.3 | 5682 | $0.004967 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 4.5 | 7062 | $0.007035 | select:select=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.7 | 5936 | $0.005328 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.9 | 6688 | $0.006456 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 4.5 | 6213 | $0.005676 | checkbox:Checked in: Asha Rao \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 6.1 | 7286 | $0.007259 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.6 | 5787 | $0.005047 | radio:சோறு + சாம்பார் \| title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.4 | 6457 | $0.006018 | checkbox:காலைக் கூட்டத்திற்கான குறிப்புகளைத் தயார் செய் \| title: இன்றைய வேலைப் பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 6.3 | 10202 | $0.011770 | select:owner=Alex; select:priority=high; select:select=xmxrps8c6nl3kj; checkbox:Mark "Create accounts and tools access"… |
| p22 | vague | A little tool for my shop. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 8.0 | 9045 | $0.010036 | title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | FAIL: after action: scrollWidth 453 > 368 | 5.9 | 9686 | $0.010712 | select:session=afternoon; checkbox:veg \| title: Coding Day — Workshop Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 9.6 | 9072 | $0.009944 | select:status=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 6.4 | 6878 | $0.006738 | radio:Tomorrow, and Tomorrow, and Tomorrow by Gabrielle Zevin, 0 votes \| title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 20.2 | 4785 | $0.013980 | title: Yoga Class Sign-Up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 5.4 | 6666 | $0.006426 | checkbox:Clean oven interior and racks; checkbox:Degrease stovetop and range hood \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 4.4 | 6855 | $0.006717 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 6.1 | 6866 | $0.006721 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 7.0 | 6780 | $0.006582 | input:date=2026-12-18; input:time=10:00; select:select=Room B \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | ok | ok | ok | 5.2 | 8078 | $0.008560 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | FAIL: only 1 of 6 saved values shown after reload | ok | 5.8 | 7637 | $0.007895 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | FAIL: no visible enabled control found | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.7 | 6488 | $0.006104 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | ok | ok | ok | 5.0 | 6435 | $0.005987 | title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 3.9 | 5700 | $0.005013 | select:Chore category=Kitchen \| title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | ok | ok | ok | 5.2 | 8502 | $0.009062 | title: Community Garden Plot Planner |
