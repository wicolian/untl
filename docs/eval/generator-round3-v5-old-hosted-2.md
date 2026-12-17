# Generator evaluation: generator-round3-v5-old-hosted-2

Re-scored from the saved HTML of docs/eval/generator-round3-old-hosted-2.json without generating again, using checker version 5 (version 5: input type before label, prefilled dates left alone, and one form fill and submit after the first click). Method: 36 prompts through a local Untl server with Nexus Auto, 2 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4432 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4431); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 5):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 36 of 36 prompts run, 28 passed every check. Failures: JS error 0, main action 1, state saved 4, state restored 7, overflow 1, generation 0. Generation time median 4.6 s (max 10.0 s), tokens total 266333, cost total $0.243778. Retries: 1 of 36 generations needed more than one Nexus call (37 calls total). Server actions: 1.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | FAIL: no visible enabled control found | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 6.6 | 6460 | $0.005594 | title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 4.0 | 6403 | $0.005501 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 10.0 | 7025 | $0.006883 | title: Beach Cleanup · Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 8.3 | 17537 | $0.013490 | attempts: 2 \| server action \| radio:morning; host warning: The app could not complete this action. \| title: Pottery Wor… |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | FAIL: load: scrollWidth 383 > 368 | 5.5 | 6814 | $0.006140 | select:select=food; checkbox:Packed: Tent with poles and pegs; checkbox:Packed: Sleeping bag \| title: Camping Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 4.9 | 7193 | $0.006704 | checkbox:Turn on the espresso machine \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.4 | 7392 | $0.007004 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 5.1 | 7334 | $0.006924 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 3.9 | 6458 | $0.005596 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 9.5 | 7500 | $0.007175 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 4.2 | 6603 | $0.005800 | select:time=06:30; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 6.0 | 7923 | $0.007798 | input:time=10:00; select:room=Borealis; select:select=Aurora \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 5.5 | 6118 | $0.005105 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.8 | 6923 | $0.006310 | select:category=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.9 | 6087 | $0.005038 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.0 | 6200 | $0.005220 | title: Number Guess |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.5 | 6225 | $0.005302 | title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.1 | 6431 | $0.005624 | title: Stock Count Form |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.6 | 6112 | $0.005018 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.3 | 6426 | $0.005491 | checkbox:box \| title: இன்றைய வேலைச் சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 4.6 | 9705 | $0.010508 | input:date=2026-12-18; select:Filter tasks=mine \| title: Team Board — shared tasks &amp; announcements |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 4.7 | 8388 | $0.008534 | select:select=card \| title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 4.7 | 8341 | $0.008178 | select:ageGroup=adult; select:session=afternoon; checkbox:vegetarian \| title: Community Coding Day — Workshop Registrat… |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 6.1 | 9699 | $0.010368 | select:status=reading \| title: Reading Tracker |
| r01 | poll | Create a poll for the office book club's next book.… | ok | ok | ok | ok | ok | 6.0 | 6870 | $0.006223 | title: Book Club — Next Book Poll |
| r02 | sign-up | Make a sign-up sheet for a Saturday morning yoga cl… | ok | ok | ok | ok | ok | 4.7 | 6703 | $0.005975 | radio:yes \| title: Saturday Morning Yoga — Sign-Up |
| r03 | checklist | Build a move-out cleaning checklist with six rooms … | ok | ok | ok | ok | ok | 5.1 | 7038 | $0.006479 | checkbox:box; checkbox:box \| title: Move-Out Cleaning Checklist |
| r04 | calculator | Create a savings goal calculator. Enter a target am… | ok | ok | ok | ok | ok | 4.0 | 7957 | $0.007853 | title: Savings Goal Calculator |
| r05 | quiz | Make a five question quiz about animals with four c… | ok | ok | ok | ok | ok | 4.1 | 6546 | $0.005725 | title: Animal Quiz |
| r06 | booking | Build a meeting room booking tool. People enter the… | ok | ok | ok | ok | ok | 4.4 | 6733 | $0.006011 | title: Room Booking |
| r07 | tracker | Make a daily reading log. People add a book title a… | ok | ok | ok | ok | ok | 4.6 | 7724 | $0.007513 | title: Daily Reading Log |
| r08 | game | Create a word scramble game with five words. The pl… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.3 | 6954 | $0.006354 | title: Word Scramble |
| r09 | form with data | Create a weekend shift planner from the attached st… | ok | ok | ok | ok | ok | 3.1 | 5649 | $0.004454 | title: Weekend Shift Planner |
| r10 | tamil | ஒரு வகுப்பு நிகழ்வுக்கான பதிவுப் படிவத்தை உருவாக்கு… | ok | ok | ok | ok | ok | 4.5 | 6709 | $0.005917 | radio:day1 \| title: வகுப்பு நிகழ்வு பதிவு |
| r11 | vague | Make a simple helper for my weekend chores. | ok | ok | ok | ok | ok | 5.1 | 7233 | $0.006796 | select:select=high \| title: Weekend Chores Helper |
| r12 | very long | Build a community garden plot planner. Show a grid … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 7.1 | 8920 | $0.009172 | title: Community Garden Plot Planner |
