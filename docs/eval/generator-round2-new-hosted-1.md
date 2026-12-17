# Generator evaluation: generator-round2-new-hosted-1

Method: 36 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4434 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4433); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 33 passed every check. Failures: JS error 0, main action 1, state saved 3, state restored 3, overflow 0, generation 0. Generation time median 4.1 s (max 9.5 s), tokens total 260638, cost total $0.221262. Retries: 1 of 36 generations needed more than one Nexus call (37 calls total). Server actions: 1.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 9.5 | 6787 | $0.006300 | radio:Taco Bar \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 3.2 | 5689 | $0.004662 | title: Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 9.5 | 6798 | $0.006326 | radio:morning \| title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 9.5 | 19578 | $0.015350 | attempts: 2 \| server action \| radio:morning \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 4.3 | 7963 | $0.007409 | select:select=food; checkbox:Tent (with stakes & poles) in Shelter \| title: Two-Day Camping Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 3.9 | 5648 | $0.003933 | checkbox:Turn on and warm up the espresso machine; checkbox:Set the grinder and check the dose \| title: Cafe Opening Ch… |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 5.4 | 6899 | $0.005810 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 5.4 | 8587 | $0.008350 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | ok | ok | 5.2 | 5978 | $0.004435 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 4.5 | 7558 | $0.006808 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.9 | 6942 | $0.005871 | input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 4.1 | 7663 | $0.006954 | select:room=Borealis \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.6 | 6333 | $0.004974 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.8 | 6649 | $0.005445 | select:select=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 4.0 | 6941 | $0.005878 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.5 | 6945 | $0.005884 | title: Higher or Lower — Guess 1–100 |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.5 | 6345 | $0.005031 | checkbox:Check in Asha Rao; checkbox:Check in Ben Li \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.8 | 6611 | $0.005441 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.5 | 6803 | $0.005601 | title: அலுவலக மதிய உணக்க வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.5 | 5870 | $0.004203 | checkbox:காலைக் கூட்டத்திற்கு முன் மின்னஞ்சல்களைப் பார்க்க \| title: இன்றைய வேலைச் சரிபார்ப்பு |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 4.2 | 6853 | $0.006447 | select:select=blocked; select:select=high \| title: Team Pulse |
| p22 | vague | A little tool for my shop. | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.3 | 7906 | $0.007358 | select:select= \| title: Shop Till |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 5.5 | 9078 | $0.008902 | select:session=afternoon; checkbox:veg \| title: Coding Day — Workshop Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 4.3 | 7947 | $0.007287 | select:status=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 2.8 | 6195 | $0.004757 | title: Book Club Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 3.8 | 6506 | $0.005225 | checkbox:box \| title: Saturday Morning Yoga — Sign-Up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 3.7 | 6514 | $0.005910 | checkbox:Degrease stovetop and hood; checkbox:Clean inside and outside of oven \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 4.0 | 7009 | $0.005978 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 4.1 | 6598 | $0.005362 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 4.3 | 6963 | $0.005902 | select:select=Room B \| title: Meeting Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | FAIL: no visible or saved change after clicked "Add today" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.5 | 7336 | $0.006477 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | ok | ok | ok | 4.1 | 6503 | $0.005224 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 4.4 | 6677 | $0.005542 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.9 | 6285 | $0.004826 | title: நிகழ்வுப் பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 2.7 | 5636 | $0.003950 | title: Weekend Chores |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | ok | ok | ok | 4.6 | 8045 | $0.007447 | title: Community Garden Plot Planner |
