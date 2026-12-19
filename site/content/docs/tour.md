# The 2-minute tour

This is the judge tour from the README. You need no license and no account. It runs on the hosted demo.

1. Open [demo.untl.fyi](https://demo.untl.fyi/) and choose **Start a demo workspace**. No signup. The workspace and its data expire after 24 hours. Demo data is synthetic.
2. In the sidebar, open **Business map**. It shows sources, objects, links and the apps that use them. If the map is empty, open **Templates** in the sidebar, open **Support surge desk** (no model call), then come back to **Business map**.
3. Open **New app**, keep **Nexus Auto** as the model and type "Build a writing timer with 5, 15 and 25 minute presets and a field to save my goal." Press Enter or the arrow button (**Generate app**). The chat shows each build step as it happens. A build takes about 10 to 15 seconds and the numbers change from run to run. Read the receipt under the result. It looks like `Nexus Auto → deepseek-v4p1-flash-1214-ultrafast · 4 replies · 65,241 reported tokens · 11.0 s`. The **Nexus** screen lists every receipt and the totals.
4. Choose **Publish**. Pick an end time (**1 day**, **3 days**, **1 week** or **Pick a time**) and publish. The link shows in the **App link** box. Choose **Open**, save a goal and see it saved.
5. Choose **Share**, then open **Domain and sign-in**. This is how an owner puts the app on a subdomain such as `support.example.com`, with email one-time-code sign-in and a rule for who may sign in. You do not need to change DNS for the tour: the panel shows the records an owner adds and the status of each.
6. Optional: **Close app** ends guest access at once. A new visit to the link shows **This link has closed**. The results stay with the owner: **Use as a source**, **Results report**, **Run again**, or **Save as skill** from the app menu to reuse the app with no model call.

To run Untl on your own machine instead, the repository includes a free evaluation license, so a local run works out of the box. See [Getting started](/docs/getting-started/).

## Known limits on the demo

- **Hosted demo allowance:** 5 Nexus Auto calls per demo workspace, and 300 Nexus Auto calls per UTC day across all hosted workspaces. At a limit, templates, saved skills and Model keys still work.
- **Own subdomain:** after the address goes live, DNS can take up to 15 minutes to answer everywhere.
- **Email sign-in codes** are sent with AWS SES (production access, granted 19 Dec 2026), so a code can reach any address the app owner allows. Limits: 500 code emails per app per day, 20 wrong codes per email per day.
- **Not built yet:** Slack as a data source and call recordings.
