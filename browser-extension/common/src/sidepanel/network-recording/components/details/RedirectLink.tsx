import React, { useId } from "react";
import { pathLabel, RedirectTarget } from "../../detailsModel";

const RedirectLink: React.FC<{ target: RedirectTarget; onOpen: (index: number) => void }> = ({ target, onOpen }) => {
  const tipId = useId();
  return (
    <div className="gp-dempty gp-dempty--redirect">
      No body. Redirects to{" "}
      <span className="gp-redirect">
        <button
          type="button"
          className="gp-redirect-link"
          aria-describedby={tipId}
          onClick={() => onOpen(target.index)}
        >
          {target.method} {pathLabel(target.url)}
        </button>
        <span role="tooltip" id={tipId} className="gp-redirect-tip">
          {target.method} {target.url}
        </span>
      </span>
      .
    </div>
  );
};

export default RedirectLink;
