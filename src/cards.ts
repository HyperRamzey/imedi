import {
	SCRIPTS,
	SCRIPT_URL,
	getChangelog,
	getImageDimensions,
	isChangelogsLoaded,
	loadChangelog,
	preloadChangelogs,
	type ChangelogEntry,
	type ScriptCategory,
	type ScriptDef,
} from "./data";
import { copyToClipboard } from "./clipboard";
import { areShortcutsEnabled, syncOverlayOpen } from "./chrome";

const COPY_ICON_PATH =
	"M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z";
const CHECK_ICON_PATH = "M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z";
const HISTORY_ICON_PATH =
	"M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z";
const SHARE_ICON_PATH =
	"M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z";
const INFO_ICON_PATH =
	"M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z";

const SVG_NS = "http://www.w3.org/2000/svg";
const COPY_STATE_MS = 1600;
const MODAL_Z_BASE = 1100;
const LUA_TOKEN_RE =
	/("[^"]*"|'[^']*')|(\bloadstring\b|\bHttpGet(?:Async)?\b)|(\bgame\b)|([():,])/g;

type CategoryFilter = "all" | ScriptCategory;

interface CategoryMeta {
	id: CategoryFilter;
	label: string;
}

const CATEGORIES: readonly CategoryMeta[] = [
	{ id: "all", label: "All" },
	{ id: "farming", label: "Farm & Cash" },
	{ id: "trade", label: "Trade" },
	{ id: "pets", label: "Pets & House" },
	{ id: "graphics", label: "FPS & Shaders" },
];

const VALID_CATEGORIES = new Set<string>(CATEGORIES.map((c) => c.id));

/** Short catalogue tags, keyed by script id (shown in the card head row). */
const TAGS: Record<string, string> = {
	"auto-farm": "Auto farm",
	"pet-spawner-visual": "Pet spawner",
	"trade-checker": "Trade check",
	"trade-bypass": "Trade",
	"food-money": "Food money",
	"fps-boost": "FPS boost",
	"axonic-keyless": "Keyless",
	"snowy-hub": "Autofarm",
	"forge-hub": "Full tasks",
	"dp-hub": "House clone",
};

/** Null-safe typed DOM lookup by id. */
function byId<T extends HTMLElement>(
	id: string,
	ctor: { new (): T },
): T | null {
	const el = document.getElementById(id);
	return el instanceof ctor ? el : null;
}

/** Build an <svg><path></svg> icon node (no innerHTML — avoids XSS lint). */
function makeIcon(pathData: string): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("class", "animated-icon");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("fill", "currentColor");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS(SVG_NS, "path");
	path.setAttribute("d", pathData);
	svg.append(path);
	return svg;
}

/** Remove all non-ripple child nodes so active ripple animations survive label updates. */
function clearNonRippleChildren(btn: HTMLButtonElement): void {
	for (const child of [...btn.childNodes]) {
		if (child instanceof HTMLElement && child.classList.contains("ripple")) {
			continue;
		}
		child.remove();
	}
}

/**
 * Update a button's icon + text inside <span class="btn__label"> without
 * wiping active <span class="ripple"> animations.
 */
function setButtonLabel(
	btn: HTMLButtonElement,
	pathData: string,
	label: string,
): void {
	let icon = btn.querySelector<SVGSVGElement>(":scope > svg.animated-icon");
	let labelEl = btn.querySelector<HTMLSpanElement>(":scope > span.btn__label");
	if (!icon || !labelEl) {
		clearNonRippleChildren(btn);
		icon = makeIcon(pathData);
		labelEl = document.createElement("span");
		labelEl.className = "btn__label";
		btn.prepend(icon, labelEl);
	} else {
		const path = icon.querySelector("path");
		if (path) path.setAttribute("d", pathData);
	}
	labelEl.textContent = label;
}

/** Icon-only button: the accessible name lives on the element, not in text. */
function setIconButton(
	btn: HTMLButtonElement,
	pathData: string,
	label: string,
): void {
	let icon = btn.querySelector<SVGSVGElement>(":scope > svg.animated-icon");
	if (!icon) {
		clearNonRippleChildren(btn);
		icon = makeIcon(pathData);
		btn.prepend(icon);
	} else {
		const path = icon.querySelector("path");
		if (path) path.setAttribute("d", pathData);
	}
	btn.setAttribute("aria-label", label);
	btn.title = label;
}

/** Normalize card titles by stripping leading or inline "Adopt Me" prefixes. */
function displayTitle(title: string): string {
	return title
		.replace(/^Adopt Me\s*-\s*/i, "")
		.replace(/\s*-\s*Adopt Me(?:\s+|$)/i, " - ")
		.replace(/\s*-\s*$/, "");
}

