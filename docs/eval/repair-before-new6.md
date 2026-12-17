# Repair evaluation: repair-before-new6

Method: 6 stored generated apps each broken once (scripts/eval-repair-cases.json), launched and opened at 390 px wide with agent-browser. Before repairing, the original and the broken app are both checked. The broken app is then sent to POST /api/generate with repair true and the fault text below, through a local Untl server with Nexus Auto. The repaired draft is launched and checked the same way.

Checks (version 2):
- `working`: All five generator checks pass on the repaired app: no JS error, main action works, state saved, state restored after reload, no sideways overflow at 390 px.
- `keptFeatures`: Every feature marker listed for the case (visible headings, controls and labels from the original app, plus attached data row values where the app uses a dataset) is still shown by the repaired app after reload.
- `targetFixed`: The check the break was built to fail now passes: the named generator check, or the saved state matches the original app's saved state for the same input (ids and timestamps ignored), or the expected text is shown.

Summary: 6 of 6 repaired apps passed all three checks (working 6, features kept 6, target fixed 6). Baseline originals passed all five checks in 6; breaks failed their target in 6. Repair time median 1.4 s (max 2.3 s), tokens total 27408 over 6 of 6 cases, cost total $0.014602 over 6 of 6 cases.

| ID | Set | App | Break | Fault | Baseline ok | Broken fails target | Working | Features kept | Target fixed | Pass | Repair (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| n01 | new6 | h01 | save loses a field | After I RSVP, the number of guests is saved as 1 instead of… | ok | yes | ok | ok | ok | PASS | 1.2 | 4168 | $0.001612 | repaired html 12338 bytes |
| n02 | new6 | h02 | script error on load | ReferenceError near line 1 of the document: brokenHelper is… | ok | yes | ok | ok | ok | PASS | 1.1 | 3944 | $0.001500 | repaired html 12277 bytes |
| n03 | new6 | h04 | wrong total | The paint quantity is wrong: it ignores the second coat. Fi… | ok | yes | ok | ok | ok | PASS | 1.5 | 5041 | $0.000175 | repaired html 15862 bytes |
| n04 | new6 | h07 | missing state after reload | After I add cups of water and reload, my history is gone. S… | ok | yes | ok | ok | ok | PASS | 2.3 | 5477 | $0.007749 | repaired html 16807 bytes |
| n05 | new6 | h08 | save never called | After a round the score shows but nothing is saved, and a r… | ok | yes | ok | ok | ok | PASS | 1.4 | 4324 | $0.001729 | version 0 -> 1; repaired html 12423 bytes |
| n06 | new6 | h10 | sideways overflow at 390 | On a 390 px phone the page scrolls sideways. Make the layou… | ok | yes | ok | ok | ok | PASS | 1.4 | 4454 | $0.001838 | repaired html 12828 bytes |
