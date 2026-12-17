# Generator evaluation: generator-heldout-hosted-after

Method: 12 prompts through a local Untl server with Nexus Auto, 4 generations at a time, each launched and opened at 390x844 wide with agent-browser. Fresh workspace account per run, 7 day access deadline, no attached data except prompts marked with a dataset. Hosted mode: generation used a local server started with UNTL_GUEST_ORIGIN=https://run.untl.fyi at http://127.0.0.1:4423 so the hosted instructions applied; apps were launched and checked on the normal local server (http://127.0.0.1:4422); replies with a server action ran through the repository local sandbox (runtime/sandbox.js and rehearse.js) behind the page's untl.run calls. Nothing was launched to AWS and run.untl.fyi was never called.

Checks (version 4, fixed before the first run):
- `jsError`: No uncaught JavaScript error in the app frame or host page while loading, using the main action or reloading.
- `mainAction`: A visible primary control clicked after filling empty fields changes the app output or saved state without an error. Apps with no primary button are judged on their field changes from page load.
- `stateSaved`: After the main action the server holds a new version, measured from the state just before the primary click, with a non-empty saved state object. Saves made during page load or field preparation do not count.
- `stateRestored`: State saved must pass; reloading then keeps that state, restores checked checkboxes, shows at least 40% of the saved values (ids, timestamps, negative sentinels and version counters ignored), and the reloaded page differs from the first load.
- `overflow`: At 390 px wide the app frame has no horizontal overflow (scrollWidth <= innerWidth + 1) at load and after the main action.

Summary: 12 of 12 prompts run, 8 passed every check. Failures: JS error 1, main action 2, state saved 3, state restored 4, overflow 1, generation 1. Generation time median 4.8 s (max 7.6 s), tokens total 77285, cost total $0.071691. Retries: 0 of 12 generations needed more than one Nexus call (12 calls total). Server actions: 0.

| ID | Group | Prompt | JS error | Main action | State saved | State restored | Overflow | Time (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| h01 | sign-up | Create an RSVP form for a dinner party. Collect nam… | ok | ok | ok | ok | ok | 4.8 | 6392 | $0.005505 | select:guests=2; radio:pasta \| title: Dinner Party RSVP |
| h02 | poll | Build a poll for the best company mascot name with … | ok | ok | ok | ok | ok | 4.8 | 7000 | $0.007123 | radio:a \| title: Mascot Name Poll |
| h03 | checklist | Make a closing checklist for a small library with s… | ok | FAIL: no visible or saved change after clicked "Start a new day" | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 2.7 | 5224 | $0.003771 | checkbox:Sweep and tidy reading areas, return stray books to carts \| title: Library Closing Checklist |
| h04 | calculator | Create a paint quantity calculator. Enter room leng… | ok | ok | ok | ok | ok | 4.8 | 6957 | $0.006359 | select:select=12 \| title: Paint Quantity Calculator |
| h05 | quiz | Make a four question quiz on basic Spanish greeting… | ok | ok | ok | ok | ok | 3.6 | 6989 | $0.006417 | title: Spanish Greetings Quiz |
| h06 | booking | Build a bike rental booking form with renter name, … | ok | ok | ok | ok | ok | 7.6 | 8341 | $0.008434 | title: Bike Rental Booking |
| h07 | tracker | Make a daily water intake tracker. People log cups … | ok | ok | ok | ok | ok | 5.0 | 7704 | $0.007486 | title: Water Intake Tracker |
| h08 | game | Create a rock paper scissors game against the compu… | ok | ok | ok | ok | ok | 4.6 | 6546 | $0.005756 | title: Rock Paper Scissors |
| h09 | form with data | Create a shift sign-up board using the attached sta… | ok | ok | ok | ok | ok | 3.6 | 6824 | $0.006213 | title: Shift Sign-Up Board |
| h10 | tamil | ஒரு நூலகப் புத்தக விமர்சனப் படிவத்தை உருவாக்குங்கள்… | ok | ok | ok | FAIL: reloaded page looks like the first load | ok | 3.4 | 5775 | $0.004542 | title: நூலகப் புத்தக விமர்சனம் |
| h11 | vague | Something handy for planning a trip with friends. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | FAIL: not run: The model reached its output limit. Ask for a smaller app or switch models. | 0.0 | n/a | n/a | The model reached its output limit. Ask for a smaller app or switch models. |
| h12 | very long | Build a recipe scaler and shopping list for a cooki… | ok | ok | FAIL: no save reached the server | FAIL: no saved state to restore | ok | 5.4 | 9533 | $0.010085 | title: Recipe Scaler &amp; Shopping List |
