import {
  App,
  Editor,
  FuzzySuggestModal,
  FuzzyMatch,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting
} from "obsidian";
import * as http from "http";
import {
  buildCandidates,
  Candidate,
  CompletionItem,
  markdownLink,
  normalizeItems,
  ZoteroItem
} from "./zotero";

interface ZoteroCompletionSettings {
  apiBaseUrl: string;
  itemLimit: number;
}

interface StoredData {
  settings?: Partial<ZoteroCompletionSettings>;
  cache?: CompletionItem[];
  cacheTime?: string;
}

const DEFAULT_SETTINGS: ZoteroCompletionSettings = {
  apiBaseUrl: "http://127.0.0.1:23119/api",
  itemLimit: 10000
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function getLocalJson(urlString: string): Promise<unknown> {
  const url = new URL(urlString);
  if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error("Zotero API URL must use HTTP on localhost or a loopback address");
  }

  return new Promise((resolve, reject) => {
    const request = http.get(url, {
      headers: {
        "Zotero-API-Version": "3",
        "Accept": "application/json"
      }
    }, (response) => {
      const chunks: string[] = [];
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => chunks.push(chunk));
      response.on("end", () => {
        const body = chunks.join("");
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          reject(new Error(`Zotero API returned HTTP ${status}${body ? `: ${body.slice(0, 200)}` : ""}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(new Error(`Zotero returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`));
        }
      });
    });

    request.setTimeout(10_000, () => {
      request.destroy(new Error("Zotero API request timed out after 10 seconds"));
    });
    request.on("error", reject);
  });
}

class ZoteroSuggestModal extends FuzzySuggestModal<Candidate> {
  constructor(app: App, private candidates: Candidate[], private editor: Editor) {
    super(app);
    this.setPlaceholder("Search Zotero annotations and PDFs…");
    this.setInstructions([
      { command: "↑↓", purpose: "navigate" },
      { command: "↵", purpose: "insert link" },
      { command: "esc", purpose: "close" }
    ]);
  }

  getItems(): Candidate[] {
    return this.candidates;
  }

  getItemText(candidate: Candidate): string {
    return `${candidate.label} ${candidate.detail}`;
  }

  renderSuggestion(match: FuzzyMatch<Candidate>, element: HTMLElement): void {
    element.createEl("div", { text: match.item.label, cls: "zotero-completion-title" });
    if (match.item.detail) {
      element.createEl("small", { text: match.item.detail, cls: "zotero-completion-detail" });
    }
  }

  onChooseItem(candidate: Candidate): void {
    this.editor.replaceSelection(markdownLink(candidate.item));
  }
}

export default class ZoteroCompletionPlugin extends Plugin {
  settings: ZoteroCompletionSettings = DEFAULT_SETTINGS;
  private cache: CompletionItem[] = [];
  private cacheTime?: string;

  async onload(): Promise<void> {
    await this.loadPluginData();

    this.addCommand({
      id: "insert-zotero-annotation-or-pdf",
      name: "Insert annotation or PDF link",
      editorCallback: async (editor) => {
        await this.openCompletion(editor);
      }
    });

    this.addCommand({
      id: "refresh-zotero-cache",
      name: "Refresh annotation and PDF cache",
      callback: async () => {
        try {
          const { pdfCount, annotationCount } = await this.refreshCache();
          new Notice(`Loaded ${pdfCount} PDFs and ${annotationCount} Zotero annotations.`);
        } catch (error) {
          this.showError(error);
        }
      }
    });

    this.addCommand({
      id: "clear-zotero-cache",
      name: "Clear annotation and PDF cache",
      callback: async () => {
        this.cache = [];
        this.cacheTime = undefined;
        await this.savePluginData();
        new Notice("Cleared Zotero annotation cache.");
      }
    });

    this.addSettingTab(new ZoteroCompletionSettingTab(this.app, this));
  }

  private async openCompletion(editor: Editor): Promise<void> {
    try {
      if (this.cache.length === 0) await this.refreshCache();
      const candidates = buildCandidates(this.cache);
      if (candidates.length === 0) {
        new Notice("No Zotero PDF attachments or annotations were found.");
        return;
      }
      new ZoteroSuggestModal(this.app, candidates, editor).open();
    } catch (error) {
      this.showError(error);
    }
  }

  async refreshCache(): Promise<{ pdfCount: number; annotationCount: number }> {
    // Zotero's local HTTP server can drop connections when several large
    // library queries arrive together. Fetch each collection sequentially;
    // fetchItems also paginates so no single response becomes excessive.
    const annotations = await this.fetchItems("items", "annotation");
    const attachments = await this.fetchItems("items", "attachment");
    const topItems = await this.fetchItems("items/top");

    this.cache = normalizeItems(topItems, attachments, annotations);
    this.cacheTime = new Date().toISOString();
    await this.savePluginData();

    return {
      pdfCount: this.cache.filter((item) => item.type === "pdf").length,
      annotationCount: this.cache.filter((item) => item.type === "annotation").length
    };
  }

  private async fetchItems(path: string, itemType?: string): Promise<ZoteroItem[]> {
    const base = this.settings.apiBaseUrl.replace(/\/$/, "");
    const items: ZoteroItem[] = [];
    const pageSize = Math.min(250, this.settings.itemLimit);

    while (items.length < this.settings.itemLimit) {
      const limit = Math.min(pageSize, this.settings.itemLimit - items.length);
      const params = new URLSearchParams({
        limit: String(limit),
        start: String(items.length),
        sort: "dateModified",
        direction: "desc"
      });
      if (itemType) params.set("itemType", itemType);

      const json = await getLocalJson(`${base}/users/0/${path}?${params.toString()}`);
      if (!Array.isArray(json)) {
        throw new Error("Zotero returned an invalid response");
      }

      const page = json as ZoteroItem[];
      items.push(...page);
      if (page.length < limit) break;
    }

    return items;
  }

  private showError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    new Notice(`Could not contact Zotero: ${message}. Is Zotero Desktop running?`, 8000);
  }

  private async loadPluginData(): Promise<void> {
    const data = (await this.loadData()) as StoredData | null;
    this.settings = { ...DEFAULT_SETTINGS, ...data?.settings };
    this.cache = Array.isArray(data?.cache) ? data.cache : [];
    this.cacheTime = data?.cacheTime;
  }

  async savePluginData(): Promise<void> {
    await this.saveData({
      settings: this.settings,
      cache: this.cache,
      cacheTime: this.cacheTime
    } satisfies StoredData);
  }
}

class ZoteroCompletionSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: ZoteroCompletionPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Zotero API URL")
      .setDesc("Base URL for Zotero's local HTTP API.")
      .addText((text) => text
        .setPlaceholder(DEFAULT_SETTINGS.apiBaseUrl)
        .setValue(this.plugin.settings.apiBaseUrl)
        .onChange(async (value) => {
          this.plugin.settings.apiBaseUrl = value.trim() || DEFAULT_SETTINGS.apiBaseUrl;
          await this.plugin.savePluginData();
        }));

    new Setting(containerEl)
      .setName("Item limit")
      .setDesc("Maximum number of recently modified items to request for each Zotero item type.")
      .addText((text) => text
        .setValue(String(this.plugin.settings.itemLimit))
        .onChange(async (value) => {
          const parsed = Number.parseInt(value, 10);
          if (Number.isInteger(parsed) && parsed > 0) {
            this.plugin.settings.itemLimit = parsed;
            await this.plugin.savePluginData();
          }
        }));

    new Setting(containerEl)
      .setName("Refresh cache")
      .setDesc("Fetch current PDF attachments, annotations, and citation metadata from Zotero.")
      .addButton((button) => button
        .setButtonText("Refresh")
        .onClick(async () => {
          button.setDisabled(true);
          try {
            const counts = await this.plugin.refreshCache();
            new Notice(`Loaded ${counts.pdfCount} PDFs and ${counts.annotationCount} Zotero annotations.`);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            new Notice(`Could not refresh Zotero cache: ${message}`, 8000);
          } finally {
            button.setDisabled(false);
          }
        }));
  }
}