/** Normalize hyphens and whitespace for consistent search matching. */
function normalizeSearch(value: string): string {
	return value
		.toLowerCase()
		.replace(/[-–—]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** scripts/foo.webp → scripts/foo-<width>.webp */
function variant(src: string, width: number): string {
	return src.replace(/\.webp$/, `-${width}.webp`);
}

/** scripts/foo.webp → scripts/foo-320.webp (the 320w srcset variant). */
function thumbVariant(src: string): string {
	return variant(src, 320);
}

/** Reset inline bottom-sheet drag state so a modal always opens/closes cleanly. */
function resetSheetDragState(modal: HTMLElement): void {
	modal.style.opacity = "";
	const content = modal.querySelector<HTMLElement>(".modal-content");
	if (content) {
		content.style.transform = "";
		content.classList.remove("sheet-dragging");
	}
}

function triggerCopyHaptic(): void {
	try {
		navigator.vibrate?.(10);
	} catch {
		// Unsupported WebView or permission policy — non-fatal.
	}
}

function setCopyButtonVisual(
	btn: HTMLButtonElement,
	copied: boolean,
	defaultLabel: string,
): void {
	if (btn.classList.contains("btn")) {
		setButtonLabel(
			btn,
			copied ? CHECK_ICON_PATH : COPY_ICON_PATH,
			copied ? "Copied" : defaultLabel,
		);
		return;
	}
	btn.textContent = copied ? "Copied" : defaultLabel;
}

/** Populate a <code> element with safe DOM-node Lua syntax highlighting (zero innerHTML). */
function renderLuaCode(codeEl: HTMLElement, source: string): void {
	const frag = document.createDocumentFragment();
	LUA_TOKEN_RE.lastIndex = 0;
	let lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LUA_TOKEN_RE.exec(source)) !== null) {
		if (match.index > lastIndex) {
			frag.append(
				document.createTextNode(source.slice(lastIndex, match.index)),
			);
		}
		const span = document.createElement("span");
		if (match[1] !== undefined) span.className = "tok-str";
		else if (match[2] !== undefined) span.className = "tok-fn";
		else if (match[3] !== undefined) span.className = "tok-obj";
		else span.className = "tok-p";
		span.textContent = match[0];
		frag.append(span);
		lastIndex = LUA_TOKEN_RE.lastIndex;
	}
	if (lastIndex < source.length) {
		frag.append(document.createTextNode(source.slice(lastIndex)));
	}
	codeEl.replaceChildren(frag);
}

// ---------------------------------------------------------------------------
// Modal plumbing: authoritative stack, tracked rAF/timers, focus origins.
// ---------------------------------------------------------------------------

const modalStack: HTMLElement[] = [];
const focusOrigins: Array<HTMLElement | null> = [];
const openRafs = new WeakMap<HTMLElement, number>();
const hideTimers = new WeakMap<HTMLElement, number>();

// Page title as shipped in index.html — restored when the detail modal closes.
const BASE_TITLE = document.title;

let activeDetailScriptId: string | null = null;
let pendingHistoryBack = false;
let reopenScriptIdAfterBack: string | null = null;

/** Return the topmost currently open modal dialog, or null if none is open. */
export function getTopModal(): HTMLElement | null {
	return modalStack.length > 0 ? modalStack[modalStack.length - 1] : null;
}

/** Keep stacking order (z-index) and lower-modal inertness synced with modalStack. */
function syncModalStackLayers(): void {
	const topIdx = modalStack.length - 1;
	for (let i = 0; i < modalStack.length; i++) {
		const modal = modalStack[i];
		modal.style.zIndex = String(MODAL_Z_BASE + i);
		modal.inert = i !== topIdx;
	}
}

function cancelModalPendingFrames(modal: HTMLElement): void {
	const pendingRaf = openRafs.get(modal);
	if (pendingRaf !== undefined) {
		window.cancelAnimationFrame(pendingRaf);
		openRafs.delete(modal);
	}
	const pendingHide = hideTimers.get(modal);
	if (pendingHide !== undefined) {
		window.clearTimeout(pendingHide);
		hideTimers.delete(modal);
	}
}

/** True when focus can safely return to `el` (connected, visible, non-inert). */
function isUsableOrigin(el: HTMLElement | null): el is HTMLElement {
	if (!el || !el.isConnected) return false;
	if (el.closest("[hidden], [inert]")) return false;
	const parentModal = el.closest<HTMLElement>(".modal-overlay");
	if (parentModal && parentModal.dataset.open !== "1") return false;
	const parentImage = el.closest<HTMLElement>(".image-overlay");
	if (
		parentImage &&
		parentImage.dataset.open !== "1" &&
		!parentImage.classList.contains("active")
	) {
		return false;
	}
	return true;
}

export function showModal(
	modal: HTMLElement,
	explicitOrigin?: HTMLElement | null,
): void {
	cancelModalPendingFrames(modal);

	const existingIdx = modalStack.lastIndexOf(modal);
	if (existingIdx !== -1) {
		const existingOrigin = focusOrigins[existingIdx] ?? null;
		const nextOrigin =
			explicitOrigin !== undefined ? explicitOrigin : existingOrigin;
		modalStack.splice(existingIdx, 1);
		focusOrigins.splice(existingIdx, 1);
		modalStack.push(modal);
		focusOrigins.push(nextOrigin);
	} else {
		const fallbackOrigin =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		const origin =
			explicitOrigin !== undefined ? explicitOrigin : fallbackOrigin;
		modalStack.push(modal);
		focusOrigins.push(origin);
	}

	resetSheetDragState(modal);
	modal.dataset.open = "1";
	modal.hidden = false;
	syncModalStackLayers();
	syncOverlayOpen();

	const rafId = window.requestAnimationFrame(() => {
		openRafs.delete(modal);
		if (modal.dataset.open !== "1") return;
		modal.classList.add("visible");
		syncOverlayOpen();
		if (getTopModal() === modal) {
			modal
				.querySelector<HTMLElement>(".close-modal")
				?.focus({ preventScroll: true });
		}
	});
	openRafs.set(modal, rafId);
}

function removeFromModalStack(modal: HTMLElement): {
	wasTop: boolean;
	origin: HTMLElement | null;
} {
	const idx = modalStack.lastIndexOf(modal);
	if (idx === -1) return { wasTop: false, origin: null };
	const wasTop = idx === modalStack.length - 1;
	const origin = focusOrigins[idx] ?? null;
	modalStack.splice(idx, 1);
	focusOrigins.splice(idx, 1);
	// Transfer parent return-focus origin if closing underneath a stacked dialog.
	if (!wasTop && idx < focusOrigins.length) {
		const childOrigin = focusOrigins[idx];
		if (!childOrigin || modal.contains(childOrigin)) {
			focusOrigins[idx] = origin;
		}
	}
	return { wasTop, origin };
}

function restoreFocusAfterClose(origin: HTMLElement | null): void {
	if (isUsableOrigin(origin)) {
		origin.focus({ preventScroll: true });
		return;
	}
	getTopModal()
		?.querySelector<HTMLElement>(".close-modal")
		?.focus({ preventScroll: true });
}

