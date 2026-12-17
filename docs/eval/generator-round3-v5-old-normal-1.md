# Generator evaluation: generator-round3-v5-old-normal-1

Re-scored from the saved HTML of docs/eval/generator-round3-old-normal-1.json without generating again, using checker version 5 (version 5: input type before label, prefilled dates left alone, and one form fill and submit after the first click). Method: 36 prompts through a local Untl server with Nexus Auto, 2 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 5):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 29 passed every check. Failures: JS error 0, main action 0, state saved 2, state restored 7, overflow 0, generation 0. Generation time median 4.6 s (max 8.6 s), tokens total 246089, cost total $0.241501. Retries: 0 of 36 generations needed more than one Nexus call (36 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 8.6 | 6822 | $0.006634 | radio:Taco Truck \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 6.3 | 7199 | $0.007212 | radio:mon10 \| title: Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 4.3 | 6398 | $0.006010 | radio:morning \| title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 4.1 | 5355 | $0.004769 | title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 5.5 | 6670 | $0.006426 | select:select=food; checkbox:Tent + poles + pegs; checkbox:Sleeping bag \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 5.3 | 5502 | $0.004685 | checkbox:Turn on the espresso machine and let it heat to pressure; checkbox:Check the till float and record the opening… |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 5.5 | 7320 | $0.008244 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 6.8 | 7562 | $0.007784 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | ok | ok | 4.1 | 6900 | $0.006788 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 8.4 | 6184 | $0.005717 | title: Water Cycle Quiz |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 4.8 | 6280 | $0.005847 | select:court=2; select:time=08:00 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 4.7 | 7061 | $0.007021 | select:select=Birch \| title: Room Booking |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 4.6 | 7654 | $0.007925 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 4.3 | 6887 | $0.006773 | select:category=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: only 5 of 19 saved values shown after reload | ok | 4.6 | 6473 | $0.006454 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.9 | 6150 | $0.005661 | title: Number Guess |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.4 | 5966 | $0.005308 | title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.1 | 6544 | $0.006185 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 5.2 | 7993 | $0.008356 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 4.6 | 5990 | $0.005354 | checkbox:காலை மின்னஞ்சல்களைப் பரிசோதித்து பதிலளி \| title: இன்றைய வேலை சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 5.1 | 6928 | $0.006860 | select:select=high \| title: Team Board — small team task board |
| p22 | vague | A little tool for my shop. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 7.2 | 9537 | $0.010774 | select:select=card \| title: Shop Counter — Daily Till &amp; Inventory |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 7.3 | 9432 | $0.010403 | select:session=afternoon; checkbox:veg \| title: Community Coding Day — Workshop Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 4.2 | 7466 | $0.007535 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.6 | 6231 | $0.005781 | radio:Vote for The Overstory by Richard Powers \| title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 4.1 | 6827 | $0.006677 | title: Saturday Morning Yoga — Sign-up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 4.1 | 6816 | $0.006663 | checkbox:Wipe down cabinets and drawers inside and out; checkbox:Degrease stovetop, oven and range hood \| title: Move-O… |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 5.0 | 6600 | $0.006334 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 4.7 | 6544 | $0.006252 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 4.5 | 7494 | $0.007668 | select:select=9 \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 6.1 | 7406 | $0.007553 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.4 | 6604 | $0.006346 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 3.1 | 5285 | $0.004302 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | ok | ok | ok | 3.2 | 5546 | $0.004689 | title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 4.1 | 5820 | $0.005196 | select:Priority=high; select:Who=Me \| title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | ok | ok | ok | 5.7 | 8643 | $0.009314 | form: filled 2 field(s), clicked "Claim plot" \| title: Community Garden Plot Planner |
