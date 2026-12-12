import {
  GATE_QUERY_FLAG,
  GATE_READY_MESSAGE,
  GATE_UNLOCKED_AT_KEY,
  isDistractionSite,
  readUnlockedAt,
  unlockedUntil,
} from '../shared/distraction-gate.js';
import type { Settings } from '../shared/settings.js';

const FLASHCARDS_PAGE = 'src/flashcards/flashcards.html';

const OVERLAY_STYLE: Readonly<Record<string, string>> = {
  position: 'fixed',
  inset: '0',
  width: '100vw',
  height: '100vh',
  margin: '0',
  padding: '0',
  border: '0',
  'z-index': '2147483647',
  background: 'Canvas',
  'color-scheme': 'light dark',
  // Invisible, but already taking every click, until the frame has cards.
  opacity: '0',
};

/**
 * Lays the flashcards page over a listed site until a session is finished.
 * The page itself is framed, so the review is the extension's own and the
 * site's scripts cannot reach into it; the session's end is heard through the
 * unlock it writes to storage.
 */
export class DistractionGate {
  private readonly document: Document;
  private readonly hostname: string;
  private sites: readonly string[] = [];
  private unlockMinutes = 0;
  private settingsRead = false;
  private unlockedAt: number | undefined;
  private unlockRead = false;
  private overlay: HTMLIFrameElement | undefined;
  private revealed = false;
  private savedOverflow = '';
  private relockTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(document: Document, hostname = document.location.hostname) {
    this.document = document;
    this.hostname = hostname;
  }

  init(): void {
    const extensionOrigin = chrome.runtime.getURL('').replace(/\/$/, '');
    this.document.defaultView?.addEventListener('message', event => {
      // The site's own scripts can post too; only the framed page is believed.
      if (
        event.data === GATE_READY_MESSAGE &&
        event.origin === extensionOrigin &&
        this.overlay &&
        event.source === this.overlay.contentWindow
      ) {
        this.reveal();
      }
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !(GATE_UNLOCKED_AT_KEY in changes)) return;
      const value: unknown = changes[GATE_UNLOCKED_AT_KEY]?.newValue;
      this.unlockedAt = typeof value === 'number' ? value : undefined;
      this.unlockRead = true;
      this.update();
    });

    void readUnlockedAt()
      .catch(() => undefined)
      .then(unlockedAt => {
        if (this.unlockRead) return;
        this.unlockedAt = unlockedAt;
        this.unlockRead = true;
        this.update();
      });
  }

  applySettings(settings: Pick<Settings, 'distractionSites' | 'distractionUnlockMinutes'>): void {
    this.sites = settings.distractionSites;
    this.unlockMinutes = settings.distractionUnlockMinutes;
    this.settingsRead = true;
    this.update();
  }

  private update(): void {
    clearTimeout(this.relockTimer);
    // Locking before both are read would flash the overlay over an open site.
    if (!this.settingsRead || !this.unlockRead) return;

    if (!isDistractionSite(this.hostname, this.sites)) {
      this.unlock();
      return;
    }

    const remaining = unlockedUntil(this.unlockedAt, this.unlockMinutes) - Date.now();
    if (remaining > 0) {
      this.unlock();
      this.relockTimer = setTimeout(() => this.update(), remaining);
      return;
    }

    this.lock();
  }

  private lock(): void {
    if (this.overlay?.isConnected) return;

    const url = new URL(chrome.runtime.getURL(FLASHCARDS_PAGE));
    url.searchParams.set(GATE_QUERY_FLAG, '1');

    const overlay = this.document.createElement('iframe');
    overlay.src = url.href;
    overlay.title = 'Review before reading';
    for (const [property, value] of Object.entries(OVERLAY_STYLE)) {
      overlay.style.setProperty(property, value, 'important');
    }

    this.document.documentElement.appendChild(overlay);
    overlay.focus();
    this.overlay = overlay;
    this.revealed = false;
  }

  /** The scroll lock waits for this too: dropping the scrollbar shifts the page. */
  private reveal(): void {
    if (!this.overlay || this.revealed) return;
    this.overlay.style.setProperty('opacity', '1', 'important');
    const root = this.document.documentElement;
    this.savedOverflow = root.style.overflow;
    root.style.setProperty('overflow', 'hidden', 'important');
    this.revealed = true;
  }

  private unlock(): void {
    if (!this.overlay) return;
    this.overlay.remove();
    this.overlay = undefined;
    if (this.revealed) this.document.documentElement.style.overflow = this.savedOverflow;
    this.revealed = false;
  }
}
