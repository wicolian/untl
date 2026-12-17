# Generator evaluation: generator-round3-v5-new-normal-1

Re-scored from the saved HTML of docs/eval/generator-round3-new-normal-1.json without generating again, using checker version 5 (version 5: input type before label, prefilled dates left alone, and one form fill and submit after the first click). Method: 36 prompts through a local Untl server with Nexus Auto, 2 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 5):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 31 passed every check. Failures: JS error 1, main action 2, state saved 2, state restored 5, overflow 0, generation 0. Generation time median 4.6 s (max 11.8 s), tokens total 243672, cost total $0.234726. Retries: 0 of 36 generations needed more than one Nexus call (36 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 8.1 | 6720 | $0.007271 | radio:Taco Truck \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 5.9 | 6862 | $0.006626 | title: Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 4.6 | 6544 | $0.006149 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 5.5 | 6676 | $0.006363 | radio:morning \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 6.1 | 7390 | $0.007425 | select:group=food; checkbox:Tent (with poles & pegs) \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 6.1 | 5527 | $0.004641 | checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.6 | 6818 | $0.006906 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.4 | 6982 | $0.006833 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | ok | ok | 4.1 | 7216 | $0.007182 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | FAIL: only 1 of 4 saved values shown after reload | ok | 11.8 | 7380 | $0.007430 | title: Water Cycle — True or False Quiz |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 2.7 | 5735 | $0.004950 | input:date=2026-12-18; input:time=10:00; select:court=2 \| title: Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 5.2 | 7077 | $0.006965 | input:time=10:00; select:room=Birch \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 4.9 | 5893 | $0.005204 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 4.3 | 6692 | $0.006400 | select:category=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.6 | 5941 | $0.005267 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.1 | 6633 | $0.006305 | title: Guess the Number |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 4.4 | 7050 | $0.006854 | checkbox:Check in Asha Rao; checkbox:Check in Ben Li \| title: Event Guest Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.4 | 6983 | $0.006763 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 4.9 | 6654 | $0.006267 | title: மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 4.6 | 6283 | $0.005712 | checkbox:முடிந்தது: காலைச் செய்திகளைப் படித்து முக்கியமானவற்றைக் குறித்துக்கொள் \| title: இன்றைய சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 5.6 | 8179 | $0.008655 | input:date=2026-12-18; select:select=p1 \| title: Team Board |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 4.7 | 8747 | $0.009509 | title: Shop Tally |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 6.4 | 8682 | $0.009198 | select:ageGroup=adult; select:session=afternoon; checkbox:vegetarian \| title: Community Coding Day — Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 3.8 | 7527 | $0.007546 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 4.1 | 7233 | $0.007203 | title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 2.9 | 5614 | $0.004777 | checkbox:box \| title: Saturday Morning Yoga — Sign-up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | FAIL: App error. Uncaught ReferenceError: ROOM_NAMES is not defined | FAIL: no visible enabled control found | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.8 | 6730 | $0.006453 | title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 5.5 | 6724 | $0.006440 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 4.8 | 6256 | $0.005739 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 4.2 | 6352 | $0.005875 | input:time=10:00; select:select=Room A \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | ok | ok | ok | 4.1 | 6920 | $0.006743 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | ok | ok | 4.0 | 6813 | $0.006579 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | FAIL: no visible enabled control found | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.5 | 6146 | $0.005513 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | ok | ok | ok | 5.2 | 5827 | $0.005030 | radio:one \| title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 4.5 | 5820 | $0.005115 | select:select=sat \| title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | ok | ok | ok | 4.8 | 7046 | $0.006838 | form: filled 2 field(s), clicked "Claim" \| title: Community Garden Plot Planner |
