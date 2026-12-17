# Generator evaluation: generator-hosted-after

Method: 24 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4423 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4422); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 24 of 24 prompts run, 21 passed every check. Failures: JS error 0, main action 1, state saved 1, state restored 3, overflow 0, generation 0. Generation time median 3.9 s (max 5.4 s), tokens total 171705, cost total $0.161189. Retries: 0 of 24 generations needed more than one Nexus call (24 calls total). Server actions: 1.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 5.1 | 7020 | $0.006518 | radio:tacos \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | FAIL: saved values not shown after reload | ok | 5.1 | 6817 | $0.006240 | radio:mon10 \| title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 2.7 | 6091 | $0.005137 | radio:morning \| title: Beach Cleanup Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 5.1 | 6536 | $0.005804 | server action \| radio:sat-am \| title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 4.1 | 7672 | $0.007529 | select:select=food; checkbox:box \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 3.2 | 6005 | $0.005011 | checkbox:Unlock front door and switch on lights; checkbox:Turn on espresso machine and let it heat up \| title: Cafe Ope… |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 4.4 | 7345 | $0.007036 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.3 | 7799 | $0.007714 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | ok | ok | 3.4 | 6544 | $0.005828 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | ok | ok | 3.6 | 6795 | $0.006209 | title: Water Cycle True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.3 | 6387 | $0.005594 | input:date=2026-12-18; input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 4.6 | 7916 | $0.007875 | select:room=Bramble \| title: Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 4.4 | 8263 | $0.008416 | title: Seven-Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 3.6 | 6756 | $0.006163 | select:cat=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.9 | 6959 | $0.006449 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.3 | 6161 | $0.005264 | title: Guess the Number |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.3 | 5995 | $0.004895 | title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.5 | 6325 | $0.005404 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.5 | 6996 | $0.006447 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.3 | 6452 | $0.005598 | checkbox:காலை மின்னோட்டம் / தினசரி அறப்பணி; checkbox:மின்னஞ்சல்களுக்குப் பதில் அளிக்கவும் \| title: இன்றைய சரிபார்ப்பு ப… |
| p21 | vague | Make something useful for a small team. | ok | FAIL: no visible or saved change after clicked "Tasks" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.9 | 8102 | $0.008204 | title: Team Board — shared tasks &amp; standup notes |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 4.4 | 7900 | $0.007905 | select:select=card \| title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 5.4 | 9838 | $0.010527 | select:session=afternoon; checkbox:vegetarian \| title: Workshop Registration Manager |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 4.9 | 9031 | $0.009424 | select:status=reading \| title: Reading Tracker |
