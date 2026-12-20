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
10. **Play Auroral Basin: voxel world** in [Apps](auroral-basin/apps-1440.webp), or open a [fresh copy](auroral-basin/draft-390.webp) from [Templates → Other](auroral-basin/templates-1440.webp). Click to look around, walk with WASD and left-click to mine. Press 8, right-click to place a lamp, then press N for [night](auroral-basin/lamps-1440.webp) or tap [Night on a phone](auroral-basin/night-390.webp). The live world [keeps your edits](auroral-basin/reload-1440.webp) until the demo ends.

## What is real and what is staged

- The three apps are made with the same POC starters and the same launch path as any app.
  The row rules, View as, the usage feed and the audit log are the real ones.
- The CRM is staged: no HubSpot or Salesforce account is connected. The Northwind deal and the
  Brightline result are rows Untl keeps for each app. With a CRM connected, Untl reads the stage
  and writes the result itself.
- The opens and actions by Ana, Ben and Kai are recorded for the story; nobody outside used the
  apps.
- The workspace and its data are deleted after 24 hours.

## Run the same story on your machine

On a local server the story is offered only to demo workspaces. Start the server with
`UNTL_WORKSPACE_SCOPE=demo:local`, sign up with any email that ends in `@demo.invalid`, then
`POST /api/demo/story` once. The call is safe to repeat: a second call changes nothing.
