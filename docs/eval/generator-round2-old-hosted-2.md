# Generator evaluation: generator-round2-old-hosted-2

Method: 36 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4432 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4421); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 23 passed every check. Failures: JS error 1, main action 2, state saved 8, state restored 13, overflow 0, generation 0. Generation time median 3.8 s (max 7.2 s), tokens total 275417, cost total $0.246782. Retries: 2 of 36 generations needed more than one Nexus call (38 calls total). Server actions: 2.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 4.9 | 7549 | $0.007208 | radio:Taco Truck \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 4.9 | 7618 | $0.007324 | radio:mon10 \| title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 2.8 | 6285 | $0.005324 | radio:Morning \| title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 5.8 | 17061 | $0.013040 | attempts: 2 \| server action \| radio:am \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 4.0 | 6645 | $0.005885 | select:Category for new item=food; checkbox:box \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 3.4 | 5926 | $0.004789 | checkbox:Turn on the espresso machine \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 3.1 | 6281 | $0.005323 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 5.7 | 6549 | $0.005735 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: only 1 of 5 saved values shown after reload | ok | 3.5 | 6497 | $0.005654 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 3.7 | 6562 | $0.005768 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.6 | 6888 | $0.006228 | select:time=08:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.0 | 7756 | $0.007533 | select:room=Beacon \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 5.4 | 8096 | $0.008062 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.4 | 6548 | $0.005737 | select:select=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.6 | 5663 | $0.004402 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 4.2 | 7404 | $0.007026 | title: Number Guess 1–100 |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 4.8 | 6810 | $0.006015 | title: Event Check-in |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.9 | 6787 | $0.005994 | title: Stock Count Form |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.6 | 6623 | $0.005748 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.7 | 6788 | $0.005998 | title: இன்றைய சரிபார்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 5.1 | 9314 | $0.009919 | input:date=2026-12-18 \| title: Team Pulse — small team board |
| p22 | vague | A little tool for my shop. | ok | FAIL: no visible or saved change after clicked "Sale" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.8 | 9056 | $0.009536 | title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 5.4 | 8332 | $0.008165 | select:session=afternoon; checkbox:veg \| title: Coding Day — Workshop Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 3.5 | 6881 | $0.006096 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 3.1 | 6041 | $0.004966 | title: Book Club Next Pick Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 3.5 | 6170 | $0.005175 | title: Saturday Morning Yoga — Sign-up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.6 | 6715 | $0.005995 | checkbox:box \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 5.0 | 7296 | $0.006862 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | FAIL: only 1 of 3 saved values shown after reload | ok | 3.5 | 6009 | $0.004919 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 7.2 | 19833 | $0.015962 | attempts: 2 \| server action \| select:select=08:30; host warning: The app could not complete this action. \| title: Meeti… |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.7 | 7368 | $0.006969 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | FAIL: only 4 of 12 saved values shown after reload | ok | 3.9 | 7100 | $0.006562 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | FAIL: App error. Uncaught TypeError: LABEL is not a function | FAIL: no visible or saved change after clicked "Save plan" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.5 | 7302 | $0.006774 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.4 | 6113 | $0.005023 | title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 3.8 | 7190 | $0.006734 | select:select=Kitchen \| title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.0 | 8361 | $0.008334 | title: Community Garden Plot Planner |
