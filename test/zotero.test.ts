import assert from "node:assert/strict";
import test from "node:test";
import { buildCandidates, formatCreators, markdownLink, normalizeItems } from "../src/zotero";

test("formats creator lists like the Emacs implementation", () => {
  assert.equal(formatCreators([]), "Unknown");
  assert.equal(formatCreators([{ creatorType: "author", lastName: "Ahrens" }]), "Ahrens");
  assert.equal(formatCreators([
    { creatorType: "author", lastName: "Ahrens" },
    { creatorType: "author", lastName: "Doe" }
  ]), "Ahrens & Doe");
});

test("normalizes PDFs and links annotations to their citation", () => {
  const items = normalizeItems(
    [{ key: "PARENT", data: { creators: [{ creatorType: "author", lastName: "Doe" }], date: "2024" } }],
    [{ key: "PDF", data: { parentItem: "PARENT", filename: "paper.pdf", contentType: "application/pdf" } }],
    [{ key: "ANN", data: { parentItem: "PDF", annotationText: "Highlighted text", annotationPageLabel: "12" } }]
  );

  assert.deepEqual(items[0], {
    type: "pdf", citation: "Doe, 2024", attachmentKey: "PDF", pdfName: "paper.pdf"
  });
  assert.equal(items[1].citation, "Doe, 2024");
  assert.equal(markdownLink(items[1]), "[Highlighted text](zotero://open-pdf/library/items/PDF?page=12)");
});

test("uses comments as annotation labels and escapes Markdown brackets", () => {
  const item = {
    type: "annotation" as const,
    citation: "Doe, 2024",
    attachmentKey: "PDF",
    comment: "My [note]",
    text: "Highlight",
    page: ""
  };
  assert.equal(buildCandidates([item])[0].label, "My [note]  #1");
  assert.equal(markdownLink(item), "[My \\[note\\]](zotero://open-pdf/library/items/PDF)");
});

test("uses annotation text when the comment and citation are unavailable", () => {
  const item = {
    type: "annotation" as const,
    citation: "Unknown Citation",
    attachmentKey: "PDF",
    comment: "",
    text: "Highlighted annotation content",
    page: "4"
  };

  assert.equal(buildCandidates([item])[0].label, "Highlighted annotation content  [p. 4]  #1");
  assert.equal(
    markdownLink(item),
    "[Highlighted annotation content](zotero://open-pdf/library/items/PDF?page=4)"
  );
});

test("uses the PDF filename instead of an unknown citation placeholder", () => {
  const item = {
    type: "pdf" as const,
    citation: "Unknown Citation",
    attachmentKey: "PDF",
    pdfName: "paper.pdf"
  };

  assert.equal(markdownLink(item), "[paper.pdf](zotero://open-pdf/library/items/PDF)");
});
