# Generator evaluation: generator-before

Method: 24 prompts through a local Untl server (http://127.0.0.1:4412) with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset.

Checks (version 2, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, and shows it on the page: at least 40% of the saved values (ids, timestamps and version counters ignored) and at least one saved non-zero number appear in the reloaded app text.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 24 of 24 prompts run, 15 passed every check. Failures: JS error 0, main action 2, state saved 6, state restored 7, overflow 2, generation 0. Generation time median 3.9 s (max 7.2 s), tokens total 133553, cost total $0.162374.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | FAIL: no saved non-zero number shown after reload | ok | 4.8 | 5581 | $0.006798 | radio:tacos \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 4.8 | 5946 | $0.007358 | radio:mon10 \| title: Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | FAIL: after action: scrollWidth 379 > 368 | 4.8 | 5699 | $0.006987 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | FAIL: no visible or saved change after changed 2 field(s) | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.4 | 4956 | $0.005873 | radio:s1; click failed on "Sign me up": ✗ Element '@e9' is covered by <span.pw-bar inside div#pw-slots> at its click po… |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 4.2 | 5607 | $0.006856 | select:Group for the new item=food; checkbox:box \| title: 2-Day Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 2.4 | 3544 | $0.003758 | checkbox:Turn on the espresso machine and let it reach pressure \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.0 | 5207 | $0.006253 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 3.9 | 6145 | $0.007671 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.8 | 4365 | $0.004998 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.8 | 4031 | $0.004501 | title: Water Cycle Quiz — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | FAIL: after action: scrollWidth 502 > 368 | 3.6 | 6132 | $0.007635 | select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 3.7 | 5792 | $0.007128 | input:time=10:00; select:select=Bayside \| title: Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.4 | 5001 | $0.005961 | title: Seven-Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.5 | 5221 | $0.006288 | select:category=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.0 | 4204 | $0.004755 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.4 | 5089 | $0.006082 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.3 | 5594 | $0.006732 | checkbox:Check in Asha Rao; checkbox:Check in Ben Li \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 6.1 | 5912 | $0.007223 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 4.0 | 4774 | $0.005516 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.5 | 4642 | $0.005321 | checkbox:முடிந்ததா: காலை மின்னஞ்சல்களைச் சரிபார்க்க; checkbox:முடிந்ததா: முக்கிய வேலைகளின் பட்டியலை முடிக்க \| title: இன… |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 3.8 | 6039 | $0.007548 | input:date=2026-12-18 \| title: Team Board |
| p22 | vague | A little tool for my shop. | ok | FAIL: no visible or saved change after clicked "Add sale" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 7.2 | 7861 | $0.010285 | select:select=; select:select=Card \| title: Shop Register — Daily Sales & Stock |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 4.6 | 8051 | $0.010286 | select:session=Afternoon; checkbox:veg \| title: Workshop Registration Manager |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 4.7 | 8160 | $0.010556 | select:select=reading \| title: Reading Tracker |
