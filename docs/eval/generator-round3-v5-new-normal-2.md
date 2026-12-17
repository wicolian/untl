# Generator evaluation: generator-round3-v5-new-normal-2

Re-scored from the saved HTML of docs/eval/generator-round3-new-normal-2.json without generating again, using checker version 5 (version 5: input type before label, prefilled dates left alone, and one form fill and submit after the first click). Method: 36 prompts through a local Untl server with Nexus Auto, 2 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 5):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 31 passed every check. Failures: JS error 0, main action 0, state saved 2, state restored 4, overflow 1, generation 0. Generation time median 4.6 s (max 11.4 s), tokens total 252601, cost total $0.243310. Retries: 1 of 36 generations needed more than one Nexus call (37 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 11.4 | 15226 | $0.015448 | attempts: 2 \| radio:Pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 5.7 | 6018 | $0.005375 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 5.0 | 6861 | $0.006624 | radio:morning \| title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 3.1 | 5754 | $0.004964 | radio:Morning · 9:00–11:00 \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 3.3 | 6441 | $0.006002 | select:select=food; checkbox:box \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 9.0 | 6419 | $0.005964 | checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.4 | 6628 | $0.006621 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 3.3 | 6734 | $0.006461 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 5.7 | 6749 | $0.006468 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 3.2 | 6495 | $0.006103 | title: Water Cycle True or False Quiz |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 9.2 | 7167 | $0.007082 | input:date=2026-12-18; input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 4.5 | 7230 | $0.007179 | select:room=Room B \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | FAIL: load: scrollWidth 382 > 368 | 3.8 | 7017 | $0.006889 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.5 | 6006 | $0.005371 | select:select=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 4.0 | 6013 | $0.005363 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.7 | 6166 | $0.005605 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 4.5 | 6570 | $0.006131 | title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.0 | 7198 | $0.007046 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 4.6 | 7200 | $0.007086 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.6 | 6017 | $0.005313 | checkbox:காலை வேலைகளைத் தொடங்குதல் \| title: இன்றைய வேலைச் சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 6.1 | 9437 | $0.010542 | select:select= \| title: Team Board |
| p22 | vague | A little tool for my shop. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 7.2 | 8225 | $0.008726 | title: Shop Counter — quick sales & stock |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 4.6 | 7883 | $0.007999 | select:select=afternoon; checkbox:box \| title: Coding Day — Workshop Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 7.4 | 8693 | $0.009295 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 4.9 | 5904 | $0.005196 | radio:The Overstory by Richard Powers \| title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 4.9 | 7018 | $0.006883 | checkbox:box \| title: Saturday Morning Yoga — Sign-Up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 6.4 | 7138 | $0.007053 | checkbox:box; checkbox:box \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 4.7 | 6894 | $0.006695 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 4.6 | 6699 | $0.006390 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 5.0 | 6644 | $0.006313 | select:room=Beacon; select:time=09:00 \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | ok | ok | ok | 6.3 | 6777 | $0.006528 | title: Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | ok | ok | 4.1 | 6633 | $0.006309 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 4.5 | 5791 | $0.004943 | radio:morning; radio:morning; radio:morning; radio:morning; radio:morning; radio:morning \| title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | ok | ok | ok | 5.1 | 5476 | $0.004468 | title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 4.7 | 5547 | $0.004706 | title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 8.0 | 7933 | $0.008169 | title: Community Garden Plot Planner |
