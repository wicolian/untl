# Generator evaluation: generator-hosted-after

Method: 24 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4423 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4422); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 24 of 24 prompts run, 19 passed every check. Failures: JS error 2, main action 1, state saved 2, state restored 5, overflow 1, generation 1. Generation time median 3.8 s (max 6.2 s), tokens total 161063, cost total $0.150407. Retries: 0 of 24 generations needed more than one Nexus call (24 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 6.2 | 7266 | $0.007493 | radio:Pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 3.9 | 7274 | $0.007514 | title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 6.2 | 7196 | $0.007397 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 6.2 | 7658 | $0.008090 | title: Pottery Workshop Sign-Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 4.3 | 7133 | $0.006618 | select:group=food; checkbox:box \| title: Two-Day Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 3.5 | 6323 | $0.005400 | checkbox:Turn on the espresso machine and let it heat up; checkbox:Set up and test the coffee grinder \| title: Cafe Ope… |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 3.6 | 6424 | $0.005552 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | ok | 4.2 | 8180 | $0.008193 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.5 | 5961 | $0.004863 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | ok | FAIL: only 1 of 3 saved values shown after reload | ok | 4.0 | 7444 | $0.007091 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.8 | 7568 | $0.007263 | input:time=10:00; select:court=2; select:select=1; select:select=all \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 3.7 | 6874 | $0.006225 | select:select=Beacon \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | FAIL: App error. Uncaught TypeError: Cannot read properties of null (reading 'appendChild') | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.4 | 6183 | $0.005203 | title: Seven-Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 4.7 | 7059 | $0.006515 | select:category=Transport \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 2.7 | 5455 | $0.004103 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | ok | ok | 3.5 | 6143 | $0.005135 | title: Number Guess |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 3.4 | 6780 | $0.006138 | title: Event Check-In |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.6 | 6533 | $0.005777 | title: Stock Count |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.5 | 6115 | $0.005022 | title: அலுவலக மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.5 | 5847 | $0.004623 | checkbox:இன்றைய அஞ்சல் மற்றும் மின்னஞ்சல்களைச் சரிபார் \| title: இன்றைய சரிபார்ப்பு பட்டியல் |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 4.2 | 7819 | $0.007679 | select:select=high; select:Sort tasks=old \| title: Team Board — shared tasks |
| p22 | vague | A little tool for my shop. | ok | ok | ok | ok | ok | 4.8 | 8970 | $0.009407 | title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | 0.0 | n/a | n/a | The model reached its output limit. Ask for a smaller app or switch models. |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 5.6 | 8858 | $0.009107 | select:status=reading \| title: Reading Tracker |
