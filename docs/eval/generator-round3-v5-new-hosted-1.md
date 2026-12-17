# Generator evaluation: generator-round3-v5-new-hosted-1

Re-scored from the saved HTML of docs/eval/generator-round3-new-hosted-1.json without generating again, using checker version 5 (version 5: input type before label, prefilled dates left alone, and one form fill and submit after the first click). Method: 36 prompts through a local Untl server with Nexus Auto, 2 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4434 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4433); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 5):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 33 passed every check. Failures: JS error 0, main action 0, state saved 1, state restored 3, overflow 0, generation 0. Generation time median 4.5 s (max 34.3 s), tokens total 296101, cost total $0.287471. Retries: 2 of 36 generations needed more than one Nexus call (39 calls total). Server actions: 1.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 3.9 | 5840 | $0.004583 | radio:Taco bar \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 6.2 | 6639 | $0.006769 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 4.7 | 6609 | $0.006724 | title: Beach Cleanup Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 34.3 | 28250 | $0.040612 | attempts: 3 \| radio:morning \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 7.1 | 7589 | $0.007221 | select:group=food; checkbox:Packed: Two-person tent; checkbox:Packed: Tarp and guy lines \| title: Two-Day Camping Packi… |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 2.8 | 5588 | $0.004217 | checkbox:box; checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.2 | 6635 | $0.006240 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 5.3 | 8249 | $0.008217 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | ok | ok | 5.2 | 7303 | $0.006795 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 3.0 | 5683 | $0.004368 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.7 | 6727 | $0.005921 | select:time=08:00; select:court=2 \| title: Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 3.7 | 7210 | $0.006648 | input:time=10:00; select:room=Room B \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 6.1 | 7184 | $0.007076 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 4.6 | 7041 | $0.007386 | select:cat=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 4.2 | 5822 | $0.004572 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.8 | 7794 | $0.007530 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 5.4 | 6540 | $0.005697 | checkbox:Checked in: Asha Rao; checkbox:Checked in: Ben Li \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.8 | 6567 | $0.005748 | title: Stock Count Form |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.2 | 6385 | $0.005347 | radio:சாப்பாடு (Sambar Sadam) \| title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.8 | 7007 | $0.006282 | checkbox:box \| title: இன்றைய வேலை சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.3 | 6921 | $0.006252 | select:Priority=high \| title: Team Board |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 6.0 | 8651 | $0.008848 | title: Counter — Shop Register |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 5.6 | 9268 | $0.009561 | checkbox:box \| title: Community Coding Day · Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 6.0 | 9887 | $0.010570 | select:status=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 4.8 | 6987 | $0.006318 | title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 4.5 | 7029 | $0.006383 | checkbox:mat \| title: Saturday Morning Yoga — Sign-up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 4.4 | 6686 | $0.005871 | select:Room=Bathroom; checkbox:box \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 3.7 | 6849 | $0.006111 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 4.1 | 6750 | $0.005962 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 20.6 | 28583 | $0.025915 | attempts: 2 \| server action \| input:time=10:00; radio:Room A \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | ok | ok | ok | 6.7 | 6937 | $0.006252 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | ok | ok | 4.2 | 6733 | $0.005942 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 3.5 | 6551 | $0.005726 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | ok | ok | ok | 5.9 | 7420 | $0.006903 | radio:day1 \| title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 4.2 | 6051 | $0.004945 | select:select=Outdoor \| title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | ok | ok | ok | 5.8 | 8136 | $0.007957 | form: filled 2 field(s), clicked "Claim plot" \| title: Community Garden Plot Planner |
