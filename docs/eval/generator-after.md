# Generator evaluation: generator-after

Method: 24 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 24 of 24 prompts run, 20 passed every check. Failures: JS error 0, main action 0, state saved 0, state restored 4, overflow 0, generation 0. Generation time median 3.9 s (max 6.0 s), tokens total 164031, cost total $0.162805. Retries: 0 of 24 generations needed more than one Nexus call (24 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 5.8 | 6425 | $0.006622 | radio:pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 3.4 | 5653 | $0.004909 | radio:Monday 10am \| title: Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 5.8 | 7006 | $0.007503 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 5.8 | 7013 | $0.007513 | radio:morning \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 5.0 | 7298 | $0.007382 | select:select=food; checkbox:Tent & poles; checkbox:Rain fly & guy lines \| title: 2-Day Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 2.7 | 4752 | $0.003560 | checkbox:Turn on the espresso machine and let it heat; checkbox:Check the till float is correct \| title: Cafe Opening C… |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 3.9 | 6967 | $0.006883 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 4.6 | 7471 | $0.007647 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: only 1 of 3 saved values shown after reload | ok | 3.7 | 6384 | $0.006014 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | FAIL: only 1 of 3 saved values shown after reload | ok | 3.8 | 5564 | $0.005352 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.5 | 6176 | $0.005691 | select:start=08:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 3.8 | 6278 | $0.005847 | select:select=Bramble \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.5 | 6839 | $0.006703 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.5 | 6096 | $0.005586 | select:select=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.8 | 6515 | $0.006209 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.4 | 6546 | $0.006255 | title: Guess the Number |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.8 | 6820 | $0.006589 | title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.3 | 6992 | $0.006857 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 4.1 | 6462 | $0.006059 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.5 | 6183 | $0.005643 | checkbox:முடிந்ததா: மின்னஞ்சல்களைப் பார்வது \| title: இன்றைய வேலைகள் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 4.8 | 7975 | $0.008430 | input:date=2026-12-18; select:select=high \| title: Team Board |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 4.9 | 8264 | $0.008865 | select:select=all \| title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 6.0 | 10278 | $0.012238 | select:session=afternoon; checkbox:veg \| title: Coding Day — Workshop Registration |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 4.6 | 8074 | $0.008447 | select:select=reading \| title: Reading Tracker |
