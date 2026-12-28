import React from "react";
import type { HarCookie } from "../../../../networkRecordingProtocol";
import { NameValueTable } from "./HeadersTable";

const CookiesTable: React.FC<{ cookies: HarCookie[]; empty: string }> = ({ cookies, empty }) => (
  <NameValueTable rows={cookies} empty={empty} />
);

export default CookiesTable;
