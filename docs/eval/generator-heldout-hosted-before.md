# Generator evaluation: generator-heldout-hosted-before

Method: 12 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4421 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4422); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 12 of 12 prompts run, 8 passed every check. Failures: JS error 0, main action 1, state saved 3, state restored 4, overflow 0, generation 0. Generation time median 4.6 s (max 5.6 s), tokens total 70944, cost total $0.083036. Retries: 0 of 12 generations needed more than one Nexus call (12 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| h01 | sign-up | Create an RSVP form for a dinner party. Collect nam… | ok | ok | ok | ok | ok | 4.8 | 6404 | $0.007659 | select:dish=pasta \| title: Dinner Party RSVP |
| h02 | poll | Build a poll for the best company mascot name with … | ok | ok | ok | ok | ok | 4.8 | 4551 | $0.004894 | title: Mascot Name Poll |
| h03 | checklist | Make a closing checklist for a small library with s… | ok | FAIL: no visible enabled control found | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.4 | 3347 | $0.003091 | title: Library Closing Checklist |
| h04 | calculator | Create a paint quantity calculator. Enter room leng… | ok | ok | ok | FAIL: saved values not shown after reload | ok | 5.1 | 6845 | $0.008325 | title: Paint Quantity Calculator |
| h05 | quiz | Make a four question quiz on basic Spanish greeting… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 4.2 | 5740 | $0.006679 | title: Spanish Greetings Quiz |
| h06 | booking | Build a bike rental booking form with renter name, … | ok | ok | ok | ok | ok | 4.0 | 5391 | $0.006144 | input:date=2026-12-18; radio:small \| title: Bike Rental Booking |
| h07 | tracker | Make a daily water intake tracker. People log cups … | ok | ok | ok | ok | ok | 4.8 | 6933 | $0.008465 | title: Daily Water Intake Tracker |
| h08 | game | Create a rock paper scissors game against the compu… | ok | ok | ok | ok | ok | 2.9 | 4441 | $0.004734 | title: Rock Paper Scissors |
| h09 | form with data | Create a shift sign-up board using the attached sta… | ok | ok | ok | ok | ok | 4.4 | 5363 | $0.006131 | title: Shift Sign-Up Board |
| h10 | tamil | ஒரு நூலகப் புத்தக விமர்சனப் படிவத்தை உருவாக்குங்கள்… | ok | ok | ok | ok | ok | 3.5 | 4897 | $0.005360 | title: நூலகப் புத்தக விமர்சனப் படிவம் |
| h11 | vague | Something handy for planning a trip with friends. | ok | ok | ok | ok | ok | 5.4 | 8402 | $0.010688 | input:date=2026-12-18; input:date=2026-12-18 \| title: Trip Planner |
| h12 | very long | Build a recipe scaler and shopping list for a cooki… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.6 | 8630 | $0.010865 | title: Cooking Club · Recipe Scaler &amp; Shopping List |
