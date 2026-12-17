# Generator evaluation: generator-before

Method: 24 prompts through a local Untl server (http://127.0.0.1:4412) with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset.

Checks (version 1, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading or using the main action.
- `mainAction`: A visible primary control (after filling empty fields) changes the app output or saved state without an error.
- `stateSaved`: After the main action the server holds a new version with a non-empty saved state object.
- `stateRestored`: Reloading the page keeps the saved state and shows it on the page: at least 40% of the saved values (ids, timestamps and version counters ignored) and at least one saved non-zero number appear in the reloaded app text.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 24 of 24 prompts run, 18 passed every check. Failures: JS error 1, main action 1, state saved 4, state restored 1, overflow 1, generation 0. Generation time median 3.8 s (max 6.6 s), tokens total 130064, cost total $0.157249.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| p01 | poll | Create a team lunch poll. Show five lunch options a… | ok | ok | ok | ok | ok | 3.8 | 5140 | $0.006137 | radio:pizza \| title: Team Lunch Poll |
| p02 | poll | Build a poll for our weekly team meeting time with … | ok | ok | ok | ok | ok | 4.8 | 6222 | $0.007772 | radio:mon10 \| title: Weekly Meeting Time Poll |
| p03 | sign-up | Make a volunteer sign-up sheet for a beach cleanup … | ok | ok | ok | ok | ok | 5.5 | 6314 | $0.007925 | title: Beach Cleanup — Volunteer Sign-Up |
| p04 | sign-up | Create a class sign-up page for a pottery workshop.… | ok | ok | ok | ok | ok | 4.8 | 5071 | $0.006045 | radio:morning \| title: Pottery Workshop — Sign Up |
| p05 | checklist | Build a packing checklist for a two day camping tri… | ok | ok | ok | ok | ok | 3.8 | 5952 | $0.007374 | select:select=food; checkbox:Tent + stakes \| title: Camping Packing Checklist |
| p06 | checklist | Make a daily opening checklist for a cafe with eigh… | ok | ok | ok | ok | ok | 3.5 | 4470 | $0.005147 | checkbox:box; checkbox:box \| title: Cafe Opening Checklist |
| p07 | calculator | Create a tip splitter calculator. Enter the bill am… | ok | ok | ok | ok | ok | 5.7 | 5093 | $0.006082 | title: Tip Splitter |
| p08 | calculator | Build a loan repayment calculator with loan amount,… | ok | ok | ok | ok | FAIL: after action: scrollWidth 429 > 368 | 3.7 | 4832 | $0.005702 | title: Loan Repayment Calculator |
| p09 | quiz | Make a five question quiz about world capitals. Eac… | ok | ok | FAIL: no save reached the server | ok | ok | 2.3 | 3793 | $0.004140 | title: World Capitals Quiz |
| p10 | quiz | Create a true or false quiz about the water cycle w… | ok | ok | FAIL: no save reached the server | ok | ok | 3.4 | 5167 | $0.006216 | title: Water Cycle — True or False |
| p11 | booking | Build a tennis court booking form. Collect name, da… | ok | ok | ok | ok | ok | 3.5 | 4964 | $0.005898 | input:date=2026-12-18; input:time=10:00; select:court=2 \| title: Tennis Court Booking |
| p12 | booking | Create a meeting room reservation tool. People ente… | ok | ok | ok | ok | ok | 3.9 | 5950 | $0.007365 | select:select=Boreal \| title: Meeting Room Reservations |
| p13 | tracker | Make a seven day habit tracker. People add habits b… | ok | ok | ok | ok | ok | 4.1 | 5858 | $0.007256 | title: Seven Day Habit Tracker |
| p14 | tracker | Build an expense tracker. Add an expense with descr… | ok | ok | ok | ok | ok | 2.9 | 4851 | $0.005733 | select:cat=Food \| title: Expense Tracker |
| p15 | game | Create a memory match game with eight pairs of card… | ok | ok | FAIL: no save reached the server | ok | ok | 2.7 | 4003 | $0.004453 | title: Memory Match |
| p16 | game | Build a number guessing game. Pick a secret number … | ok | ok | ok | FAIL: saved state changed after reload | ok | 6.6 | 5699 | $0.007010 | title: Number Guessing Game |
| p17 | form with data | Build a check-in form for the event guest list. Sho… | ok | ok | ok | ok | ok | 2.9 | 4277 | $0.004757 | checkbox:Checked in: Asha Rao \| title: Event Guest Check-in |
| p18 | form with data | Create a stock count form using the attached items.… | ok | ok | ok | ok | ok | 3.6 | 5797 | $0.007051 | title: Stock Count Form |
| p19 | tamil | ஒரு அலுவலக மதிய உணவுக்கான வாக்கெடுப்பை உருவாக்குங்க… | ok | ok | ok | ok | ok | 3.4 | 4270 | $0.004760 | title: மதிய உணவு வாக்கெடுப்பு |
| p20 | tamil | இன்றைய வேலைகளுக்கான சரிபார்ப்பு பட்டியலை உருவாக்குங… | ok | ok | ok | ok | ok | 3.6 | 4771 | $0.005515 | checkbox:காலை வேலைப் பட்டியலைப் பாருங்கள்; checkbox:முக்கிய மின்னஞ்சல்களுக்குப் பதிலளியுங்கள் \| title: இன்றைய சரிபார்ப்… |
| p21 | vague | Make something useful for a small team. | ok | ok | ok | ok | ok | 4.3 | 6371 | $0.008046 | select:select=In progress \| title: Team Board |
| p22 | vague | A little tool for my shop. | FAIL: App error. Uncaught SyntaxError: Unexpected token ')' | FAIL: no visible or saved change after clicked "Add to cart, "Complete sale"" | FAIL: no save reached the server | ok | ok | 4.6 | 7165 | $0.009241 | select:select=Card \| title: Shop Counter |
| p23 | very long | Build a workshop registration manager for a communi… | ok | ok | ok | ok | ok | 4.4 | 6802 | $0.008412 | select:session=afternoon; checkbox:veg \| title: Workshop Registration Manager |
| p24 | very long | Build a personal reading tracker. People add a book… | ok | ok | ok | ok | ok | 3.9 | 7232 | $0.009209 | select:select=reading \| title: Reading Tracker |
