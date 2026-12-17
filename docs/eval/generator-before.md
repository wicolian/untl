# Generator evaluation: generator-before

Method: 24 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 24 of 24 prompts run, 17 passed every check. Failures: JS error 0, main action 0, state saved 5, state restored 7, overflow 1, generation 0. Generation time median 4.0 s (max 5.5 s), tokens total 137037, cost total $0.167766. Retries: 0 of 24 generations needed more than one Nexus call (24 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 3.5 | 5017 | $0.005971 | radio:pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 2.5 | 3800 | $0.004154 | title: Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 3.9 | 5649 | $0.006928 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 3.5 | 5572 | $0.006812 | title: Pottery Workshop — Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 4.1 | 5714 | $0.007017 | select:group=food; checkbox:box; checkbox:box \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | FAIL: checked fields changed after reload | ok | 3.3 | 4311 | $0.004908 | checkbox:Turn on the espresso machine and let it heat; checkbox:Check the till float is correct \| title: Cafe Opening C… |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.0 | 5854 | $0.007238 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.0 | 6640 | $0.008425 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.9 | 4117 | $0.004638 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.9 | 5253 | $0.006345 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 4.5 | 6568 | $0.008289 | input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.1 | 6020 | $0.007470 | select:select=Beacon \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.8 | 5223 | $0.006304 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 4.1 | 5538 | $0.006764 | select:cat=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.8 | 4314 | $0.004932 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.8 | 4090 | $0.004596 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 4.0 | 5466 | $0.006540 | checkbox:Checked in: Asha Rao \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.2 | 5659 | $0.006844 | title: Stock Count Form |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.5 | 4404 | $0.004961 | radio:idli \| title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 4.8 | 6478 | $0.008091 | checkbox:முடிந்தது: இன்றையின் முக்கிய மின்னஞ்சல்களைப் படித்து பதிலளி; checkbox:முடிந்தது: காலைக் கூட்டத்திற்கான தயாரிப்… |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 4.6 | 7083 | $0.009117 | select:Show=open \| title: Team Hub — Shared Tasks & Standup |
| p22 | vague | A little tool for my shop. | ok | ok | ok | FAIL: reloaded page looks like the first load | FAIL: load: scrollWidth 383 > 368 | 5.4 | 8108 | $0.010653 | select:Filter by stock status=low \| title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 5.5 | 8157 | $0.010450 | select:session=afternoon; checkbox:vegetarian \| title: Community Coding Day — Registration Manager |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 5.4 | 8002 | $0.010319 | select:status=reading \| title: Reading Tracker |
