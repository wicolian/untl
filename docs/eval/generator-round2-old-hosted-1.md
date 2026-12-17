# Generator evaluation: generator-round2-old-hosted-1

Method: 36 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4432 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4421); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 25 passed every check. Failures: JS error 0, main action 0, state saved 5, state restored 11, overflow 0, generation 0. Generation time median 4.1 s (max 8.6 s), tokens total 313798, cost total $0.283983. Retries: 4 of 36 generations needed more than one Nexus call (41 calls total). Server actions: 2.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 6.9 | 6460 | $0.005593 | radio:pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 3.8 | 6422 | $0.005545 | radio:Monday 10am, 0 votes, 0 percent \| title: Weekly Team Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 6.9 | 7453 | $0.007076 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 8.6 | 25759 | $0.018649 | attempts: 3 \| radio:10:00 AM \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 3.7 | 6386 | $0.005484 | select:Group=food; checkbox:Tent \| title: 2-Day Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 4.0 | 6461 | $0.005591 | checkbox:box; checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.7 | 8375 | $0.008478 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.0 | 7050 | $0.006487 | select:Sort saved calculations=payAsc \| title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: only 1 of 3 saved values shown after reload | ok | 4.1 | 6750 | $0.006034 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | FAIL: only 1 of 3 saved values shown after reload | ok | 4.0 | 7434 | $0.007076 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.8 | 7090 | $0.006546 | select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 5.5 | 9344 | $0.009923 | select:select=Birch; select:Filter bookings by room=Aurora; select:Filter bookings by date= \| title: Meeting Room Reser… |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 4.6 | 6945 | $0.006345 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.8 | 6697 | $0.005960 | title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: only 7 of 19 saved values shown after reload | ok | 4.1 | 6306 | $0.005379 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.6 | 6728 | $0.006000 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 4.4 | 8202 | $0.008271 | title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.6 | 5885 | $0.004805 | title: Stock Count Form |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 4.1 | 6952 | $0.006241 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 4.0 | 6880 | $0.006172 | checkbox:box \| title: இன்றைய சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 4.4 | 9508 | $0.010212 | input:date=2026-12-18; select:select=med; select:select=all \| title: Team Board |
| p22 | vague | A little tool for my shop. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.2 | 8595 | $0.008842 | title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 7.8 | 17204 | $0.017108 | attempts: 2 \| select:select=adult; select:select=afternoon; checkbox:box \| title: Workshop Registration — Community Cod… |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 4.2 | 8844 | $0.009086 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 3.4 | 7092 | $0.006556 | title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 7.9 | 20827 | $0.017352 | attempts: 2 \| server action \| checkbox:mat \| title: Saturday Morning Yoga — Sign-up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | FAIL: only 1 of 4 saved values shown after reload | ok | 4.2 | 7131 | $0.006619 | checkbox:box; checkbox:box \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 3.3 | 6455 | $0.005600 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 4.6 | 7383 | $0.006993 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 7.2 | 19028 | $0.015262 | attempts: 2 \| server action \| select:select=Room B; select:select=09:00 \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.1 | 8167 | $0.008177 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | FAIL: only 1 of 4 saved values shown after reload | ok | 3.7 | 7049 | $0.006497 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 2.0 | 4979 | $0.003452 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.5 | 6517 | $0.005627 | radio:ஒரு நாள் \| title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 3.9 | 7920 | $0.007829 | title: Weekend Chores Helper |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.9 | 7520 | $0.007113 | title: Community Garden Plot Planner |
