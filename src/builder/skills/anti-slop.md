# AI-UI tells to avoid

These read as machine-made. Do not use them:

- Gradient text (bg-clip-text with text-transparent) or gradient backgrounds (bg-gradient-to-*). Use one solid accent and neutral surfaces.
- An icon in a rounded tile beside every heading or on every card. Icons belong on actions and in nav.
- A three-card feature grid on a home or landing screen. Show the real work: the list, the form, the numbers.
- A hero metric block: a huge number (text-4xl and up) with a small label, repeated across the top. Use 2 to 4 compact StatCards with a period and unit, then the list or chart.
- Side-stripe callouts (border-l-4 with a tinted background). Use one quiet muted note or a proper empty state.
- Purple and indigo gradients, glassmorphism (backdrop-blur on cards), neon glows, heavy shadows (shadow-xl, shadow-2xl) on cards, rounded-3xl on everything.
- Emoji as icons or decoration, sparkle icons on ordinary buttons.
- Decorative copy: Welcome to your dashboard, Supercharge your workflow, Seamlessly manage, Unlock insights. Say what the screen holds.
- Fake or filler data: invented names, sample rows mixed with real rows, numbers with no source, lorem ipsum, charts not computed from the data.
- Dead controls: a button that only shows a toast, a filter that does not filter, a search that does nothing. Every control does what its words say or is not there.
- Skeletons that do not match the final layout; a whole-page spinner for one loading section.

Instead: one clear hierarchy, real records, plain labels, quiet borders, tight spacing, motion only where a value changes. If a section has nothing real yet, show a designed empty state with the action that fills it.
