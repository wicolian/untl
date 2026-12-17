# Generator evaluation: generator-round3-v5-new-hosted-2

Re-scored from the saved HTML of docs/eval/generator-round3-new-hosted-2.json without generating again, using checker version 5 (version 5: input type before label, prefilled dates left alone, and one form fill and submit after the first click). Method: 36 prompts through a local Untl server with Nexus Auto, 2 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4434 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4433); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 5):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 31 passed every check. Failures: JS error 0, main action 0, state saved 2, state restored 5, overflow 0, generation 0. Generation time median 5.1 s (max 33.3 s), tokens total 301518, cost total $0.284619. Retries: 3 of 36 generations needed more than one Nexus call (40 calls total). Server actions: 1.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 6.6 | 6869 | $0.006108 | radio:Tacos \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 3.8 | 6301 | $0.005268 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 9.8 | 7088 | $0.007443 | radio:morning \| title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 33.3 | 27913 | $0.037050 | attempts: 3 \| radio:a \| title: Pottery Workshop — Class Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 5.8 | 7987 | $0.007818 | select:itemGroup=food; checkbox:box; checkbox:box \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 3.6 | 6323 | $0.005304 | checkbox:box; checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 6.7 | 7983 | $0.007810 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 11.1 | 7567 | $0.007194 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 5.4 | 6831 | $0.006075 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 5.3 | 6852 | $0.006122 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 10.0 | 19122 | $0.015310 | attempts: 2 \| server action \| input:date=2026-12-18; input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 5.1 | 7899 | $0.007681 | select:room=Birch \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.9 | 6650 | $0.005822 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 4.3 | 7308 | $0.006807 | select:category=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 4.1 | 5874 | $0.004650 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 4.0 | 6699 | $0.005875 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 5.2 | 6788 | $0.006069 | title: Event Check-in |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.7 | 8366 | $0.008446 | title: Stock Count Form |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.6 | 6858 | $0.006020 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 2.9 | 6145 | $0.004953 | checkbox:காலை வேலைகளை முடிக்க \| title: இன்றைய வேலைகள் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 5.0 | 8873 | $0.009176 | input:date=2026-12-18; select:select=doing \| title: Team Board — Tasks, Decisions & Notes |
| p22 | vague | A little tool for my shop. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.0 | 8691 | $0.008908 | title: Shop Tally |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 5.7 | 8891 | $0.008995 | select:select=afternoon; checkbox:box \| title: Community Coding Day — Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 8.4 | 18871 | $0.015777 | attempts: 2 \| select:status=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 5.5 | 6752 | $0.005965 | title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 4.4 | 5962 | $0.004770 | checkbox:mat \| title: Saturday Yoga — Sign-up Sheet |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 6.1 | 7015 | $0.006364 | checkbox:Clean inside and outside the oven; checkbox:Wipe down the stovetop and range hood \| title: Move-Out Cleaning C… |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 4.5 | 8348 | $0.008359 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | FAIL: only 1 of 3 saved values shown after reload | ok | 4.1 | 6349 | $0.005362 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 5.2 | 8486 | $0.008544 | select:room=Room B; select:select=Room A \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | ok | ok | ok | 4.8 | 7115 | $0.006519 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.5 | 7197 | $0.006638 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 3.6 | 6335 | $0.005243 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | ok | ok | ok | 4.0 | 5742 | $0.004350 | radio:one \| title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 4.5 | 6125 | $0.005056 | title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | ok | ok | ok | 5.7 | 7343 | $0.006767 | form: filled 2 field(s), clicked "Claim" \| title: Community Garden Plot Planner |
