import React, { useState } from "react";
import { NetworkEntry } from "../types";
import { rowLabel } from "../groupedPanelModel";

const METHOD_CLASS: Record<string, string> = {
  GET: "gp-method--get",
  POST: "gp-method--post",
  PUT: "gp-method--put",
  PATCH: "gp-method--put",
  DELETE: "gp-method--delete",
};

export const statusClass = (status: number, failed: boolean): string => {
  if (failed || status === 0 || status >= 500) return "gp-status--error";
  if (status >= 400) return "gp-status--warn";
  if (status >= 300) return "gp-status--redirect";
  return "gp-status--ok";
};

/**
 * Response-details recordings: a click anywhere on the row opens details, except on the checkbox and ⋮.
 * Keyboard users reach the toggle as a button over method, path and status, so no control sits inside it.
 */
export interface RowToggle {
  open: boolean;
  rowKey: string;
  onToggle: () => void;
}

const RowMain: React.FC<{ toggle?: RowToggle; children: React.ReactNode }> = ({ toggle, children }) =>
  toggle ? (
    <button type="button" className="gp-row-toggle" aria-expanded={toggle.open}>
      {children}
    </button>
  ) : (
    <>{children}</>
  );

const stopRowToggle = (e: React.SyntheticEvent) => e.stopPropagation();

interface GroupedRequestRowProps {
  entry: NetworkEntry;
  selection?: { checked: boolean; onChange: () => void; label: string };
  renderMenu?: (onOpenChange: (open: boolean) => void) => React.ReactNode;
  flash?: boolean;
  toggle?: RowToggle;
  status?: number;
}

// One lean line: method, path, status. The checkbox and ⋮ appear on hover or focus.
const GroupedRequestRow: React.FC<GroupedRequestRowProps> = ({
  entry,
  selection,
  renderMenu,
  flash,
  toggle,
  status = entry.response.status,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const { method, url } = entry.request;
  const error = (entry as { _error?: string })._error;
  const label = rowLabel(url, entry._resourceType);

  return (
    <div
      className={[
        "gp-row",
        selection?.checked ? "gp-row--selected" : "",
        flash ? "gp-row--flash" : "",
        menuOpen ? "gp-row--menu-open" : "",
        toggle ? "gp-row--clickable" : "",
        toggle?.open ? "gp-row--open" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-row-key={toggle?.rowKey}
      onClick={toggle?.onToggle}
    >
      <span className="gp-check-slot" onClick={toggle ? stopRowToggle : undefined}>
        {selection && (
          <input
            type="checkbox"
            className="gp-checkbox"
            checked={selection.checked}
            onChange={selection.onChange}
            aria-label={selection.label}
          />
        )}
      </span>
      <RowMain toggle={toggle}>
        <span className={`gp-method ${METHOD_CLASS[method] ?? ""}`}>{method}</span>
        <span className="gp-row-path" title={url}>
          {label}
        </span>
        <span className={`gp-status ${statusClass(status, !!error)}`} title={error || undefined}>
          {error ? "ERR" : status}
        </span>
      </RowMain>
      <span className="gp-action-slot" onClick={toggle ? stopRowToggle : undefined}>
        {renderMenu?.(setMenuOpen)}
      </span>
    </div>
  );
};

/** A redirect hop or final request shown with its entry: no checkbox, no ⋮. */
export const ChainRow: React.FC<{
  method: string;
  url: string;
  status: number;
  resourceType: unknown;
  toggle: RowToggle;
}> = ({ method, url, status, resourceType, toggle }) => (
  <div
    className={["gp-row", "gp-row--chain", "gp-row--clickable", toggle.open ? "gp-row--open" : ""]
      .filter(Boolean)
      .join(" ")}
    data-row-key={toggle.rowKey}
    onClick={toggle.onToggle}
  >
    <span className="gp-check-slot" />
    <RowMain toggle={toggle}>
      <span className={`gp-method ${METHOD_CLASS[method] ?? ""}`}>{method}</span>
      <span className="gp-row-path" title={url}>
        {rowLabel(url, resourceType)}
      </span>
      <span className={`gp-status ${statusClass(status, false)}`}>{status}</span>
    </RowMain>
    <span className="gp-action-slot" />
  </div>
);

export default GroupedRequestRow;
