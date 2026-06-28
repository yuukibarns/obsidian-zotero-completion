export type ZoteroItemType = "pdf" | "annotation";

export interface CompletionItem {
  type: ZoteroItemType;
  citation: string;
  attachmentKey: string;
  pdfName?: string;
  comment?: string;
  text?: string;
  page?: string;
}

export interface Candidate {
  item: CompletionItem;
  label: string;
  detail: string;
}

export interface ZoteroData {
  key?: string;
  itemType?: string;
  creators?: ZoteroCreator[];
  date?: string | number;
  filename?: string;
  title?: string;
  parentItem?: string;
  contentType?: string;
  annotationText?: string;
  annotationComment?: string;
  annotationPageLabel?: string | number;
}

export interface ZoteroItem {
  key?: string;
  data?: ZoteroData;
}

interface ZoteroCreator {
  creatorType?: string;
  lastName?: string;
  name?: string;
}

function itemKey(item: ZoteroItem): string {
  return item.data?.key ?? item.key ?? "";
}

function creatorName(creator: ZoteroCreator): string {
  return creator.lastName ?? creator.name ?? "";
}

export function formatCreators(creators: ZoteroCreator[] = []): string {
  const authors = creators.filter((creator) => creator.creatorType === "author");
  const names = (authors.length > 0 ? authors : creators)
    .map(creatorName)
    .filter((name) => name.length > 0);

  if (names.length === 0) return "Unknown";
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names[0]} et al.`;
}

export function formatYear(date: string | number | undefined): string {
  const match = String(date ?? "").match(/\d{4}/);
  return match?.[0] ?? "";
}

export function normalizeItems(
  topItems: ZoteroItem[],
  attachmentItems: ZoteroItem[],
  annotationItems: ZoteroItem[]
): CompletionItem[] {
  const citations = new Map<string, string>();
  for (const item of topItems) {
    const key = itemKey(item);
    if (!key) continue;
    const author = formatCreators(item.data?.creators);
    const year = formatYear(item.data?.date);
    citations.set(key, year ? `${author}, ${year}` : author);
  }

  const attachmentCitations = new Map<string, string>();
  const pdfs: CompletionItem[] = [];
  for (const item of attachmentItems) {
    const data = item.data ?? {};
    const key = itemKey(item);
    const filename = data.filename ?? data.title ?? "";
    const isPdf = filename.toLowerCase().endsWith(".pdf") || data.contentType === "application/pdf";
    if (!key || !isPdf) continue;

    const citation = citations.get(data.parentItem ?? "") ?? "Unknown Citation";
    attachmentCitations.set(key, citation);
    pdfs.push({
      type: "pdf",
      citation,
      attachmentKey: key,
      pdfName: filename
    });
  }

  const annotations: CompletionItem[] = [];
  for (const item of annotationItems) {
    const data = item.data ?? {};
    const text = (data.annotationText ?? "").trim();
    const comment = (data.annotationComment ?? "").trim();
    if (!text && !comment) continue;

    const attachmentKey = data.parentItem ?? "";
    annotations.push({
      type: "annotation",
      citation: attachmentCitations.get(attachmentKey) ?? "Unknown Citation",
      attachmentKey,
      comment,
      text,
      page: String(data.annotationPageLabel ?? "")
    });
  }

  return [...pdfs, ...annotations];
}

export function preferredText(item: CompletionItem): string {
  const annotationText = item.comment?.trim() || item.text?.trim();
  if (annotationText) return annotationText;

  if (item.type === "pdf") {
    const citation = item.citation.trim();
    return citation && citation !== "Unknown Citation"
      ? citation
      : item.pdfName?.trim() || "Untitled PDF";
  }

  return "Untitled annotation";
}

function oneLine(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function truncate(value: string, width: number): string {
  const chars = Array.from(value);
  return chars.length <= width ? value : `${chars.slice(0, Math.max(0, width - 1)).join("")}…`;
}

export function buildCandidates(items: CompletionItem[]): Candidate[] {
  return items.map((item, index) => {
    if (item.type === "pdf") {
      return {
        item,
        label: `${preferredText(item)}  #${index + 1}`,
        detail: truncate(item.pdfName ?? "", 40)
      };
    }

    const page = item.page ? `  [p. ${item.page}]` : "";
    return {
      item,
      label: `${truncate(oneLine(preferredText(item)), 40)}${page}  #${index + 1}`,
      detail: item.citation
    };
  });
}

function markdownLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]").replace(/\r?\n/g, " ");
}

export function markdownLink(item: CompletionItem): string {
  const label = markdownLabel(preferredText(item));
  const key = encodeURIComponent(item.attachmentKey);
  const page = item.type === "annotation" && item.page
    ? `?page=${encodeURIComponent(item.page)}`
    : "";
  return `[${label}](zotero://open-pdf/library/items/${key}${page})`;
}
