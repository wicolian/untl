# Repair evaluation: repair-before

Method: 12 stored generated apps each broken once (scripts/eval-repair-cases.json), launched and opened at 390 px wide with agent-browser. Before repairing, the original and the broken app are both checked. The broken app is then sent to POST /api/generate with repair true and the fault text below, through a local Untl server with Nexus Auto. The repaired draft is launched and checked the same way.

Checks (version 2):
- `working`: All five generator checks pass on the repaired app: no JS error, main action works, state saved, state restored after reload, no sideways overflow at 390 px.
- `keptFeatures`: Every feature marker listed for the case (visible headings, controls and labels from the original app, plus attached data row values where the app uses a dataset) is still shown by the repaired app after reload.
- `targetFixed`: The check the break was built to fail now passes: the named generator check, or the saved state matches the original app's saved state for the same input (ids and timestamps ignored), or the expected text is shown.

Summary: 11 of 12 repaired apps passed all three checks (working 11, features kept 12, target fixed 12). Baseline originals passed all five checks in 12; breaks failed their target in 12. Repair time median 1.2 s (max 1.7 s), tokens total 51125 over 12 of 12 cases, cost total $0.010063 over 12 of 12 cases.

| ID | Set | App | Break | Fault | Baseline ok | Broken fails target | Working | Features kept | Target fixed | Pass | Repair (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| c01 | first12 | p01 | script error on load | ReferenceError near line 1 of the document: missingHelper i… | ok | yes | ok | ok | ok | PASS | 1.7 | 4178 | $0.000113 | repaired html 12966 bytes |
| c02 | first12 | p02 | choice handler returns early (not saved) | Picking an option does not save my vote. The counts do not … | ok | yes | ok | ok | ok | PASS | 1.1 | 3586 | $0.000367 | version 1 -> 2; repaired html 10585 bytes |
| c03 | first12 | p03 | save loses a field | After I sign up, the email address is missing from the save… | ok | yes | ok | ok | ok | PASS | 1.0 | 4787 | $0.000170 | repaired html 15137 bytes |
| c04 | first12 | p07 | wrong total | The total is wrong: it subtracts the tip instead of adding … | ok | yes | ok | ok | ok | PASS | 1.3 | 4722 | $0.000123 | repaired html 14660 bytes |
| c05 | first12 | p05 | sideways overflow at 390 | On a 390 px phone the page scrolls sideways. Make the layou… | ok | yes | ok | ok | ok | PASS | 1.1 | 5086 | $0.001945 | repaired html 15701 bytes |
| c06 | first12 | p16 | missing state after reload | After I guess a number and reload, the game starts again wi… | ok | yes | ok | ok | ok | PASS | 1.4 | 4453 | $0.001811 | repaired html 13064 bytes |
| c07 | first12 | p14 | save never called | After I add an expense the list updates but nothing is save… | ok | yes | ok | ok | ok | PASS | 1.0 | 3869 | $0.000129 | version 0 -> 1; repaired html 12560 bytes |
| c08 | first12 | p12 | runtime error on main action | Clicking Reserve room shows an error: TypeError: Cannot rea… | ok | yes | ok | ok | ok | PASS | 1.3 | 4044 | $0.001547 | repaired html 12467 bytes |
| c09 | first12 | p13 | main content hidden | The page is blank. The main content is hidden and never sho… | ok | yes | ok | ok | ok | PASS | 1.1 | 4616 | $0.000125 | clicked "Add habit"; repaired html 14890 bytes |
| c10 | first12 | p06 | checkbox change not saved | Ticking a task does not save. The ticks reset after reload.… | ok | yes | FAIL: stateRestored (checked fields changed after reload) | ok | ok | FAIL | 1.2 | 2554 | $0.000189 | version 0 -> 2; repaired html 7866 bytes |
| c11 | first12 | p18 | wrong difference sign | The stock difference is backwards: counting 5 for an item w… | ok | yes | ok | ok | ok | PASS | 1.1 | 4705 | $0.001798 | repaired html 15427 bytes |
| c12 | first12 | p17 | attached data rows not shown (list loop never runs) | The guest list from the attached data is empty. Show all th… | ok | yes | ok | ok | ok | PASS | 1.3 | 4525 | $0.001746 | repaired html 14125 bytes |
