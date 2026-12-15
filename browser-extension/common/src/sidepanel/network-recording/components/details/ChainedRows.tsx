import React from "react";
import { chainRows, DetailsEntry, rowKey } from "../../detailsModel";
import { ChainRow, RowToggle } from "../GroupedRequestRow";
import RequestDetails from "./RequestDetails";
import { DetailsTab } from "./DetailsTabs";

interface ChainedRowsProps {
  entry: DetailsEntry;
  requestId: string;
  openKey: string | null;
  tab: DetailsTab;
  onTabChange: (tab: DetailsTab) => void;
  onOpenKeyChange: (key: string | null) => void;
  renderEntryRow: (toggle: RowToggle, status: number) => React.ReactNode;
}

const scrollRowIntoView = (key: string) =>
  requestAnimationFrame(() =>
    document.querySelector(`[data-row-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" })
  );

/** An entry's rows in a response-details recording: its chain, with the open row's details under it. */
const ChainedRows: React.FC<ChainedRowsProps> = ({
  entry,
  requestId,
  openKey,
  tab,
  onTabChange,
  onOpenKeyChange,
  renderEntryRow,
}) => (
  <>
    {chainRows(entry).map((row) => {
      const key = rowKey(requestId, row.index);
      const open = openKey === key;
      const toggle: RowToggle = { open, rowKey: key, onToggle: () => onOpenKeyChange(open ? null : key) };
      return (
        <React.Fragment key={key}>
          {row.isEntryRow ? (
            renderEntryRow(toggle, row.status)
          ) : (
            <ChainRow
              method={row.method}
              url={row.url}
              status={row.status}
              resourceType={entry._resourceType}
              toggle={toggle}
            />
          )}
          {open && (
            <RequestDetails
              entry={entry}
              index={row.index}
              tab={tab}
              onTabChange={onTabChange}
              onOpenIndex={(index) => {
                const next = rowKey(requestId, index);
                onOpenKeyChange(next);
                scrollRowIntoView(next);
              }}
            />
          )}
        </React.Fragment>
      );
    })}
  </>
);

export default ChainedRows;
