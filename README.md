# Untl

[Try the interactive demo](https://wicolian.github.io/untl/)

Untl is a proposed AI harness and runtime for temporary apps. Give the agent a job and a stopping rule, like “review pull requests until our usual reviewer comes back online.”

The design separates three responsibilities.

- **AI agent.** Builds the app, checks its work and collects the outputs.
- **Harness.** Limits which tools the agent can use, records progress and enforces the stopping rule.
- **Runtime.** Gives each app an isolated sandbox and releases its resources when the job ends.

## What runs today

This repository contains the project site and an interactive browser demo. The reviewer, event check-in and migration tracker use simulated data. You can step through each lifecycle and download the sample results. No model, external account or sandbox is connected.

Open `docs/index.html` in a browser to run it locally. No build or API key is required.

The site uses Geist and Geist Mono under the [SIL Open Font License](docs/fonts/OFL.txt).