function scheduleModalHide(modal: HTMLElement): void {
	hideTimers.set(
		modal,
		window.setTimeout(() => {
			hideTimers.delete(modal);
			if (modal.dataset.open !== "1") {
				modal.hidden = true;
				modal.classList.remove("visible");
				modal.style.zIndex = "";
				modal.inert = false;
				resetSheetDragState(modal);
			}
			syncOverlayOpen();
		}, 300),
	);
}

function rewindDetailHistory(): void {
	reopenScriptIdAfterBack = null;
	if (window.history.state?.s && !pendingHistoryBack) {
		pendingHistoryBack = true;
		try {
			window.history.back();
		} catch {
			pendingHistoryBack = false;
			setScriptParam(null);
		}
		return;
	}
	if (!pendingHistoryBack) setScriptParam(null);
}

function closeModalCore(modal: HTMLElement): boolean {
	if (modal.dataset.open !== "1") return false;
	cancelModalPendingFrames(modal);

	modal.removeAttribute("data-open");
	modal.classList.remove("visible");
	modal.inert = true;

	const isDetail = modal.id === "script-detail-modal";
	if (modal.id === "changelog-modal") {
		changelogReqId++;
		clearChangelogLoadingTimer();
	}
	if (isDetail) {
		activeDetailScriptId = null;
		document.title = BASE_TITLE;
	}

	const { wasTop, origin } = removeFromModalStack(modal);
	syncModalStackLayers();
	if (isDetail) {
		// Close any dependent lightbox before un-inerting main and restoring focus.
		window.dispatchEvent(new CustomEvent("xlam:detail-closed"));
	}
	syncOverlayOpen();
	if (wasTop) restoreFocusAfterClose(origin);
	scheduleModalHide(modal);
	return isDetail;
}

export function hideModal(modal: HTMLElement): void {
	const wasDetail = closeModalCore(modal);
	if (wasDetail) rewindDetailHistory();
}

/** Keep ?s=<script-id> in sync with the open detail modal in place. */
function setScriptParam(id: string | null): void {
	try {
		const url = new URL(window.location.href);
		if (id) url.searchParams.set("s", id);
		else url.searchParams.delete("s");
		window.history.replaceState(window.history.state, "", url);
	} catch {
		// URL construction or history rejection — non-fatal; modal still works.
	}
}

/** Push a ?s=<script-id> history entry so Back closes the detail modal. */
function pushScriptParam(id: string): void {
	try {
		const url = new URL(window.location.href);
		url.searchParams.set("s", id);
		window.history.pushState({ s: id }, "", url);
	} catch {
		// URL construction or pushState rejection — non-fatal
	}
}

let announceTimer = 0;

/** Clear and re-inject live-region text so repeated copies always announce. */
function announce(message: string): void {
	const status = document.getElementById("copy-status");
	if (!status) return;
	window.clearTimeout(announceTimer);
	status.textContent = "";
	announceTimer = window.setTimeout(() => {
		announceTimer = 0;
		status.textContent = message;
	}, 20);
}

function openPreviewModal(
	scriptText: string,
	message: string,
	origin?: HTMLElement | null,
): void {
	const modal = byId("script-preview-modal", HTMLElement);
	const display = byId("script-link-display", HTMLPreElement);
	const msg = byId("script-preview-msg", HTMLElement);
	if (!modal || !display || !msg) return;
	display.textContent = scriptText;
	msg.textContent = message;
	showModal(modal, origin);
}

const copyResetTimers = new WeakMap<HTMLButtonElement, number>();
const shareResetTimers = new WeakMap<HTMLButtonElement, number>();
const loadingCopyButtons = new WeakSet<HTMLButtonElement>();
let shareInFlight = false;

function clearButtonTimer(
	map: WeakMap<HTMLButtonElement, number>,
	btn: HTMLButtonElement,
): void {
	const prior = map.get(btn);
	if (prior !== undefined) {
		window.clearTimeout(prior);
		map.delete(btn);
	}
}

/**
 * Copy the loadstring immediately, show a 1.6 s "Copied" state, and fall back
 * to the preview dialog only when the clipboard is denied.
 */
async function copyScript(
	btn: HTMLButtonElement,
	scriptTitle?: string,
): Promise<boolean> {
	clearButtonTimer(copyResetTimers, btn);
	btn.classList.remove("copied");
	if (loadingCopyButtons.has(btn)) return false;
	loadingCopyButtons.add(btn);

	let ok: boolean;
	try {
		ok = await copyToClipboard(SCRIPT_URL);
	} finally {
		loadingCopyButtons.delete(btn);
	}

	if (!ok) {
		announce("Clipboard blocked. Copy the script from the dialog.");
		openPreviewModal(
			SCRIPT_URL,
			"Your script is ready! Clipboard access was blocked — tap the code below to select it, then copy it manually.",
			btn,
		);
		return false;
	}

	// Read button geometry BEFORE mutating DOM classes/text (zero forced reflow).
	const r = btn.getBoundingClientRect();
	triggerCopyHaptic();
	window.dispatchEvent(
		new CustomEvent("xlam:copy-pulse", {
			detail: {
				x: r.left + r.width * 0.5,
				y: r.top + r.height * 0.5,
				source:
					btn.id === "modal-copy-btn" || btn.id === "modal-inline-copy"
						? "modal"
						: "card",
			},
		}),
	);

	const label = btn.dataset.label ?? "Copy script";
	btn.classList.add("copied");
	setCopyButtonVisual(btn, true, label);
	announce(
		scriptTitle
			? `${scriptTitle} copied to clipboard.`
			: "Script copied to clipboard.",
	);
	copyResetTimers.set(
		btn,
		window.setTimeout(() => {
			btn.classList.remove("copied");
			setCopyButtonVisual(btn, false, label);
			copyResetTimers.delete(btn);
		}, COPY_STATE_MS),
	);
	return true;
}

