import React, { useId, useMemo } from "react";
import { chainItemDetails, DetailsEntry, NO_REQUEST_COOKIES, NO_RESPONSE_COOKIES } from "../../detailsModel";
import DetailsTabs, { DetailsTab } from "./DetailsTabs";
import DetailsSection from "./DetailsSection";
import HeadersTable, { NameValueTable } from "./HeadersTable";
import CookiesTable from "./CookiesTable";
import BodyViewer from "./BodyViewer";
import RedirectLink from "./RedirectLink";

interface RequestDetailsProps {
  entry: DetailsEntry;
  index: number;
  tab: DetailsTab;
  onTabChange: (tab: DetailsTab) => void;
  onOpenIndex: (index: number) => void;
}

const RequestDetails: React.FC<RequestDetailsProps> = ({ entry, index, tab, onTabChange, onOpenIndex }) => {
  const item = useMemo(() => chainItemDetails(entry, index), [entry, index]);
  const panelId = useId();
  const { request, response } = item;

  return (
    <div className="gp-details">
      <DetailsTabs tab={tab} status={item.status} failed={item.failed} panelId={panelId} onChange={onTabChange} />
      <div role="tabpanel" id={panelId} className="gp-dpanel">
        {item.truncated && (
          <p className="gp-dnotice">Some redirects are missing: the details were too large to keep them all.</p>
        )}
        {tab === "response" ? (
          <>
            <BodyViewer
              key={`response-${index}`}
              label="Body"
              view={response.body}
              fallback={
                response.redirectsTo ? <RedirectLink target={response.redirectsTo} onOpen={onOpenIndex} /> : undefined
              }
            />
            <DetailsSection label="Headers" count={response.headers.length}>
              <HeadersTable headers={response.headers} />
            </DetailsSection>
            {response.cookies && (
              <DetailsSection label="Cookies" count={response.cookies.length}>
                <CookiesTable cookies={response.cookies} empty={NO_RESPONSE_COOKIES} />
              </DetailsSection>
            )}
          </>
        ) : (
          <>
            <BodyViewer key={`request-${index}`} label="Payload" view={request.body} />
            <DetailsSection label="Query parameters" count={request.query.length}>
              <NameValueTable rows={request.query} empty="No query parameters." />
            </DetailsSection>
            <DetailsSection label="Headers" count={request.headers.length}>
              <HeadersTable headers={request.headers} />
            </DetailsSection>
            {request.cookies && (
              <DetailsSection label="Cookies" count={request.cookies.length}>
                <CookiesTable cookies={request.cookies} empty={NO_REQUEST_COOKIES} />
              </DetailsSection>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default RequestDetails;
