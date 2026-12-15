# Untl

[Try the interactive demo](https://untl.fyi/)

Untl is a proposed open-source platform for temporary apps. The workspace remembers how your organization works. Each app gets its own sandbox, an AI budget and an end condition. Give the agent a job and a stopping rule, like “review pull requests until our usual reviewer comes back online.”

The design separates three responsibilities.

- **Workspace.** Maps teams, connected tools and business records into a shared ontology. The planned AI gateway lets each team bring its own provider key.
- **Harness.** Directs the AI agent as it builds and operates each app. Controls tool access, checks spending and enforces the stopping rule.
- **Runtime.** Gives each app an isolated sandbox and releases its resources when the job ends.

## What runs today

This repository contains the project site and an interactive browser demo. The reviewer, event check-in and migration tracker use simulated data and illustrative model costs. You can step through each lifecycle and download the sample results. No model, external account or sandbox is connected.

Open `docs/index.html` in a browser to run it locally. No build or API key is required.

The site uses Geist and Geist Mono under the [SIL Open Font License](docs/fonts/OFL.txt).

## Design assets

The concept shows example tools using the marks from [GitHub](https://brand.github.com/foundations/logo), [Linear](https://linear.app/brand), [Google Sheets](https://www.gstatic.com/images/branding/product/2x/sheets_2020q4_48dp.png) and [Fireworks AI](https://fireworks.ai/icon.svg). These marks belong to their respective owners. The demo does not connect to those services.

Interface icons come from [Lucide](https://github.com/lucide-icons/lucide). License notices are included in the stylesheet.
