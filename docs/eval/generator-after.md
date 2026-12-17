# Generator evaluation: generator-after

Method: 24 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 24 of 24 prompts run, 21 passed every check. Failures: JS error 1, main action 1, state saved 1, state restored 3, overflow 1, generation 0. Generation time median 3.8 s (max 5.1 s), tokens total 166462, cost total $0.165764. Retries: 0 of 24 generations needed more than one Nexus call (24 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 4.3 | 6736 | $0.006609 | radio:tacos \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 4.4 | 7735 | $0.008134 | radio:mon10 \| title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 4.5 | 7697 | $0.008077 | radio:morning \| title: Beach Cleanup Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 3.5 | 6008 | $0.005543 | radio:Morning, 8 spots remaining \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 3.6 | 6529 | $0.006317 | select:Group=food; checkbox:box; checkbox:box \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 2.5 | 4634 | $0.003485 | checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 3.7 | 6464 | $0.006231 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.5 | 7780 | $0.008212 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 3.4 | 6652 | $0.006518 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 4.0 | 7073 | $0.007153 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.5 | 6307 | $0.005975 | input:date=2026-12-18; input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 4.4 | 7788 | $0.008200 | select:select=Room B \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 3.3 | 6577 | $0.006412 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.8 | 7389 | $0.007618 | title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | ok | ok | 2.4 | 5446 | $0.004696 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.2 | 6529 | $0.006333 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.5 | 6053 | $0.005499 | checkbox:Checked in: Asha Rao; checkbox:Checked in: Ben Li \| title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 4.1 | 6680 | $0.006453 | title: Stock Count Form |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.5 | 6831 | $0.006679 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 2.7 | 5302 | $0.004424 | checkbox:முடிந்தது: காலைக் கூட்டத்திற்கான குறிப்புகளைத் தயார் செய் \| title: இன்றைய சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | FAIL: only 1 of 4 saved values shown after reload | ok | 4.8 | 9121 | $0.010249 | select:select=; select:select=now; select:select=open \| title: Team Pulse — Small Team Dashboard |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 5.1 | 8916 | $0.009942 | title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | FAIL: browser check failed: agent-browser get failed: {"code":"outcome_unknown","error":"Invalid response: EOF while parsing a value at line 1 colum | FAIL: browser check failed: agent-browser get failed: {"code":"outcome_unknown","error":"Invalid response: EOF while parsing a value at line 1 colum | FAIL: browser check failed: agent-browser get failed: {"code":"outcome_unknown","error":"Invalid response: EOF while parsing a value at line 1 colum | FAIL: browser check failed: agent-browser get failed: {"code":"outcome_unknown","error":"Invalid response: EOF while parsing a value at line 1 colum | FAIL: browser check failed: agent-browser get failed: {"code":"outcome_unknown","error":"Invalid response: EOF while parsing a value at line 1 colum | 4.7 | 8421 | $0.008918 | agent-browser get failed: {"code":"outcome_unknown","error":"Invalid response: EOF while parsing a value at line 1 colu… |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 5.0 | 7794 | $0.008085 | title: Reading Tracker |
