import React, { useRef } from "react";
import { statusClass } from "../GroupedRequestRow";

export type DetailsTab = "request" | "response";

const TABS: DetailsTab[] = ["request", "response"];

interface DetailsTabsProps {
  tab: DetailsTab;
  status: number;
  failed: boolean;
  panelId: string;
  onChange: (tab: DetailsTab) => void;
}

const DetailsTabs: React.FC<DetailsTabsProps> = ({ tab, status, failed, panelId, onChange }) => {
  const refs = useRef<Record<DetailsTab, HTMLButtonElement | null>>({ request: null, response: null });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = TABS[(TABS.indexOf(tab) + 1) % TABS.length];
    onChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div className="gp-dtabs" role="tablist" aria-label="Request details" onKeyDown={onKeyDown}>
      {TABS.map((id) => (
        <button
          key={id}
          ref={(el) => {
            refs.current[id] = el;
          }}
          type="button"
          role="tab"
          aria-selected={tab === id}
          aria-controls={panelId}
          tabIndex={tab === id ? 0 : -1}
          className={`gp-dtab ${tab === id ? "gp-dtab--active" : ""}`}
          onClick={() => onChange(id)}
        >
          {id === "request" ? (
            "Request"
          ) : (
            <>
              Response <span className={`gp-status ${statusClass(status, failed)}`}>{failed ? "ERR" : status}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
};

export default DetailsTabs;