interface NetworkInformationLike {
	saveData?: boolean;
	effectiveType?: string;
}

let changelogReqId = 0;
let changelogLoadingTimer = 0;
let changelogPrefetchScheduled = false;

function clearChangelogLoadingTimer(): void {
	if (!changelogLoadingTimer) return;
	window.clearTimeout(changelogLoadingTimer);
	changelogLoadingTimer = 0;
}

function shouldSkipChangelogPrefetch(): boolean {
	if (navigator.onLine === false) return true;
	const conn = (
		navigator as Navigator & { connection?: NetworkInformationLike }
	).connection;
	if (conn?.saveData === true) return true;
	if (conn?.effectiveType === "2g" || conn?.effectiveType === "slow-2g") {
		return true;
	}
	return false;
}

function scheduleChangelogWarmup(): void {
	if (changelogPrefetchScheduled) return;
	changelogPrefetchScheduled = true;

	const queueIdle = (): void => {
		const run = (): void => {
			if (shouldSkipChangelogPrefetch() || isChangelogsLoaded()) return;
			void preloadChangelogs().catch(() => {
				// Offline/transient error — openChangelog handles retry UI on demand.
			});
		};
		const requestIdle: typeof window.requestIdleCallback | undefined =
			window.requestIdleCallback;
		if (requestIdle) {
			requestIdle(run, { timeout: 5000 });
		} else {
			window.setTimeout(run, 2500);
		}
	};

	if (document.readyState === "complete") {
		queueIdle();
	} else {
		window.addEventListener("load", queueIdle, { once: true });
	}
}

function renderChangelogEntries(
	content: HTMLElement,
	entries: ChangelogEntry[],
): void {
	content.removeAttribute("aria-busy");
	const frag = document.createDocumentFragment();
	for (let i = entries.length - 1; i >= 0; i--) {
		const v = entries[i];
		const item = document.createElement("div");
		item.className = "version-item";
		const date = document.createElement("div");
		date.className = "version-date";
		date.textContent = v.date;
		const changes = document.createElement("div");
		changes.className = "version-changes";
		changes.textContent = v.changes;
		item.append(date, changes);
		frag.append(item);
	}
	if (!frag.childElementCount) {
		const empty = document.createElement("p");
		empty.textContent = "No version history recorded for this script yet.";
		frag.append(empty);
	}
	content.replaceChildren(frag);
}

function openChangelog(script: ScriptDef, origin?: HTMLElement | null): void {
	const modal = byId("changelog-modal", HTMLElement);
	const title = byId("changelog-title", HTMLElement);
	const content = byId("version-history-content", HTMLElement);
	if (!modal || !title || !content) return;

	const reqId = ++changelogReqId;
	clearChangelogLoadingTimer();
	title.textContent = `${script.title} - Version History`;

	if (isChangelogsLoaded()) {
		renderChangelogEntries(content, getChangelog(script.changelogKey));
		showModal(modal, origin);
		return;
	}

	content.replaceChildren();
	content.setAttribute("aria-busy", "true");
	showModal(modal, origin);

	changelogLoadingTimer = window.setTimeout(() => {
		changelogLoadingTimer = 0;
		if (reqId !== changelogReqId) return;
		const loading = document.createElement("p");
		loading.className = "version-loading";
		loading.textContent = "Loading version history\u2026";
		content.replaceChildren(loading);
	}, 80);

	void loadChangelog(script.changelogKey).then(
		(entries) => {
			if (reqId !== changelogReqId) return;
			clearChangelogLoadingTimer();
			renderChangelogEntries(content, entries);
		},
		() => {
			if (reqId !== changelogReqId) return;
			clearChangelogLoadingTimer();
			content.removeAttribute("aria-busy");
			const wrap = document.createElement("div");
			wrap.className = "version-error";
			const msg = document.createElement("p");
			msg.textContent = "Version history is unavailable offline.";
			const retryBtn = document.createElement("button");
			retryBtn.type = "button";
			retryBtn.className = "btn secondary-btn";
			retryBtn.textContent = "Retry";
			retryBtn.addEventListener("click", () => {
				openChangelog(script);
			});
			wrap.append(msg, retryBtn);
			content.replaceChildren(wrap);
		},
	);
}

function renderGallery(gallery: HTMLElement, script: ScriptDef): void {
	gallery.replaceChildren();
	if (!script.images?.length) return;
	for (const src of script.images) {
		const [fullW, fullH] = getImageDimensions(src);
		const btn = document.createElement("button");
		btn.className = "gallery-img-container";
		btn.type = "button";
		btn.setAttribute("aria-label", `Enlarge ${script.title} preview`);
		const img = document.createElement("img");
		img.src = src;
		img.dataset.fullSrc = src;
		img.srcset = `${thumbVariant(src)} 320w, ${src} ${fullW}w`;
		img.sizes = "(max-width: 600px) 45vw, 240px";
		img.alt = "";
		img.className = "gallery-img";
		img.loading = "lazy";
		img.decoding = "async";
		img.width = fullW;
		img.height = fullH;
		img.onerror = () => btn.remove();
		btn.append(img);
		gallery.append(btn);
	}
}

