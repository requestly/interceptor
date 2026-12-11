import React, { useState } from "react";
import { Icon } from "../icons";

interface DetailsSectionProps {
  label: string;
  count?: number;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

const DetailsSection: React.FC<DetailsSectionProps> = ({ label, count, actions, children }) => {
  const [open, setOpen] = useState(true);
  return (
    <section className="gp-dsec">
      <div className="gp-dsec-head">
        <button type="button" className="gp-dsec-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
          <span>{label}</span>
          {count !== undefined && <span className="gp-dsec-count">{count}</span>}
        </button>
        {open && actions && <div className="gp-dsec-actions">{actions}</div>}
      </div>
      {open && <div className="gp-dsec-body">{children}</div>}
    </section>
  );
};

export default DetailsSection;
