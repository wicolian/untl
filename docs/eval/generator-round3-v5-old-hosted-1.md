# Generator evaluation: generator-round3-v5-old-hosted-1

Re-scored from the saved HTML of docs/eval/generator-round3-old-hosted-1.json without generating again, using checker version 5 (version 5: input type before label, prefilled dates left alone, and one form fill and submit after the first click). Method: 36 prompts through a local Untl server with Nexus Auto, 2 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4432 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4431); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 5):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 28 passed every check. Failures: JS error 1, main action 0, state saved 4, state restored 7, overflow 0, generation 0. Generation time median 4.6 s (max 25.6 s), tokens total 291223, cost total $0.276462. Retries: 3 of 36 generations needed more than one Nexus call (39 calls total). Server actions: 3.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 4.1 | 5577 | $0.005228 | radio:tacos \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | FAIL: saved values not shown after reload | ok | 6.4 | 6144 | $0.005561 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | FAIL: saved state is empty | FAIL: no saved state to restore | ok | 4.7 | 6673 | $0.006355 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 7.8 | 17411 | $0.013427 | attempts: 2 \| server action \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 6.6 | 8620 | $0.008849 | select:cp-item-group=food; checkbox:Tent with poles and pegs; checkbox:Groundsheet / footprint \| title: Camping Packing… |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 4.1 | 5663 | $0.004410 | checkbox:box; checkbox:box \| title: Café Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.2 | 6105 | $0.006032 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.6 | 7191 | $0.006711 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 4.0 | 6846 | $0.006190 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 4.3 | 5749 | $0.004548 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.7 | 6623 | $0.005846 | input:date=2026-12-18; input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 4.4 | 7610 | $0.007328 | select:room=Room B; select:select=Room A \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 5.9 | 8287 | $0.008358 | select:select=2026-12-07 \| title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 5.5 | 6617 | $0.005851 | select:select=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 4.1 | 5327 | $0.003911 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 4.0 | 6449 | $0.005594 | title: Guess the Number |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 4.6 | 6258 | $0.005355 | checkbox:Check in Asha Rao \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.0 | 7150 | $0.006703 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.1 | 6452 | $0.005528 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.1 | 6053 | $0.004932 | checkbox:மின்னஞ்சல்களைப் பார்த்து பதிலளிக்க \| title: இன்றைய சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 3.3 | 6595 | $0.005844 | select:Team member=Sam; select:Type=doing \| title: Team Standup Board |
| p22 | vague | A little tool for my shop. | FAIL: App error. Uncaught RangeError: Maximum call stack size exceeded | ok | ok | ok | ok | 5.0 | 9146 | $0.009671 | select:select=card \| title: Shop Counter — quick sale &amp; till log |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 7.6 | 8527 | $0.008530 | select:select=afternoon; checkbox:box \| title: Coding Day · Registration Manager |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 6.9 | 9023 | $0.009787 | select:select=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 3.5 | 6193 | $0.005207 | radio:b1 \| title: Book Club Poll — Next Book |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 7.9 | 18031 | $0.014183 | attempts: 2 \| server action \| checkbox:mat; host warning: The app could not complete this action. \| title: Saturday Yog… |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 5.4 | 7861 | $0.007714 | checkbox:box; checkbox:box \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 7.1 | 8604 | $0.008824 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 4.3 | 7436 | $0.007074 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 13.8 | 25293 | $0.022364 | attempts: 2 \| server action \| select:select=01:00; radio:Room A \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | ok | ok | ok | 25.6 | 5696 | $0.016986 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.3 | 7128 | $0.006615 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 3.1 | 6304 | $0.005439 | radio:morning; radio:morning; radio:morning; radio:morning; radio:morning; radio:morning \| title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | ok | ok | ok | 5.2 | 6937 | $0.006259 | title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 4.8 | 6562 | $0.005793 | select:select=Sun \| title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 8.1 | 9082 | $0.009456 | title: Community Garden Plot Planner |