async function handleShareClick(
	shareBtn: HTMLButtonElement,
	script: ScriptDef,
): Promise<void> {
	if (shareInFlight) return;
	shareInFlight = true;
	const scriptId = script.id;
	try {
		const url = new URL(window.location.href);
		url.hash = "";
		url.search = `?s=${encodeURIComponent(scriptId)}`;
		const link = url.toString();

		if (navigator.share) {
			try {
				await navigator.share({ title: script.title, url: link });
				return;
			} catch (err) {
				if (
					err instanceof DOMException &&
					(err.name === "AbortError" || err.name === "InvalidStateError")
				) {
					return;
				}
			}
		}

		if (activeDetailScriptId !== scriptId) return;

		if (await copyToClipboard(link)) {
			if (activeDetailScriptId !== scriptId) return;
			clearButtonTimer(shareResetTimers, shareBtn);
			setButtonLabel(shareBtn, CHECK_ICON_PATH, "Link copied");
			announce(`Link for ${script.title} copied to clipboard.`);
			shareResetTimers.set(
				shareBtn,
				window.setTimeout(() => {
					shareResetTimers.delete(shareBtn);
					if (activeDetailScriptId === scriptId) {
						setButtonLabel(shareBtn, SHARE_ICON_PATH, "Share");
					}
				}, COPY_STATE_MS),
			);
		} else {
			if (activeDetailScriptId !== scriptId) return;
			announce("Sharing is unavailable. Copy the link from the dialog.");
			openPreviewModal(
				link,
				"Sharing and clipboard access were blocked — copy the link below manually.",
				shareBtn,
			);
		}
	} catch {
		// URL or share failure — non-fatal
	} finally {
		shareInFlight = false;
	}
}

let detailModalControlsWired = false;

function setupDetailModalControls(): void {
	if (detailModalControlsWired) return;
	detailModalControlsWired = true;

	const codeEl = byId("modal-code-content", HTMLElement);
	if (codeEl) {
		renderLuaCode(codeEl, SCRIPT_URL);
		codeEl.addEventListener("click", () => {
			const sel = window.getSelection();
			if (sel && !sel.isCollapsed && codeEl.contains(sel.anchorNode)) {
				return;
			}
			try {
				const range = document.createRange();
				range.selectNodeContents(codeEl);
				if (sel) {
					sel.removeAllRanges();
					sel.addRange(range);
				}
			} catch {
				// Selection unavailable — non-fatal.
			}
		});
	}

	const allExecBtn = byId("modal-all-executors", HTMLButtonElement);
	const executorModal = byId("executor-modal", HTMLElement);
	if (allExecBtn && executorModal) {
		allExecBtn.addEventListener("click", () => {
			showModal(executorModal, allExecBtn);
		});
	}
}

function populateAndShowDetail(
	script: ScriptDef,
	explicitOrigin?: HTMLElement | null,
): void {
	const modal = byId("script-detail-modal", HTMLElement);
	const title = byId("modal-title", HTMLElement);
	const description = byId("modal-description", HTMLElement);
	const copyBtn = byId("modal-copy-btn", HTMLButtonElement);
	const shareBtn = byId("modal-share-btn", HTMLButtonElement);
	const gallery = byId("modal-image-gallery", HTMLElement);
	if (!modal || !title || !description || !copyBtn || !shareBtn || !gallery) {
		return;
	}

	setupDetailModalControls();

	activeDetailScriptId = script.id;
	title.textContent = script.title;
	description.textContent = script.description;
	document.title = `${script.title} — xlam HUB`;

	const codeEl = byId("modal-code-content", HTMLElement);
	if (codeEl && codeEl.textContent !== SCRIPT_URL) {
		renderLuaCode(codeEl, SCRIPT_URL);
	}

	const inlineCopyBtn = byId("modal-inline-copy", HTMLButtonElement);
	if (inlineCopyBtn) {
		clearButtonTimer(copyResetTimers, inlineCopyBtn);
		inlineCopyBtn.classList.remove("copied");
		inlineCopyBtn.dataset.label = "Copy";
		inlineCopyBtn.textContent = "Copy";
		inlineCopyBtn.onclick = () => {
			void copyScript(inlineCopyBtn, script.title);
		};
	}

	clearButtonTimer(copyResetTimers, copyBtn);
	copyBtn.classList.remove("copied");
	copyBtn.dataset.label = "Copy script";
	setButtonLabel(copyBtn, COPY_ICON_PATH, "Copy script");

	clearButtonTimer(shareResetTimers, shareBtn);
	setButtonLabel(shareBtn, SHARE_ICON_PATH, "Share");

	copyBtn.onclick = () => {
		void copyScript(copyBtn, script.title);
	};
	shareBtn.onclick = () => {
		void handleShareClick(shareBtn, script);
	};

	renderGallery(gallery, script);
	showModal(modal, explicitOrigin);
}

function openDetailModal(
	script: ScriptDef,
	explicitOrigin?: HTMLElement | null,
): void {
	// Flush pending ?q= and active ?cat= before pushing ?s= so Back preserves both.
	flushFilterParams();
	if (pendingHistoryBack) {
		reopenScriptIdAfterBack = script.id;
	} else if (
		new URLSearchParams(window.location.search).get("s") !== script.id
	) {
		pushScriptParam(script.id);
	}
	populateAndShowDetail(script, explicitOrigin);
}

function syncHeaderScriptCount(): void {
	const meta = document.querySelector<HTMLElement>(".site-header__meta");
	if (!meta) return;
	const noun = SCRIPTS.length === 1 ? "script" : "scripts";
	const countLabel = `${SCRIPTS.length} ${noun}`;
	for (const node of meta.childNodes) {
		if (node.nodeType === Node.TEXT_NODE && node.textContent) {
			if (/\d+\s+scripts?/i.test(node.textContent)) {
				node.textContent = node.textContent.replace(
					/\d+\s+scripts?/i,
					countLabel,
				);
			}
			break;
		}
	}
}

function buildCardHead(script: ScriptDef, i: number, tag: string): HTMLElement {
	const head = document.createElement("div");
	head.className = "card__head";

	const index = document.createElement("span");
	index.className = "card__index";
	index.setAttribute("aria-hidden", "true");
	index.textContent = String(i + 1).padStart(2, "0");

	const tagEl = document.createElement("span");
	tagEl.className = "card__tag";
	tagEl.textContent = tag;

	head.append(index, tagEl);

	if (script.images?.length) {
		const full = script.images[0];
		const thumb = document.createElement("img");
		thumb.className = "card__thumb";
		thumb.src = variant(full, 128);
		thumb.srcset = `${variant(full, 128)} 128w, ${variant(full, 192)} 192w, ${thumbVariant(full)} 320w`;
		thumb.sizes = "64px";
		thumb.alt = "";
		thumb.width = 64;
		thumb.height = 36;
		thumb.loading = i < 3 ? "eager" : "lazy";
		thumb.decoding = "async";
		thumb.onerror = () => thumb.remove();
		head.append(thumb);
	}

	return head;
}

