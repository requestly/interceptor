import React, { useEffect, useMemo, useRef, useState } from "react";
import CodeMirror, { EditorSelection, EditorView, ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  openSearchPanel,
  search,
  SearchQuery,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import { vscodeDark } from "@uiw/codemirror-theme-vscode";
import { Icon } from "../icons";
import { BodyView, formatBody, MATCH_CAP } from "../../detailsModel";
import DetailsSection from "./DetailsSection";
import BodySearchBar from "./BodySearchBar";

// Match highlighting in @codemirror/search draws only while its panel is open; the visible search
// row is ours, so the panel itself is an empty element.
const hiddenSearchPanel = search({
  createPanel: () => {
    const dom = document.createElement("div");
    dom.className = "gp-cm-search-anchor";
    return { dom, top: true };
  },
});

const LANGUAGES = { json: [json()], html: [html()], text: [] as never[] };

const SEARCH_DEBOUNCE_MS = 150;
const COPIED_MS = 1500;

const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
};

const countMatches = (editor: EditorView, query: SearchQuery, to?: number): number => {
  const cursor = query.getCursor(editor.state, 0, to);
  let count = 0;
  while (count <= MATCH_CAP && !cursor.next().done) count += 1;
  return count;
};

interface BodyViewerProps {
  label: string;
  view: BodyView;
  fallback?: React.ReactNode;
}

const BodyViewer: React.FC<BodyViewerProps> = ({ label, view, fallback }) => {
  const raw = view.kind === "text" ? view.raw : "";
  const formatted = useMemo(() => (view.kind === "text" ? formatBody(view.raw, view.mimeType) : null), [view]);
  const editorRef = useRef<ReactCodeMirrorRef>(null);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(0);
  const [editorView, setEditorView] = useState<EditorView | null>(null);
  const [copied, setCopied] = useState(false);

  const extensions = useMemo(
    () => [EditorView.lineWrapping, hiddenSearchPanel, ...LANGUAGES[formatted?.language ?? "text"]],
    [formatted?.language]
  );

  useEffect(() => {
    const timer = setTimeout(() => setApplied(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const searchQuery = useMemo(() => new SearchQuery({ search: applied, caseSensitive: false, literal: true }), [
    applied,
  ]);

  const currentIndexAt = (editor: EditorView): number =>
    countMatches(editor, searchQuery, editor.state.selection.main.from) + 1;

  useEffect(() => {
    const editor = editorRef.current?.view;
    if (!editor) return;
    // Opening a closed panel seeds the query from the selection, so open it first and then set ours.
    if (applied && !searchPanelOpen(editor.state)) openSearchPanel(editor);
    editor.dispatch({
      effects: setSearchQuery.of(searchQuery),
      ...(applied ? { selection: EditorSelection.cursor(0) } : {}),
    });
    if (!applied) {
      setCurrent(0);
      setTotal(0);
      return;
    }
    setTotal(countMatches(editor, searchQuery));
    setCurrent(findNext(editor) ? currentIndexAt(editor) : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, formatted, editorView]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const step = (forward: boolean) => {
    const editor = editorRef.current?.view;
    if (!editor || !total) return;
    if (forward) findNext(editor);
    else findPrevious(editor);
    setCurrent(currentIndexAt(editor));
  };

  const closeSearch = () => {
    setSearching(false);
    setQuery("");
    setApplied("");
    const editor = editorRef.current?.view;
    if (editor) closeSearchPanel(editor);
  };

  const actions =
    view.kind === "text" ? (
      <>
        <button
          type="button"
          className={`gp-icon-btn ${searching ? "gp-icon-btn--on" : ""}`}
          aria-label="Search in body"
          aria-pressed={searching}
          onClick={() => (searching ? closeSearch() : setSearching(true))}
        >
          <Icon name="search" size={14} />
        </button>
        <button
          type="button"
          className="gp-icon-btn"
          aria-label={copied ? "Copied" : "Copy body"}
          onClick={() => copyText(raw).then(setCopied)}
        >
          <Icon name={copied ? "check" : "copy"} size={14} />
        </button>
      </>
    ) : undefined;

  return (
    <DetailsSection label={label} actions={actions}>
      {view.kind === "message" ? (
        fallback ?? <div className="gp-dempty">{view.message}</div>
      ) : (
        <>
          {searching && (
            <BodySearchBar
              query={query}
              current={current}
              total={total}
              onQueryChange={setQuery}
              onNext={() => step(true)}
              onPrevious={() => step(false)}
              onClose={closeSearch}
            />
          )}
          {formatted.notice && <div className="gp-body-notice">{formatted.notice}</div>}
          <div className="gp-body-box">
            <CodeMirror
              ref={editorRef}
              value={formatted.display}
              theme={vscodeDark}
              basicSetup={false}
              editable={false}
              readOnly
              extensions={extensions}
              onCreateEditor={setEditorView}
            />
          </div>
        </>
      )}
    </DetailsSection>
  );
};

export default BodyViewer;
