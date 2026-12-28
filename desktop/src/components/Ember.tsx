import { memo, useId, type CSSProperties } from "react";
import type { AgentStatus } from "../api/types";
import { hueName } from "../lib/agents";
import { EMBER_SHAPES, emberTraits } from "../lib/ember";
import "./Ember.css";

interface EmberProps {
  seed: string;
  hue: number | null | undefined;
  /** What the agent is doing. Left out, the face rests and never moves, as in a menu or an old message. */
  state?: AgentStatus["state"] | null;
}

/** An agent's face. The glow and the eyes show its state; Ember.css has the poses and the motion. */
export const Ember = memo(function Ember({ seed, hue, state }: EmberProps) {
  const id = useId().replace(/\W/g, "");
  const { shape, eye, gap, y, flipped, beat } = emberTraits(seed);
  const path = EMBER_SHAPES[shape];
  const mirror = flipped ? "matrix(-1 0 0 1 64 0)" : undefined;
  const style = { "--glow": `var(--glow-${hueName(hue)})`, "--beat": `-${beat}s` } as CSSProperties;
  return (
    <svg className={`ember${state ? ` ember--live ember--${state}` : ""}`} viewBox="0 0 64 64" style={style} aria-hidden="true">
      <defs>
        <clipPath id={`${id}c`}><path d={path} transform={mirror} /></clipPath>
        <linearGradient id={`${id}b`} x2="0" y2="1"><stop className="ember-coal-top" /><stop offset="1" className="ember-coal-base" /></linearGradient>
        <radialGradient id={`${id}g`} cx=".5" cy="1.02" r=".85">
          <stop className="ember-glow" /><stop offset=".55" className="ember-glow" stopOpacity=".3" /><stop offset="1" className="ember-glow" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}h`}><stop className="ember-glow" stopOpacity=".5" /><stop offset="1" className="ember-glow" stopOpacity="0" /></radialGradient>
      </defs>
      <g className="ember-body">
        <path d={path} transform={mirror} fill={`url(#${id}b)`} />
        <g clipPath={`url(#${id}c)`}>
          <rect className="ember-heat" width="64" height="64" fill={`url(#${id}g)`} />
          <path className="ember-rim" d={path} transform={mirror} />
        </g>
        <g className="ember-look">
          <g className="ember-eyes">
            {[32 - gap, 32 + gap].map((x, index) => (
              <g className="ember-eye" key={x}>
                <circle className="ember-halo" cx={x} cy={y} r={eye.height * 0.3 + 9} fill={`url(#${id}h)`} />
                <rect className="ember-open" x={x - eye.width / 2} y={y - eye.height / 2} width={eye.width} height={eye.height} rx={eye.radius} />
                <path className="ember-shut" d={index ? `M${x - 5.4} ${y - 0.1}L${x + 5.4} ${y + 2.1}` : `M${x - 5.4} ${y + 2.1}L${x + 5.4} ${y - 0.1}`} />
                <path className="ember-smile" d={`M${x - 5.4} ${y + 2.5}Q${x} ${y - 7} ${x + 5.4} ${y + 2.5}`} />
              </g>
            ))}
          </g>
        </g>
      </g>
    </svg>
  );
});
