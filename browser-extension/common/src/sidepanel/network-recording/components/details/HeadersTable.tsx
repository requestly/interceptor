import React from "react";

interface NameValue {
  name: string;
  value: string;
}

export const NameValueTable: React.FC<{ rows: NameValue[]; empty: string }> = ({ rows, empty }) => {
  if (rows.length === 0) return <div className="gp-dempty">{empty}</div>;
  return (
    <dl className="gp-kv">
      {rows.map((row, index) => (
        <div className="gp-kv-row" key={`${row.name}-${index}`}>
          <dt className="gp-kv-name">{row.name}</dt>
          <dd className="gp-kv-value">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
};

const HeadersTable: React.FC<{ headers: NameValue[] }> = ({ headers }) => (
  <NameValueTable rows={headers} empty="No headers." />
);

export default HeadersTable;
