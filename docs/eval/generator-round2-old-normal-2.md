# Generator evaluation: generator-round2-old-normal-2

Method: 36 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 30 passed every check. Failures: JS error 0, main action 1, state saved 4, state restored 6, overflow 0, generation 0. Generation time median 3.7 s (max 9.1 s), tokens total 249110, cost total $0.240659. Retries: 1 of 36 generations needed more than one Nexus call (37 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 2.9 | 5652 | $0.004879 | radio:Tacos \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 5.0 | 5954 | $0.005344 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 5.0 | 7559 | $0.007752 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 5.0 | 6438 | $0.006070 | radio:s1 \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 3.6 | 6696 | $0.006478 | select:select=food; checkbox:Mark Tent + stakes as packed \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 4.6 | 6500 | $0.006166 | checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.2 | 7061 | $0.007023 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 3.7 | 7492 | $0.007666 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 3.4 | 6504 | $0.006181 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 3.5 | 6045 | $0.005497 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.5 | 6513 | $0.006182 | input:date=2026-12-18; input:time=10:00; select:court=2; select:select=court \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 3.7 | 6321 | $0.005911 | input:datetime-local=2026-12-18T10:00; select:select=North \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.4 | 5820 | $0.005164 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | FAIL: no visible or saved change after changed 3 field(s) | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.4 | 6465 | $0.006140 | select:select=Transport; click failed on "Food": ✗ CDP error (DOM.getBoxModel): Could not compute box model. \| title: E… |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 3.4 | 5151 | $0.004150 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.5 | 6243 | $0.005788 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 2.6 | 5312 | $0.004285 | checkbox:Check in Asha Rao; checkbox:Check in Ben Li \| title: Event Check-in |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.7 | 7173 | $0.007089 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 5.2 | 7047 | $0.006900 | radio:rice \| title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.8 | 6287 | $0.005799 | checkbox:முடிந்ததா: மின்னஞ்சல்களைப் பரிசோதித்து பதிலளிக்கவும்; checkbox:முடிந்ததா: இன்றைய கூட்டத்திற்குத் தயாராகவும் \| … |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 3.8 | 7526 | $0.007756 | input:date=2026-12-18; select:prio=urgent \| title: Team Board |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 9.1 | 15723 | $0.016489 | attempts: 2 \| select:select=expense \| title: Shop Ledger |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 3.8 | 8115 | $0.008428 | select:session=afternoon; checkbox:veg \| title: Coding Day — Workshop Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 4.3 | 7775 | $0.007953 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 3.2 | 6338 | $0.005941 | radio:The Left Hand of Darkness by Ursula K. Le Guin \| title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 3.5 | 6481 | $0.006145 | checkbox:mat \| title: Saturday Morning Yoga — Sign-Up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 3.8 | 6879 | $0.006757 | checkbox:Mark "Clean oven and stovetop" as done; checkbox:Mark "Wipe inside fridge and freezer" as done \| title: Move-O… |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 3.6 | 7579 | $0.007803 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 4.0 | 7467 | $0.007623 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 4.0 | 7371 | $0.007469 | select:select=1 \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.6 | 6384 | $0.006009 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | ok | ok | 3.6 | 6196 | $0.005734 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 3.7 | 6405 | $0.005979 | radio:morning; radio:morning; radio:morning; radio:morning; radio:morning; radio:morning \| title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.4 | 6174 | $0.005595 | title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 4.1 | 7266 | $0.007365 | select:select=sat \| title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.8 | 7198 | $0.007147 | title: Community Garden Plot Planner |
