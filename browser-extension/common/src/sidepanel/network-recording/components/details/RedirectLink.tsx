import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { pathLabel, RedirectTarget } from "../../detailsModel";

const TIP_GAP = 4;
const VIEWPORT_MARGIN = 8;

// The details panel scrolls, so an absolutely positioned tip would be clipped at its edges. The tip
// is fixed to the viewport instead, above the link when it fits and below it otherwise.
const RedirectLink: React.FC<{ target: RedirectTarget; onOpen: (index: number) => void }> = ({ target, onOpen }) => {
  const tipId = useId();
  const tipRef = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);

  const show = (event: React.SyntheticEvent<HTMLButtonElement>) =>
    setAnchor(event.currentTarget.getBoundingClientRect());
  const hide = () => setAnchor(null);

  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip || !anchor) return;
    const { width, height } = tip.getBoundingClientRect();
    const above = anchor.top - TIP_GAP - height;
    tip.style.top = `${above >= VIEWPORT_MARGIN ? above : anchor.bottom + TIP_GAP}px`;
    tip.style.left = `${Math.max(
      VIEWPORT_MARGIN,
      Math.min(anchor.left, window.innerWidth - width - VIEWPORT_MARGIN)
    )}px`;
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return undefined;
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [anchor]);

  if (target.index === undefined) {
    return (
      <div className="gp-dempty">
        No body. Redirects to <span className="gp-redirect-url">{target.url}</span>, which was not kept in these
        details.
      </div>
    );
  }
  const { index } = target;

  return (
    <div className="gp-dempty">
      No body. Redirects to{" "}
      <span className="gp-redirect">
        <button
          type="button"
          className="gp-redirect-link"
          aria-describedby={tipId}
          onClick={() => onOpen(index)}
          onMouseEnter={show}
          onMouseLeave={hide}
          onFocus={show}
          onBlur={hide}
        >
          {[target.method, pathLabel(target.url)].filter(Boolean).join(" ")}
        </button>
        <span
          ref={tipRef}
          role="tooltip"
          id={tipId}
          className={`gp-redirect-tip ${anchor ? "gp-redirect-tip--open" : ""}`}
        >
          {[target.method, target.url].filter(Boolean).join(" ")}
        </span>
      </span>
      .
    </div>
  );
};

export default RedirectLink;
