# Third-party code in the app template

Files vendored into `sandbox/template/src/components/` (locked for the builder). Each keeps its licence header.
Add more with `node sandbox/scripts/add-component.mjs`, which appends a line here.

| Code | Where | Licence | Copyright |
| --- | --- | --- | --- |
| shadcn/ui (new-york, neutral) | `src/components/ui/*.tsx` | MIT | (c) 2023 shadcn |
| Hairline UI free registry components: number-roll, text-morph, pace, share-bar, compare-bars, dot-meter | `src/kit/hairline/*.tsx` | MIT (hairlineui.com/license, section 6: everything served from hairlineui.com/r) | (c) 2026 Hairline UI |

npm packages the template installs (licences ship in `node_modules`): radix-ui (MIT), cmdk (MIT), vaul (MIT),
react-day-picker (MIT), date-fns (MIT), input-otp (MIT), sonner (MIT), lucide-react (ISC), class-variance-authority
(Apache-2.0), clsx (MIT), tailwind-merge (MIT), three (MIT, with @types/three for types).

Looked at and left out:
- React Bits: MIT plus Commons Clause, which forbids redistributing the components in a bundle. Not plain MIT.
- Watermelon UI: needs the `motion` package (adds size to every page) and the registry items carry no licence.
- recharts (shadcn chart): adds about 133 KB to a packed page; the kit's own SVG charts (`blocks/charts.tsx`) cost a few KB.
- @react-three/fiber and @react-three/drei: a small scene with them packs to about 470 KB, well over the 300 KB page limit; plain three.js with the kit's Scene3D packs to about 325 to 330 KB.
