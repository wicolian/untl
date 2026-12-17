# Generator evaluation: generator-heldout-before

Method: 12 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Normal mode: no UNTL_GUEST_ORIGIN on the server, so no server action extension was used.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 12 of 12 prompts run, 7 passed every check. Failures: JS error 0, main action 0, state saved 3, state restored 4, overflow 1, generation 0. Generation time median 4.5 s (max 5.4 s), tokens total 63645, cost total $0.076769. Retries: 0 of 12 generations needed more than one Nexus call (12 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| h01 | sign-up | Create an RSVP form for a dinner party. Collect nam… | ok | ok | ok | ok | FAIL: after action: scrollWidth 384 > 368 | 5.3 | 5049 | $0.006018 | title: Dinner Party RSVP |
| h02 | poll | Build a poll for the best company mascot name with … | ok | ok | ok | ok | ok | 5.3 | 4861 | $0.005757 | title: Mascot Name Poll |
| h03 | checklist | Make a closing checklist for a small library with s… | ok | ok | ok | FAIL: checked fields changed after reload | ok | 5.3 | 4232 | $0.004817 | checkbox:box; checkbox:box \| title: Library Closing Checklist |
| h04 | calculator | Create a paint quantity calculator. Enter room leng… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.8 | 3822 | $0.004197 | title: Paint Quantity Calculator |
| h05 | quiz | Make a four question quiz on basic Spanish greeting… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 3.5 | 5010 | $0.005990 | title: Spanish Greetings Quiz |
| h06 | booking | Build a bike rental booking form with renter name, … | ok | ok | ok | ok | ok | 4.0 | 4825 | $0.005701 | select:size=Small \| title: Bike Rental Booking |
| h07 | tracker | Make a daily water intake tracker. People log cups … | ok | ok | ok | ok | ok | 4.0 | 5863 | $0.007266 | title: Water Intake Tracker |
| h08 | game | Create a rock paper scissors game against the compu… | ok | ok | ok | ok | ok | 2.9 | 4138 | $0.004685 | title: Rock Paper Scissors |
| h09 | form with data | Create a shift sign-up board using the attached sta… | ok | ok | ok | ok | ok | 5.3 | 6211 | $0.007675 | title: Shift Sign-Up Board |
| h10 | tamil | ஒரு நூலகப் புத்தக விமர்சனப் படிவத்தை உருவாக்குங்கள்… | ok | ok | ok | ok | ok | 4.0 | 5770 | $0.007049 | title: நூலகப் புத்தக விமர்சனம் |
| h11 | vague | Something handy for planning a trip with friends. | ok | ok | ok | ok | ok | 4.9 | 6617 | $0.008417 | input:date=2026-12-18; select:select=idea \| title: Trip Planner |
| h12 | very long | Build a recipe scaler and shopping list for a cooki… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.4 | 7247 | $0.009197 | title: Recipe Scaler &amp; Shopping List |
