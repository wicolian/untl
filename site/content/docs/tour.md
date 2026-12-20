# The 2-minute tour

This is the judge tour from the README. You need no license and no account. It runs on the hosted demo.

1. Open [demo.untl.fyi](https://demo.untl.fyi/) and choose **Start a demo workspace**. No signup. The workspace and its data expire after 24 hours. Demo data is synthetic.
2. If asked **What will you build first?**, pick **Sales POC**. The home screen now shows Sales POC template chips: Usage dashboard for a prospect, Mutual action plan, ROI calculator and Security questions tracker.
3. Click **Usage dashboard for a prospect**. The prompt fills in. Press Enter or the arrow button to build. Nexus Auto changes a proven template, and the chat shows each build step as it happens. A build takes about 10 to 15 seconds and the numbers change from run to run. Read the receipt under the result: it names the model Nexus chose, the replies, reported tokens and wall time. No model call is needed for a starter from **Templates** or a saved template.
4. Look at the **Contract** panel beside the preview. In plain words it says what the app reads, which actions it may take, who signs in, and when it ends.
5. Choose **Publish**. Pick an end time (**1 day**, **3 days**, **1 week** or **Pick a time**) and publish. The link shows in the **App link** box.
6. Open the **Access** sheet. Set **Who** (anyone with the link, people at an email domain, named people, or contacts on a CRM deal), the **Rows** rule (for example, each person sees rows where email matches their email), **Where** (link, your own subdomain, or embed) and **Until** (a date, a deal stage, a goal or by hand). Use **View as** with an email to see exactly the rows that person would get. Then choose **Copy link**.
7. Open the link and use the app once. Back in Studio, open the **Activity** tab to see opens, people, actions and any saves.
8. Choose **Close app** to end it now, or let the end time pass. The outcome page shows how long it ran and what was saved. From there you can **Run it again**, **Save as a template**, **Push the result to the CRM** (needs HubSpot or Salesforce connected), or **Promote to a spec**. A new visit to the link shows that the app has ended.

To run Untl on your own machine instead, the repository includes a free evaluation license, so a local run works out of the box. See [Getting started](/docs/getting-started/).

## Known limits on the demo

- **Hosted demo allowance:** 5 Nexus Auto calls per demo workspace, and 300 Nexus Auto calls per UTC day across all hosted workspaces. At a limit, templates, saved templates and Model keys still work.
- **Own subdomain:** after the address goes live, DNS can take up to 15 minutes to answer everywhere. The demo tour uses the share link, so no DNS is needed.
- **Email sign-in codes** are sent with AWS SES, so a code can reach any address the app owner allows. Limits: 500 code emails per app per day, 20 wrong codes per email per day.
- **CRM:** connecting HubSpot or Salesforce needs a token from your own account, so the demo tour does not include it.
- **Deal check on the hosted service:** the deal stage is checked when someone opens the app after the stage changes (and every 5 minutes on a private server).
