# Generator evaluation: generator-round2-new-normal-1

Method: 36 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 27 passed every check. Failures: JS error 2, main action 2, state saved 5, state restored 9, overflow 0, generation 0. Generation time median 3.7 s (max 6.5 s), tokens total 246522, cost total $0.227152. Retries: 0 of 36 generations needed more than one Nexus call (36 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 3.7 | 6544 | $0.006327 | radio:Pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 6.0 | 7612 | $0.007938 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 3.7 | 6880 | $0.006840 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 3.7 | 6074 | $0.005087 | radio:morning \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 3.6 | 6818 | $0.006208 | select:Category=food; checkbox:box \| title: Two-Day Camping Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 3.7 | 6293 | $0.005417 | checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.3 | 6821 | $0.006755 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.2 | 8290 | $0.008421 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | ok | ok | 3.7 | 6024 | $0.005021 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 3.6 | 6079 | $0.005106 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 5.0 | 7802 | $0.007677 | input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | FAIL: App error. Uncaught SyntaxError: Unexpected token ',' | FAIL: no visible or saved change after clicked "Add booking" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.8 | 6691 | $0.006013 | input:time=10:00; select:select=Birch \| title: Room Booking |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 4.0 | 7358 | $0.007028 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.6 | 7052 | $0.006567 | select:cat=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 2.8 | 5912 | $0.004851 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.6 | 6107 | $0.005143 | title: Higher or Lower |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 2.3 | 5574 | $0.004266 | checkbox:Checked in: Asha Rao \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.9 | 6701 | $0.006509 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 4.0 | 5921 | $0.004794 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.8 | 6010 | $0.004930 | checkbox:காலை கூட்டத்திற்கு தயாரிப்பு \| title: இன்றைய வேலைப் பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 5.9 | 9255 | $0.009896 | select:Priority=P1 \| title: Team Board — shared task and decision log |
| p22 | vague | A little tool for my shop. | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 6.5 | 8896 | $0.009359 | title: Shop Till |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 4.9 | 9112 | $0.009470 | checkbox:veg \| title: Community Coding Day — Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 4.2 | 8076 | $0.007997 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 4.0 | 6348 | $0.005503 | title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 3.7 | 6895 | $0.006325 | checkbox:box \| title: Saturday Yoga — Sign-up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 3.4 | 5936 | $0.004889 | select:Room=Living Room; checkbox:box; checkbox:box \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 3.3 | 6241 | $0.005343 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 5.1 | 7214 | $0.006801 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 4.2 | 7318 | $0.006951 | select:room=Room B; select:time=09:00 \| title: Room Bookings |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.6 | 6860 | $0.006280 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | ok | ok | 3.7 | 6731 | $0.006083 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | FAIL: App error. Uncaught TypeError: LABEL is not a function | FAIL: no visible enabled control found | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.4 | 5707 | $0.004479 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.1 | 6788 | $0.006098 | title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 3.9 | 6056 | $0.005096 | title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.3 | 6526 | $0.005685 | title: Community Garden Plot Planner |