function buildCardActions(script: ScriptDef): HTMLElement {
	const actions = document.createElement("div");
	actions.className = "card__actions";

	const copyBtn = document.createElement("button");
	copyBtn.type = "button";
	copyBtn.className = "btn copy-btn card__copy";
	copyBtn.dataset.label = "Copy script";
	setButtonLabel(copyBtn, COPY_ICON_PATH, "Copy script");
	copyBtn.addEventListener("click", () => {
		void copyScript(copyBtn, script.title);
	});

	const subactions = document.createElement("div");
	subactions.className = "card__subactions";

	const detailsBtn = document.createElement("button");
	detailsBtn.type = "button";
	detailsBtn.className = "btn secondary-btn card__details";
	setButtonLabel(detailsBtn, INFO_ICON_PATH, "Details");
	detailsBtn.addEventListener("click", () =>
		openDetailModal(script, detailsBtn),
	);

	const historyBtn = document.createElement("button");
	historyBtn.type = "button";
	historyBtn.className = "btn secondary-btn card__history";
	setIconButton(historyBtn, HISTORY_ICON_PATH, "Version history");
	historyBtn.addEventListener("click", () => openChangelog(script, historyBtn));

	subactions.append(detailsBtn, historyBtn);
	actions.append(copyBtn, subactions);
	return actions;
}

function buildCard(script: ScriptDef, i: number): HTMLElement {
	const card = document.createElement("article");
	card.className = "script-card";
	card.style.setProperty("--card-i", String(i));
	card.dataset.scriptId = script.id;
	card.dataset.category = script.category;
	const tag = TAGS[script.id] ?? script.id.replace(/-/g, " ");
	card.dataset.search = normalizeSearch(
		`${script.title} ${script.description} ${tag}`,
	);

	const h2 = document.createElement("h2");
	h2.className = "card__title";
	const link = document.createElement("a");
	link.className = "card__link";
	link.href = `?s=${encodeURIComponent(script.id)}`;
	link.textContent = displayTitle(script.title);
	link.addEventListener("click", (e) => {
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
			return;
		}
		e.preventDefault();
		openDetailModal(script, link);
	});
	h2.append(link);

	const desc = document.createElement("p");
	desc.className = "card__desc";
	desc.textContent = script.description;

	card.append(buildCardHead(script, i, tag), h2, desc, buildCardActions(script));

	card.addEventListener("click", (e) => {
		if (!(e.target instanceof Element)) return;
		if (e.target.closest("a, button")) return;
		if (window.getSelection()?.toString()) return;
		openDetailModal(script, link);
	});

	return card;
}

function parseCategoryParam(raw: string | null): CategoryFilter {
	return raw && VALID_CATEGORIES.has(raw) ? (raw as CategoryFilter) : "all";
}

function getCategoryLabel(cat: CategoryFilter): string {
	return CATEGORIES.find((c) => c.id === cat)?.label ?? "All";
}

function getCategoryCount(cat: CategoryFilter): number {
	if (cat === "all") return SCRIPTS.length;
	let count = 0;
	for (const s of SCRIPTS) {
		if (s.category === cat) count++;
	}
	return count;
}

function syncSearchFromParams(params: URLSearchParams): void {
	if (syncTimer) {
		window.clearTimeout(syncTimer);
		syncTimer = 0;
		pendingQueryTerm = null;
	}
	const urlQuery = params.get("q") ?? "";
	const rawCat = params.get("cat");
	const nextCat = parseCategoryParam(rawCat);
	if (rawCat !== null && (rawCat === "all" || !VALID_CATEGORIES.has(rawCat))) {
		writeCategoryParam("all");
	}
	syncFiltersFromPopstate?.(urlQuery, nextCat);
}

function syncDetailFromPopstate(
	modal: HTMLElement,
	id: string | null,
): void {
	const isOpen = modal.dataset.open === "1";
	if (!id) {
		if (isOpen) closeModalCore(modal);
		return;
	}
	if (isOpen && id === activeDetailScriptId) return;

	const target = SCRIPTS.find((s) => s.id === id);
	if (target) {
		populateAndShowDetail(target, isOpen ? undefined : null);
		return;
	}
	if (isOpen) closeModalCore(modal);
	setScriptParam(null);
}

function handlePopstate(): void {
	pendingHistoryBack = false;

	const modal = byId("script-detail-modal", HTMLElement);
	if (reopenScriptIdAfterBack) {
		const reopenId = reopenScriptIdAfterBack;
		reopenScriptIdAfterBack = null;
		if (modal?.dataset.open === "1" && activeDetailScriptId === reopenId) {
			pushScriptParam(reopenId);
			return;
		}
	}

	const params = new URLSearchParams(window.location.search);
	syncSearchFromParams(params);
	if (modal) syncDetailFromPopstate(modal, params.get("s"));
}

export function renderCards(): void {
	const container = byId("scripts-container", HTMLElement);
	if (!container) return;

	syncHeaderScriptCount();
	setupDetailModalControls();
	SCRIPTS.forEach((script, i) => {
		container.append(buildCard(script, i));
	});

	// Honour ?s=<id> deep links: open that script's detail modal on load.
	const requested = new URLSearchParams(window.location.search).get("s");
	if (requested) {
		const target = SCRIPTS.find((s) => s.id === requested);
		if (target) populateAndShowDetail(target, null);
		else setScriptParam(null);
	}

	scheduleChangelogWarmup();
	window.addEventListener("popstate", handlePopstate);
}

