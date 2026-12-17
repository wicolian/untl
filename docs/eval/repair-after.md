# Repair evaluation: repair-after

Method: 18 stored generated apps each broken once (scripts/eval-repair-cases.json), launched and opened at 390 px wide with agent-browser. Before repairing, the original and the broken app are both checked. The broken app is then sent to POST /api/generate with repair true and the fault text below, through a local Untl server with Nexus Auto. The repaired draft is launched and checked the same way.

Checks (version 2):
- `working`: All five generator checks pass on the repaired app: no JS error, main action works, state saved, state restored after reload, no sideways overflow at 390 px.
- `keptFeatures`: Every feature marker listed for the case (visible headings, controls and labels from the original app, plus attached data row values where the app uses a dataset) is still shown by the repaired app after reload.
- `targetFixed`: The check the break was built to fail now passes: the named generator check, or the saved state matches the original app's saved state for the same input (ids and timestamps ignored), or the expected text is shown.

Summary: 18 of 18 repaired apps passed all three checks (working 18, features kept 18, target fixed 18). Baseline originals passed all five checks in 18; breaks failed their target in 18. Repair time median 1.3 s (max 2.3 s), tokens total 82982 over 18 of 18 cases, cost total $0.024311 over 18 of 18 cases.

| ID | Set | App | Break | Fault | Baseline ok | Broken fails target | Working | Features kept | Target fixed | Pass | Repair (s) | Tokens | Cost (USD) | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| c01 | first12 | p01 | script error on load | ReferenceError near line 1 of the document: missingHelper i… | ok | yes | ok | ok | ok | PASS | 1.2 | 4425 | $0.001591 | repaired html 12966 bytes |
| c02 | first12 | p02 | choice handler returns early (not saved) | Picking an option does not save my vote. The counts do not … | ok | yes | ok | ok | ok | PASS | 1.2 | 3697 | $0.001454 | version 0 -> 1; repaired html 10514 bytes |
| c03 | first12 | p03 | save loses a field | After I sign up, the email address is missing from the save… | ok | yes | ok | ok | ok | PASS | 1.5 | 5016 | $0.000145 | repaired html 15151 bytes |
| c04 | first12 | p07 | wrong total | The total is wrong: it subtracts the tip instead of adding … | ok | yes | ok | ok | ok | PASS | 1.3 | 4971 | $0.001802 | repaired html 14660 bytes |
| c05 | first12 | p05 | sideways overflow at 390 | On a 390 px phone the page scrolls sideways. Make the layou… | ok | yes | ok | ok | ok | PASS | 2.3 | 5333 | $0.000143 | repaired html 15701 bytes |
| c06 | first12 | p16 | missing state after reload | After I guess a number and reload, the game starts again wi… | ok | yes | ok | ok | ok | PASS | 2.0 | 4700 | $0.001813 | repaired html 13064 bytes |
| c07 | first12 | p14 | save never called | After I add an expense the list updates but nothing is save… | ok | yes | ok | ok | ok | PASS | 1.5 | 4164 | $0.000203 | version 0 -> 1; repaired html 12560 bytes |
| c08 | first12 | p12 | runtime error on main action | Clicking Reserve room shows an error: TypeError: Cannot rea… | ok | yes | ok | ok | ok | PASS | 1.2 | 4295 | $0.000130 | repaired html 12467 bytes |
| c09 | first12 | p13 | main content hidden | The page is blank. The main content is hidden and never sho… | ok | yes | ok | ok | ok | PASS | 1.1 | 4864 | $0.001763 | clicked "Add habit"; repaired html 14889 bytes |
| c10 | first12 | p06 | checkbox change not saved | Ticking a task does not save. The ticks reset after reload.… | ok | yes | ok | ok | ok | PASS | 1.2 | 2810 | $0.001062 | version 0 -> 2; repaired html 7847 bytes |
| c11 | first12 | p18 | wrong difference sign | The stock difference is backwards: counting 5 for an item w… | ok | yes | ok | ok | ok | PASS | 1.4 | 4952 | $0.001799 | repaired html 15427 bytes |
| c12 | first12 | p17 | attached data rows not shown (list loop never runs) | The guest list from the attached data is empty. Show all th… | ok | yes | ok | ok | ok | PASS | 1.3 | 4774 | $0.001751 | repaired html 14125 bytes |
| n01 | new6 | h01 | save loses a field | After I RSVP, the number of guests is saved as 1 instead of… | ok | yes | ok | ok | ok | PASS | 1.1 | 4417 | $0.001617 | repaired html 12338 bytes |
| n02 | new6 | h02 | script error on load | ReferenceError near line 1 of the document: brokenHelper is… | ok | yes | ok | ok | ok | PASS | 1.1 | 4191 | $0.001503 | repaired html 12277 bytes |
| n03 | new6 | h04 | wrong total | The paint quantity is wrong: it ignores the second coat. Fi… | ok | yes | ok | ok | ok | PASS | 1.4 | 5263 | $0.001918 | repaired html 15862 bytes |
| n04 | new6 | h07 | missing state after reload | After I add cups of water and reload, my history is gone. S… | ok | yes | ok | ok | ok | PASS | 1.2 | 5931 | $0.002186 | repaired html 16807 bytes |
| n05 | new6 | h08 | save never called | After a round the score shows but nothing is saved, and a r… | ok | yes | ok | ok | ok | PASS | 1.4 | 4579 | $0.001743 | version 0 -> 1; repaired html 12406 bytes |
| n06 | new6 | h10 | sideways overflow at 390 | On a 390 px phone the page scrolls sideways. Make the layou… | ok | yes | ok | ok | ok | PASS | 1.5 | 4600 | $0.001688 | repaired html 12846 bytes |
