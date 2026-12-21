import React from "react";
import { Icon } from "../icons";
import { matchLabel } from "../../detailsModel";

interface BodySearchBarProps {
  query: string;
  current: number;
  total: number;
  onQueryChange: (query: string) => void;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}

const BodySearchBar: React.FC<BodySearchBarProps> = ({
  query,
  current,
  total,
  onQueryChange,
  onNext,
  onPrevious,
  onClose,
}) => (
  <div className="gp-bsearch">
    <input
      type="text"
      className="gp-bsearch-input"
      aria-label="Search in body"
      placeholder="Search in body"
      autoFocus
      value={query}
      onChange={(e) => onQueryChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (e.shiftKey) onPrevious();
          else onNext();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    />
    {query && (
      <span className="gp-bsearch-count" aria-live="polite">
        {matchLabel(current, total)}
      </span>
    )}
    <button type="button" className="gp-icon-btn" aria-label="Previous match" disabled={!total} onClick={onPrevious}>
      <Icon name="chevronUp" size={14} />
    </button>
    <button type="button" className="gp-icon-btn" aria-label="Next match" disabled={!total} onClick={onNext}>
      <Icon name="chevronDown" size={14} />
    </button>
    <button type="button" className="gp-icon-btn" aria-label="Close search" onClick={onClose}>
      <Icon name="close" size={14} />
    </button>
  </div>
);

export default BodySearchBar;