type AnnounceMode = "none" | "immediate" | "debounced";

let activeCategory: CategoryFilter = "all";
let syncFiltersFromPopstate:
	| ((term: string, cat: CategoryFilter) => void)
	| null = null;

function isEditableActiveElement(): boolean {
	const el = document.activeElement;
	return (
		el instanceof HTMLElement &&
		(el.isContentEditable || el.matches("input, textarea, select"))
	);
}

function isOverlayOpen(): boolean {
	return (
		document.body.classList.contains("overlay-open") || getTopModal() !== null
	);
}

function isCharShortcutBlocked(e: KeyboardEvent): boolean {
	if (!areShortcutsEnabled()) return true;
	if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) {
		return true;
	}
	return isOverlayOpen() || isEditableActiveElement();
}

function filterCardsDom(q: string, cat: CategoryFilter): number {
	let visible = 0;
	document.querySelectorAll<HTMLElement>(".script-card").forEach((card) => {
		const matchCat = cat === "all" || card.dataset.category === cat;
		const matchQuery = !q || (card.dataset.search ?? "").includes(q);
		const match = matchCat && matchQuery;
		card.hidden = !match;
		if (match) {
			card.classList.remove("reveal-pending");
			card.classList.add("revealed", "entered");
			visible++;
		}
	});
	return visible;
}

interface FilterStatusArgs {
	term: string;
	q: string;
	cat: CategoryFilter;
	visible: number;
	wasFiltered: boolean;
	announceMode: AnnounceMode;
}

function formatFilterStatus(args: FilterStatusArgs): string {
	const { term, q, cat, visible, wasFiltered, announceMode } = args;
	const noun = visible === 1 ? "script" : "scripts";
	const trimmed = term.trim();
	const catLabel = getCategoryLabel(cat);

	if (q && cat !== "all") {
		return visible > 0
			? `${visible} ${noun} matching "${trimmed}" in ${catLabel}`
			: `No scripts matching "${trimmed}" in ${catLabel}`;
	}
	if (cat !== "all") {
		return `Showing ${visible} ${noun} in ${catLabel}`;
	}
	if (q) {
		return `${visible} ${noun} found for "${trimmed}"`;
	}
	if (wasFiltered && announceMode !== "none") {
		return `Showing all ${SCRIPTS.length} scripts`;
	}
	return "";
}

function buildCategoryChips(
	host: HTMLElement,
	onSelect: (cat: CategoryFilter) => void,
): Map<CategoryFilter, HTMLButtonElement> {
	const chipButtons = new Map<CategoryFilter, HTMLButtonElement>();
	const frag = document.createDocumentFragment();
	for (const cat of CATEGORIES) {
		const count = getCategoryCount(cat.id);
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "filter-chip";
		btn.dataset.cat = cat.id;
		btn.setAttribute("aria-pressed", String(cat.id === activeCategory));

		const countEl = document.createElement("span");
		countEl.className = "filter-chip__count";
		countEl.setAttribute("aria-hidden", "true");
		countEl.textContent = String(count);

		const srEl = document.createElement("span");
		srEl.className = "visually-hidden";
		srEl.textContent = count === 1 ? "(1 script)" : `(${count} scripts)`;

		btn.append(document.createTextNode(`${cat.label} `), countEl, srEl);
		btn.addEventListener("click", () => onSelect(cat.id));

		chipButtons.set(cat.id, btn);
		frag.append(btn);
	}
	host.replaceChildren(frag);
	return chipButtons;
}

function isSearchPaletteShortcut(e: KeyboardEvent): boolean {
	return (
		(e.ctrlKey || e.metaKey) &&
		!e.altKey &&
		e.key.toLowerCase() === "k" &&
		!e.repeat &&
		!e.isComposing
	);
}

function openExecutorShortcutModal(): void {
	const executorModal = byId("executor-modal", HTMLElement);
	if (!executorModal) return;
	const activeEl =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	showModal(executorModal, activeEl);
}

function handleSearchKeydown(
	e: KeyboardEvent,
	searchBar: HTMLInputElement,
	resetAllFilters: (announcement: string) => void,
): void {
	if (isOverlayOpen()) return;

	if (isSearchPaletteShortcut(e)) {
		e.preventDefault();
		searchBar.focus();
		searchBar.select();
		return;
	}

	const hasActiveFilter = Boolean(searchBar.value) || activeCategory !== "all";
	if (e.key === "Escape" && !e.defaultPrevented && hasActiveFilter) {
		e.preventDefault();
		resetAllFilters(`Filters cleared. Showing all ${SCRIPTS.length} scripts.`);
		return;
	}

	if (isCharShortcutBlocked(e)) return;

	if (e.key === "/") {
		e.preventDefault();
		searchBar.focus();
	} else if (e.key === "?") {
		e.preventDefault();
		openExecutorShortcutModal();
	}
}

function clearPendingQuerySync(): void {
	if (!syncTimer) return;
	window.clearTimeout(syncTimer);
	syncTimer = 0;
	pendingQueryTerm = null;
}

function toggleCategory(
	current: CategoryFilter,
	clicked: CategoryFilter,
): CategoryFilter {
	if (clicked !== "all" && current === clicked) return "all";
	return clicked;
}

function readInitialFilters(): { query: string; cat: CategoryFilter } {
	const params = new URLSearchParams(window.location.search);
	const query = params.get("q") ?? "";
	const rawCat = params.get("cat");
	const cat = parseCategoryParam(rawCat);
	if (rawCat !== null && (rawCat === "all" || !VALID_CATEGORIES.has(rawCat))) {
		writeCategoryParam("all");
	}
	return { query, cat };
}

