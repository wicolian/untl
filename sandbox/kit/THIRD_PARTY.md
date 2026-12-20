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

The display and label faces in `src/kit/fonts.css` are offline subsets of the repository's
`docs/fonts/geist.woff2` and `mono.woff2`. Copyright 2026 The Geist Project Authors.
The embedded stylesheet includes the SIL Open Font License 1.1. To reproduce with
FontTools, instantiate the weight axis at 600 and 500 respectively, subset to U+0020-00FF
and U+0020-007E respectively without hinting, and encode the resulting WOFF2 as base64.

See [the template NOTICE](../template/NOTICE) for individual registry URLs and
MIT terms for the additional Hairline UI components, Hairline Icons and free
Crucible effects. The page packer includes the MIT notice in the offline page. The outline glyphs are static JSX. GameHUD and
useCanvasPalette are local compositions.
