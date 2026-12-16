# Untl templates

A template carries a workflow between workspaces. A manifest is the runnable draft bound to one source, deadline and set of people. Neither starts an app until an operator chooses **Launch app**.

## Try a review round

1. Sign in and go to **Workflows → Manage lists → Import list**. Upload [these five fictional submissions](./demo-day.csv). Map ID, title, team and description. Leave the organizer email out.
2. Use the list in a new app, open **Import JSON** and select [the accelerator template](./accelerator.untl.json).
3. Use the template and generate the plan. This path works locally without an AI request. Change the five placeholder names to reviewer labels. The plan should produce 15 assignments, three for each reviewer.
4. Open **Edit workflow**. Flow and Blocks edit the draft directly. In JSON, choose **Apply** after editing. Use **Template** on the plan to share the portable shape. The workflow editor's raw JSON contains the source ID and names and belongs inside your workspace.
5. Launch. Each guest can see the records they were assigned. Complete the round or close early. Once at least one project has all three scores, use **Create awards** on the closed review to issue certificates from the saved ranking.

## Ask an assistant to design a template

Copy this instruction into a coding assistant such as Claude and describe the job. Share the workflow rules only. Untl binds the result to your data locally.

> Generate one JSON object for Untl. Return plain JSON only. Use exactly the keys in the following sample. Choose review, checkin or awards. Duration is 1 to 525600 whole minutes from preparing the draft. For review use 1 to 50 people, 1 to 8 unique scoring criteria (60 characters each at most), reviewsPerItem between 1 and people, and topN 1. Checkin uses 1 to 50 people and no criteria. Awards uses 0 people, no criteria and topN between 1 and the number of ranked items. For both checkin and awards use an empty rubric array and reviewsPerItem 1. Omit identifiers, names, external links, credentials and source rows. Ask a question if the job cannot fit these capabilities.

```json
{"format":"untl/v1","kind":"review","people":3,"reviewsPerItem":2,"rubric":["Usefulness","Originality"],"durationMinutes":1440,"topN":1}
```

Paste that JSON into the new app composer or import a file. Inspect all fields before launch. The rubric is included when exporting, so keep confidential labels out of shared templates. Export uses the time remaining in a draft, rounded up to a minute. An expired draft gets a day.
