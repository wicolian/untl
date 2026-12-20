"use client";

import { useState } from "react";
import { ArrowRight, Check, Code, Key, Log, Mark, Rows } from "../icons";

export const steps = [
  {
    id: "map",
    title: "Business map",
    detail: "Link people to records",
    copy: "Connect your data. Map who owns each request and how it moves through approval.",
  },
  {
    id: "build",
    title: "App builder",
    detail: "Build on your map",
    copy: "Describe the app you need. Fireworks Nexus builds it on your map in seconds.",
  },
  {
    id: "write",
    title: "Write back",
    detail: "Update shared records",
    copy: "Try approving Mira’s request. The app writes your decision back to the map.",
  },
  { id: "ship", title: "Publishing", detail: "Share an app or take the code" },
];

function MapScene({ approved }: { approved: boolean }) {
  return (
    <div className="map-scene scene">
      <svg viewBox="0 0 300 200" preserveAspectRatio="none" aria-hidden="true">
        <path d="M150 55V89Q150 108 131 108H83Q64 108 64 127V165 M150 80V89Q150 108 169 108H217Q236 108 236 127V165" />
        <circle cx="150" cy="108" r="4" />
      </svg>
      <div className="record surface">
        <Rows /> Requests <span key={String(approved)}>{approved ? "Approved" : "Pending"}</span>
      </div>
      <div className="node surface">
        <Key />
        Owners
      </div>
      <div className="node surface">
        <Log />
        Decisions
      </div>
    </div>
  );
}

function BuildScene({ approved }: { approved: boolean }) {
  return (
    <div className="build-scene scene">
      <span className="prompt">Build a request queue</span>
      <div className="queue surface">
        <strong>
          <Mark className="size-4 text-mark" />
          Access requests
        </strong>
        <div>
          Mira Patel <span key={String(approved)}>{approved ? "Approved" : "Pending"}</span>
        </div>
        <div>
          Jon Bell <span>Approved</span>
        </div>
      </div>
    </div>
  );
}

function Decision({ approved, toggle }: { approved: boolean; toggle?: () => void }) {
  return (
    <div className="scene decision">
      <div className="surface">
        <div className="flex items-center gap-3">
          <span className="initials">MP</span>
          <div>
            <strong>Mira Patel</strong>
            <p>Request for report access</p>
          </div>
        </div>
        <div className="decision-foot">
          <span role="status">
            {approved ? (
              <>
                <Check /> Map updated
              </>
            ) : (
              "Needs approval"
            )}
          </span>
          {toggle && (
            <button type="button" onClick={toggle}>
              {approved ? "Reset example" : "Approve"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function CodeScene() {
  return (
    <div className="scene code-scene">
      <div className="surface">
        <strong>
          <Code /> untl.json <span>+1</span>
        </strong>
        <code>
          {'"actions": ['}
          <span>+ {'{ "name": "approve" }'}</span>]
        </code>
      </div>
    </div>
  );
}

export function Preview({ index }: { index: number }) {
  return [
    <MapScene key="map" approved={false} />,
    <BuildScene key="build" approved={false} />,
    <Decision key="write" approved />,
    <CodeScene key="ship" />,
  ][index];
}

export function Story() {
  const [approved, setApproved] = useState(false);
  const scenes = [
    <MapScene key="map" approved={approved} />,
    <BuildScene key="build" approved={approved} />,
    <Decision key="write" approved={approved} toggle={() => setApproved(!approved)} />,
  ];
  return (
    <section id="how" aria-labelledby="how-heading">
      <h2 id="how-heading" className="rule">
        How it works
      </h2>
      <div className="story-grid">
        {scenes.map((scene, i) => (
          <article className="story-card" id={steps[i].id} key={steps[i].id}>
            <h3>
              {steps[i].title}
              <span className="eyebrow">0{i + 1}</span>
            </h3>
            <p>{steps[i].copy}</p>
            {scene}
          </article>
        ))}
      </div>
      <article className="story-card ship" id="ship">
        <div>
          <h3>
            Ship the app<span className="eyebrow">04</span>
          </h3>
          <p>
            Publish on your subdomain or embed it in your product. Set an end date and the app closes on its
            own.
          </p>
          <p>Keep the code. Download a zip or push each version to GitHub.</p>
          <a href="/docs/leaving-untl/" className="text-link">
            What you can export <ArrowRight />
          </a>
        </div>
        <CodeScene />
      </article>
    </section>
  );
}
