# Judge tour: a permanent map, three temporary apps

Time: under 3 minutes. You need no account, no licence, no CRM and no model key. Every step below
runs on [demo.untl.fyi](https://demo.untl.fyi/) with made-up data.

## The story

Juniper Data is a made-up data pipeline tool. Its sales engineer runs proofs of concept (POCs) for
prospects. A POC is a small app the prospect uses for a few days, on Juniper's own data, until the
deal is decided. Your demo workspace opens in the middle of that week:

| App | Prospect | State | Rule |
| --- | --- | --- | --- |
| Northwind: usage dashboard | Northwind, deal "Northwind usage pilot" in Proposal | Live | Each person sees rows where the domain matches their email domain. Ends when the deal closes. |
| Globex: approval flow | Globex | Live, ends today | Each person sees requests where the requester matches their email domain. |
| Brightline: sync preview | Brightline | Ended | The deal closed won. The result was written on the deal. |

People in the story: `ana@northwind.example` (Northwind), `ben@globex.example` (Globex),
`kai@brightline.example` (Brightline). All emails use `.example` and reach no one.

## The clicks

1. **A workspace in the middle of a real week.** Open [demo.untl.fyi](https://demo.untl.fyi/) and
   choose **Start a demo workspace**. You see **Your apps**: two live apps and one ended app, each
   with who uses it, how many opens and when it ends. A banner says **Globex: approval flow ends
   today**, with **Add a week**.
2. **The map is the permanent part.** Choose **Business map** in the side bar. The list shows the
   sample company objects: Account, Contact, Deal, Ticket and Product usage, linked by account, the
   shared **Usage** object the Northwind app reads, and the sample Customer and Customers lists.
   Choose **Graph**: a bar says **1 possible match in customer**. Choose **Review matches**:
   Northwind (Account) and NORTHWIND Inc (Trade show companies) wait side by side, with **Same
   company** and **Different**.
3. **An app is a temporary view on the map.** Open **Northwind: usage dashboard** from the side
   bar. As the owner you see all 10 usage rows, Northwind and Globex. The **Contract** panel on the
   right says in plain words what the app reads, who signs in, the row rule and when it ends. To see
   the page as a prospect, open the public link and choose **Continue as Ana**: she sees 6 Northwind
   rows, and **Continue as Ben** sees 4 Globex rows.
4. **Each person sees only their rows.** In the Contract panel choose **Change access**. Under
   **Rows** the rule reads "Each person sees rows where domain matches their email domain." Under
   **View as** type `ana@northwind.example` and choose **View as**: she sees 6 rows, all Northwind.
   Type `ben@globex.example`: he sees 4 rows, all Globex.
5. **The app ends by itself.** Under **Until**, **Deal stage** is on: the app ends when Northwind
   usage pilot closes, won or lost. Now it is in Proposal.
6. **Every open and action is on record.** Close the sheet and open the **Activity** tab. You see
   opens, people and actions, and `ana@northwind.example` running the dashboard.
7. **The same rules hold for the next app.** Open **Globex: approval flow**, then **Change access**,
   and view as `ben@globex.example`: he sees only the four requests from Globex, not the one from
   Northwind.
8. **When an app ends, the result goes back on the map.** Open **Brightline: sync preview**. The
   outcome page shows how long it ran, **The deal** (Brightline sync pilot, **Closed won**), the
   **Note on the deal**, and that Untl wrote the result on the deal. Under **Next**, **Push the
   result to the CRM** is already done; choose **Promote to a spec** and the page shows **Download
   the spec**. **Run it again**, **Save as a template** and **Reuse as a new app** are the other
   moves.
9. **A new app starts from a template, with no model call.** Choose **Templates**. Filter by **Sales
   POCs**, **Partner and events**, **Ops consoles**, **Customer apps**, **Internal tools** or
   **Other**. Under **Partner and events** are the Hackathon portal and the Buildathon portal
   (register, submit with proof, run demos and challenges, judge and publish). Every template opens
   with no model call.
10. **Play Auroral Basin: voxel world** in **Apps**, or open a **fresh copy** from **Templates → Other**. Click to look around, walk with WASD and left-click to mine. Press 8, right-click to place a lamp, then press N for **night** or tap **Night on a phone**. The live world **keeps your edits** until the demo ends.

To run Untl on your own machine instead, the repository includes a free evaluation license, so a local run works out of the box. See [Getting started](/docs/getting-started/).

## Known limits on the demo

- **Hosted demo allowance:** 5 Nexus Auto calls per demo workspace, and 300 Nexus Auto calls per UTC day across all hosted workspaces. At a limit, templates, saved templates and Model keys still work.
- **Own subdomain:** after the address goes live, DNS can take up to 15 minutes to answer everywhere. The demo tour uses the share link, so no DNS is needed.
- **Email sign-in codes** are sent with AWS SES, so a code can reach any address the app owner allows. Limits: 500 code emails per app per day, 20 wrong codes per email per day.
- **CRM:** connecting HubSpot or Salesforce needs a token from your own account, so the demo tour does not include it.
- **Deal check on the hosted service:** the deal stage is checked when someone opens the app after the stage changes (and every 5 minutes on a private server).