function createStatusAnnouncer(
	status: HTMLElement,
): (text: string, mode: AnnounceMode) => void {
	let statusTimer = 0;
	return (text: string, mode: AnnounceMode): void => {
		if (statusTimer) {
			window.clearTimeout(statusTimer);
			statusTimer = 0;
		}
		if (mode === "debounced") {
			statusTimer = window.setTimeout(() => {
				statusTimer = 0;
				status.textContent = text;
			}, 250);
			return;
		}
		status.textContent = text;
	};
}

export function setupSearch(): void {
	const searchBar = byId("search-bar", HTMLInputElement);
	const noResults = byId("no-results", HTMLElement);
	const status = byId("search-status", HTMLElement);
	if (!searchBar || !noResults || !status) return;

	const clearInputBtn = byId("search-clear-btn", HTMLButtonElement);
	const filtersHost = byId("category-filters", HTMLElement);
	const setStatusText = createStatusAnnouncer(status);
	let wasFiltered = false;

	const chipButtons = filtersHost
		? buildCategoryChips(filtersHost, (clickedCat) => {
				const nextCat = toggleCategory(activeCategory, clickedCat);
				if (nextCat === activeCategory) return;
				activeCategory = nextCat;
				writeCategoryParam(nextCat);
				applyFilter(searchBar.value, nextCat, "immediate");
			})
		: new Map<CategoryFilter, HTMLButtonElement>();

	const syncControlStates = (cat: CategoryFilter): void => {
		for (const [id, btn] of chipButtons) {
			btn.setAttribute("aria-pressed", String(id === cat));
		}
		if (clearInputBtn) {
			clearInputBtn.hidden = !searchBar.value;
		}
	};

	const applyFilter = (
		term: string,
		cat: CategoryFilter,
		announceMode: AnnounceMode,
		customAnnouncement?: string,
	): void => {
		activeCategory = cat;
		syncControlStates(cat);

		const q = normalizeSearch(term);
		const visible = filterCardsDom(q, cat);
		noResults.hidden = visible > 0;

		const message =
			customAnnouncement ??
			formatFilterStatus({ term, q, cat, visible, wasFiltered, announceMode });
		wasFiltered = Boolean(q) || cat !== "all";
		setStatusText(message, announceMode);
	};

	const resetAllFilters = (announcement?: string): void => {
		clearPendingQuerySync();
		searchBar.value = "";
		activeCategory = "all";
		writeFilterParams("", "all");
		applyFilter(
			"",
			"all",
			"immediate",
			announcement ?? `Showing all ${SCRIPTS.length} scripts`,
		);
	};

	syncFiltersFromPopstate = (term: string, cat: CategoryFilter): void => {
		if (searchBar.value === term && activeCategory === cat) return;
		searchBar.value = term;
		applyFilter(term, cat, "immediate");
	};

	searchBar.addEventListener("input", () => {
		applyFilter(searchBar.value, activeCategory, "debounced");
		syncQueryParam(searchBar.value);
	});

	clearInputBtn?.addEventListener("click", () => {
		clearPendingQuerySync();
		searchBar.value = "";
		writeQueryParam("");
		applyFilter("", activeCategory, "immediate");
		searchBar.focus();
	});

	byId("clear-search", HTMLElement)?.addEventListener("click", () => {
		resetAllFilters(`Filters cleared. Showing all ${SCRIPTS.length} scripts.`);
		searchBar.focus();
	});

	document.addEventListener("keydown", (e) =>
		handleSearchKeydown(e, searchBar, resetAllFilters),
	);

	const initial = readInitialFilters();
	searchBar.value = initial.query;
	activeCategory = initial.cat;
	syncControlStates(initial.cat);
	if (initial.query || initial.cat !== "all") {
		applyFilter(initial.query, initial.cat, "none");
	}
}

let syncTimer = 0;
let pendingQueryTerm: string | null = null;

function writeQueryParam(term: string): void {
	try {
		const url = new URL(window.location.href);
		const q = term.trim();
		if (q) url.searchParams.set("q", q);
		else url.searchParams.delete("q");
		window.history.replaceState(window.history.state, "", url);
	} catch {
		// Non-fatal — search still works without ?q= sync.
	}
}

function writeCategoryParam(cat: CategoryFilter): void {
	try {
		const url = new URL(window.location.href);
		if (cat !== "all") url.searchParams.set("cat", cat);
		else url.searchParams.delete("cat");
		window.history.replaceState(window.history.state, "", url);
	} catch {
		// Non-fatal — filtering still works without ?cat= sync.
	}
}

function writeFilterParams(term: string, cat: CategoryFilter): void {
	try {
		const url = new URL(window.location.href);
		const q = term.trim();
		if (q) url.searchParams.set("q", q);
		else url.searchParams.delete("q");
		if (cat !== "all") url.searchParams.set("cat", cat);
		else url.searchParams.delete("cat");
		window.history.replaceState(window.history.state, "", url);
	} catch {
		// Non-fatal — filters still work without URL sync.
	}
}

function flushFilterParams(): void {
	let termToWrite: string | null = null;
	if (syncTimer) {
		window.clearTimeout(syncTimer);
		syncTimer = 0;
		termToWrite = pendingQueryTerm;
		pendingQueryTerm = null;
	}
	try {
		const url = new URL(window.location.href);
		if (termToWrite !== null) {
			const q = termToWrite.trim();
			if (q) url.searchParams.set("q", q);
			else url.searchParams.delete("q");
		}
		if (activeCategory !== "all") url.searchParams.set("cat", activeCategory);
		else url.searchParams.delete("cat");
		window.history.replaceState(window.history.state, "", url);
	} catch {
		// Non-fatal — modal still opens cleanly.
	}
}

/** Debounced: mirror the search term into ?q= so results are shareable. */
function syncQueryParam(term: string): void {
	window.clearTimeout(syncTimer);
	pendingQueryTerm = term;
	syncTimer = window.setTimeout(() => {
		syncTimer = 0;
		const current = pendingQueryTerm;
		pendingQueryTerm = null;
		if (current !== null) writeQueryParam(current);
	}, 400);
}
