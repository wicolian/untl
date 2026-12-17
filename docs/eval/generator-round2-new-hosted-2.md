# Generator evaluation: generator-round2-new-hosted-2

Method: 36 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4434 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4433); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 26 passed every check. Failures: JS error 1, main action 0, state saved 6, state restored 9, overflow 0, generation 0. Generation time median 3.6 s (max 5.5 s), tokens total 254297, cost total $0.217197. Retries: 0 of 36 generations needed more than one Nexus call (36 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 5.5 | 6728 | $0.005523 | radio:a \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 3.4 | 6210 | $0.004773 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 5.5 | 7179 | $0.006227 | radio:morning \| title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 5.5 | 7312 | $0.006411 | radio:a \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.3 | 8443 | $0.008115 | select:Group for new item=food; checkbox:box \| title: Two-Day Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 2.5 | 6027 | $0.004501 | checkbox:Turn on the espresso machine and let it heat up \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.6 | 7620 | $0.006892 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 3.8 | 7228 | $0.006300 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | ok | ok | 3.5 | 7183 | $0.006241 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 4.1 | 6763 | $0.005604 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.5 | 7562 | $0.006800 | select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 4.3 | 7243 | $0.006325 | input:time=10:00; select:select=Birch \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.6 | 6472 | $0.005182 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.5 | 6698 | $0.005508 | select:cat=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 3.5 | 6289 | $0.004887 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.3 | 5760 | $0.004106 | title: Guess the Number |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.6 | 6151 | $0.004740 | checkbox:Check in Asha Rao; checkbox:Check in Ben Li \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.8 | 7867 | $0.007160 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.4 | 6285 | $0.004787 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | FAIL: checked fields changed after reload | ok | 3.6 | 5925 | $0.004286 | checkbox:box \| title: இன்றைய வேலை சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.2 | 9038 | $0.009051 | title: Team Pulse — Shared Task Board |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 3.8 | 7304 | $0.006455 | title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 4.7 | 9688 | $0.009745 | select:session=afternoon; checkbox:veg \| title: Community Coding Day — Registration Manager |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.1 | 7905 | $0.007178 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 3.5 | 6178 | $0.004718 | title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 3.6 | 6447 | $0.005138 | checkbox:mat \| title: Saturday Yoga Sign-Up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | FAIL: Uncaught TypeError: Cannot read properties of null (reading 'length') | ok | ok | ok | ok | 3.7 | 6726 | $0.005558 | checkbox:box; checkbox:box \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 3.5 | 7211 | $0.006281 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 3.5 | 6849 | $0.005725 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 3.9 | 6979 | $0.005910 | select:room=Bramble; select:start=09:00 \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.8 | 7885 | $0.007290 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | ok | ok | 3.5 | 7061 | $0.006049 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 3.5 | 7187 | $0.006148 | radio:morning; radio:morning; radio:morning; radio:morning; radio:morning; radio:morning \| title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.6 | 7238 | $0.006221 | radio:1 \| title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 3.3 | 6134 | $0.004697 | select:Category=Kitchen \| title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | ok | ok | ok | 3.7 | 7522 | $0.006663 | title: Community Garden Plot Planner |
