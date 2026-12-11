import {
	SCRIPTS,
	generateRandomLoadstring,
	getChangelog,
	type ScriptDef,
} from "./data";
import { copyToClipboard } from "./clipboard";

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

/** Build an <svg><path></svg> icon node (no innerHTML — avoids the XSS lint). */
function makeIcon(pathData: string): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("class", "animated-icon");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("fill", "currentColor");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS(SVG_NS, "path");
	path.setAttribute("d", pathData);
	svg.appendChild(path);
	return svg;
}

/** Replace a button's content with an icon + text label. */
function setButtonLabel(
	btn: HTMLButtonElement,
	pathData: string,
	label: string,
): void {
	btn.replaceChildren(makeIcon(pathData), document.createTextNode(label));
}

/** Icon-only button: the accessible name lives on the element, not in text. */
function setIconButton(
	btn: HTMLButtonElement,
	pathData: string,
	label: string,
): void {
	btn.replaceChildren(makeIcon(pathData));
	btn.setAttribute("aria-label", label);
	btn.title = label;
}

/** "Adopt Me - Pet Spawner (Visual)" → "Pet Spawner (Visual)". */
function displayTitle(title: string): string {
	return title.replace(/^Adopt Me - /, "");
}

/** scripts/foo.webp → scripts/foo-320.webp (the 320w srcset variant). */
function thumbVariant(src: string): string {
	return src.replace(/\.webp$/, "-320.webp");
}

// ---------------------------------------------------------------------------
// Modal plumbing: per-dialog focus origins + a body flag for ambient systems.
// ---------------------------------------------------------------------------

const modalStack: HTMLElement[] = [];
const focusOrigins: Array<HTMLElement | null> = [];
const hideTimers = new WeakMap<HTMLElement, number>();

/** True when focus can safely return to `el` (still on screen, not in a closed dialog). */
function isUsableOrigin(el: HTMLElement | null): el is HTMLElement {
	if (!el || !el.isConnected) return false;
	if (el.closest("[hidden]")) return false;
	return !el.closest(".modal-overlay:not(.visible), .image-overlay:not(.active)");
}

/** body.overlay-open lets the render lane pause the constellation/smoke. */
function syncOverlayOpen(): void {
	document.body.classList.toggle(
		"overlay-open",
		document.querySelector(".modal-overlay.visible, .image-overlay.active") !==
			null,
	);
}

export function showModal(modal: HTMLElement): void {
	// Cancel a pending hide (e.g. rapid Back→Forward) so it can't blank us
	const pending = hideTimers.get(modal);
	if (pending !== undefined) {
		window.clearTimeout(pending);
		hideTimers.delete(modal);
	}
	if (!modalStack.includes(modal)) {
		modalStack.push(modal);
		focusOrigins.push(
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null,
		);
	}
	modal.hidden = false;
	syncOverlayOpen();
	requestAnimationFrame(() => {
		modal.classList.add("visible");
		syncOverlayOpen();
		// Move focus into the dialog so keyboard/screen-reader users land inside it
		modal.querySelector<HTMLElement>(".close-modal")?.focus();
	});
}

// Page title as shipped in index.html — restored when the detail modal closes.
const BASE_TITLE = document.title;

export function hideModal(modal: HTMLElement): void {
	const idx = modalStack.lastIndexOf(modal);
	const wasTop = idx !== -1 && idx === modalStack.length - 1;
	let origin: HTMLElement | null = null;
	if (idx !== -1) {
		origin = focusOrigins[idx] ?? null;
		modalStack.splice(idx, 1);
		focusOrigins.splice(idx, 1);
	}
	modal.classList.remove("visible");
	const pending = hideTimers.get(modal);
	if (pending !== undefined) window.clearTimeout(pending);
	hideTimers.set(
		modal,
		window.setTimeout(() => {
			modal.hidden = true;
			hideTimers.delete(modal);
			syncOverlayOpen();
		}, 300),
	);
	// Only the topmost dialog owns focus; closing one underneath must not steal it.
	if (wasTop && isUsableOrigin(origin)) origin.focus();
	syncOverlayOpen();
	if (modal.id === "script-detail-modal") {
		document.title = BASE_TITLE;
		// UI close of a pushed entry: rewind history (popstate no-ops because the
		// modal is already hidden). Deep-link landings have no pushed state — just
		// clean the URL in place.
		if (window.history.state?.s) window.history.back();
		else setScriptParam(null);
	}
}

/** Keep ?s=<script-id> in sync with the open detail modal. */
function setScriptParam(id: string | null): void {
	try {
		const url = new URL(window.location.href);
		if (id) url.searchParams.set("s", id);
		else url.searchParams.delete("s");
		// Preserve history.state — clobbering it would duplicate back entries.
		window.history.replaceState(window.history.state, "", url);
	} catch {
		// URL construction or history rejection — non-fatal; modal still works.
	}
}

function announce(message: string): void {
	const status = document.getElementById("copy-status");
	if (status) status.textContent = message;
}

function openPreviewModal(scriptText: string, message: string): void {
	const modal = document.getElementById("script-preview-modal") as HTMLElement;
	const display = document.getElementById(
		"script-link-display",
	) as HTMLPreElement;
	const msg = document.getElementById("script-preview-msg") as HTMLElement;
	display.textContent = scriptText;
	msg.textContent = message;
	showModal(modal);
}

const copyResetTimers = new WeakMap<HTMLButtonElement, number>();

/**
 * Copy the loadstring immediately, show a 1.6 s "Copied" state, and fall back
 * to the preview dialog only when the clipboard is denied.
 */
async function copyScript(btn: HTMLButtonElement): Promise<boolean> {
	// A click in the copied state is a real click: reset and copy again (F1).
	const prior = copyResetTimers.get(btn);
	if (prior !== undefined) {
		window.clearTimeout(prior);
		copyResetTimers.delete(btn);
	}
	btn.classList.remove("copied");
	if (btn.dataset.loading === "1") return false;
	btn.dataset.loading = "1";
	const scriptText = generateRandomLoadstring();
	const ok = await copyToClipboard(scriptText);
	delete btn.dataset.loading;

	if (!ok) {
		announce("Clipboard blocked. Copy the script from the dialog.");
		openPreviewModal(
			scriptText,
			"Your script is ready! Clipboard access was blocked — tap the code below to select it, then copy it manually.",
		);
		return false;
	}

	btn.classList.add("copied");
	setButtonLabel(btn, CHECK_ICON_PATH, "Copied");
	announce("Script copied to clipboard.");
	const label = btn.dataset.label ?? "Copy script";
	copyResetTimers.set(
		btn,
		window.setTimeout(() => {
			btn.classList.remove("copied");
			setButtonLabel(btn, COPY_ICON_PATH, label);
			copyResetTimers.delete(btn);
		}, COPY_STATE_MS),
	);
	return true;
}

function openChangelog(script: ScriptDef): void {
	const modal = document.getElementById("changelog-modal") as HTMLElement;
	const title = document.getElementById("changelog-title") as HTMLElement;
	const content = document.getElementById(
		"version-history-content",
	) as HTMLElement;
	title.textContent = `${script.title} - Version History`;
	content.textContent = "";
	for (const v of getChangelog(script.changelogKey)) {
		const item = document.createElement("div");
		item.className = "version-item";
		const date = document.createElement("div");
		date.className = "version-date";
		date.textContent = v.date;
		const changes = document.createElement("div");
		changes.className = "version-changes";
		changes.textContent = v.changes;
		item.append(date, changes);
		content.appendChild(item);
	}
	if (!content.childElementCount) {
		const empty = document.createElement("p");
		empty.textContent = "No version history recorded for this script yet.";
		content.appendChild(empty);
	}
	showModal(modal);
}

function openDetailModal(script: ScriptDef): void {
	const modal = document.getElementById("script-detail-modal") as HTMLElement;
	const title = document.getElementById("modal-title") as HTMLElement;
	const description = document.getElementById(
		"modal-description",
	) as HTMLElement;
	const copyBtn = document.getElementById(
		"modal-copy-btn",
	) as HTMLButtonElement;
	const shareBtn = document.getElementById(
		"modal-share-btn",
	) as HTMLButtonElement;
	const gallery = document.getElementById("modal-image-gallery") as HTMLElement;
	title.textContent = script.title;
	description.textContent = script.description;
	// Tab title mirrors the open script — deep-linked/shared tabs are identifiable.
	document.title = `${script.title} — xlam HUB`;
	// Mirror the open script into ?s= so the view is shareable, and push a
	// history entry so the (mobile) Back button closes the modal instead of
	// leaving the site. Deep-link landings already have ?s= in the URL — no
	// push there, so Back still exits to wherever the visitor came from.
	if (new URLSearchParams(window.location.search).get("s") !== script.id) {
		try {
			const url = new URL(window.location.href);
			url.searchParams.set("s", script.id);
			window.history.pushState({ s: script.id }, "", url);
		} catch {
			// URL construction or pushState rejection — non-fatal
		}
	}
	copyBtn.dataset.label = "Copy script";
	setButtonLabel(copyBtn, COPY_ICON_PATH, "Copy script");
	setButtonLabel(shareBtn, SHARE_ICON_PATH, "Share");
	copyBtn.onclick = () => {
		void copyScript(copyBtn);
	};
	shareBtn.onclick = async () => {
		try {
			const url = new URL(window.location.href);
			url.search = `?s=${encodeURIComponent(script.id)}`;
			const link = url.toString();
			// Native share sheet where available (mobile); clipboard elsewhere.
			if (navigator.share) {
				try {
					await navigator.share({ title: script.title, url: link });
					return;
				} catch {
					/* user cancelled — fall through to clipboard */
				}
			}
			if (await copyToClipboard(link)) {
				setButtonLabel(shareBtn, CHECK_ICON_PATH, "Link copied");
				announce("Link copied to clipboard.");
				window.setTimeout(() => {
					setButtonLabel(shareBtn, SHARE_ICON_PATH, "Share");
				}, COPY_STATE_MS);
			} else {
				// Both share and clipboard failed — surface the link (F18).
				announce("Sharing is unavailable. Copy the link from the dialog.");
				openPreviewModal(
					link,
					"Sharing and clipboard access were blocked — copy the link below manually.",
				);
			}
		} catch {
			// URL or share failure — non-fatal
		}
	};
	// Populate gallery dynamically
	gallery.replaceChildren();
	if (script.images?.length) {
		for (const src of script.images) {
			const btn = document.createElement("button");
			btn.className = "gallery-img-container";
			btn.type = "button";
			btn.setAttribute("aria-label", `Enlarge ${script.title} preview`);
			const img = document.createElement("img");
			img.src = src;
			img.alt = "";
			img.className = "gallery-img";
			img.loading = "lazy";
			img.decoding = "async";
			img.width = 800;
			img.height = 450;
			// Remove the whole tile if the image is missing
			img.onerror = () => btn.remove();
			btn.appendChild(img);
			gallery.appendChild(btn);
		}
	}
	showModal(modal);
}

export function renderCards(): void {
	const container = document.getElementById("scripts-container") as HTMLElement;

	SCRIPTS.forEach((script, i) => {
		const card = document.createElement("article");
		card.className = "script-card";
		card.style.setProperty("--card-i", String(i));
		card.dataset.scriptId = script.id;
		const tag = TAGS[script.id] ?? script.id.replace(/-/g, " ");
		// Searchable haystack: title + heading + description + tag
		card.dataset.search =
			`${script.title} ${script.heading} ${script.description} ${tag}`.toLowerCase();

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

		// One 64×36 thumb in the head row; the full gallery lives in the modal.
		if (script.images?.length) {
			const full = script.images[0];
			const thumb = document.createElement("img");
			thumb.className = "card__thumb";
			thumb.src = thumbVariant(full);
			thumb.srcset = `${thumbVariant(full)} 320w, ${full} 800w`;
			thumb.sizes = "72px";
			thumb.alt = "";
			thumb.width = 64;
			thumb.height = 36;
			thumb.loading = i < 3 ? "eager" : "lazy";
			thumb.decoding = "async";
			// A missing file should collapse silently, not show a broken-image icon
			thumb.onerror = () => thumb.remove();
			head.appendChild(thumb);
		}

		const h2 = document.createElement("h2");
		h2.className = "card__title";
		const link = document.createElement("a");
		link.className = "card__link";
		link.href = `?s=${encodeURIComponent(script.id)}`;
		link.textContent = displayTitle(script.title);
		link.addEventListener("click", (e) => {
			e.preventDefault();
			openDetailModal(script);
		});
		h2.appendChild(link);

		const desc = document.createElement("p");
		desc.className = "card__desc";
		desc.textContent = script.description;

		const actions = document.createElement("div");
		actions.className = "card__actions";

		const copyBtn = document.createElement("button");
		copyBtn.type = "button";
		copyBtn.className = "btn copy-btn card__copy";
		copyBtn.dataset.label = "Copy script";
		setButtonLabel(copyBtn, COPY_ICON_PATH, "Copy script");
		copyBtn.addEventListener("click", () => {
			void copyScript(copyBtn);
		});

		const subactions = document.createElement("div");
		subactions.className = "card__subactions";

		const detailsBtn = document.createElement("button");
		detailsBtn.type = "button";
		detailsBtn.className = "btn secondary-btn card__details";
		setButtonLabel(detailsBtn, INFO_ICON_PATH, "Details");
		detailsBtn.addEventListener("click", () => openDetailModal(script));

		const historyBtn = document.createElement("button");
		historyBtn.type = "button";
		historyBtn.className = "btn secondary-btn card__history";
		setIconButton(historyBtn, HISTORY_ICON_PATH, "Version history");
		historyBtn.addEventListener("click", () => openChangelog(script));

		subactions.append(detailsBtn, historyBtn);
		actions.append(copyBtn, subactions);
		card.append(head, h2, desc, actions);

		// Click anywhere on the card for mouse users; keyboard users use the
		// real link/buttons (the article is not a button and has no tabIndex).
		card.addEventListener("click", (e) => {
			if ((e.target as HTMLElement).closest("a, button")) return;
			openDetailModal(script);
		});
		container.appendChild(card);
	});

	// Honour ?s=<id> deep links: open that script's detail modal on load.
	const requested = new URLSearchParams(window.location.search).get("s");
	if (requested) {
		const target = SCRIPTS.find((s) => s.id === requested);
		if (target) openDetailModal(target);
		else setScriptParam(null); // stale/unknown id — clean the URL
	}

	// Back/Forward drive the modal: Back closes it (instead of leaving the
	// site), Forward reopens it. Both branches are loop-safe — hideModal only
	// rewinds history when a pushed ?s= entry is still current, and
	// openDetailModal only pushes when ?s= isn't already in the URL.
	window.addEventListener("popstate", () => {
		const modal = document.getElementById("script-detail-modal") as HTMLElement;
		const id = new URLSearchParams(window.location.search).get("s");
		const isOpen = modal.classList.contains("visible");
		if (!id && isOpen) {
			hideModal(modal);
		} else if (id && !isOpen) {
			const target = SCRIPTS.find((s) => s.id === id);
			if (target) openDetailModal(target);
		}
	});
}

export function setupSearch(): void {
	const searchBar = document.getElementById("search-bar") as HTMLInputElement;
	const noResults = document.getElementById("no-results") as HTMLElement;
	const status = document.getElementById("search-status") as HTMLElement;

	const applyFilter = (term: string): void => {
		const q = term.trim().toLowerCase();
		let visible = 0;
		document.querySelectorAll<HTMLElement>(".script-card").forEach((card) => {
			const haystack =
				card.dataset.search ??
				card.querySelector("h2")?.textContent?.toLowerCase() ??
				"";
			const match = haystack.includes(q);
			card.hidden = !match;
			if (match) visible++;
		});
		noResults.hidden = visible > 0;
		// Announce result count to screen readers (empty query = no announcement)
		status.textContent = q
			? `${visible} script${visible === 1 ? "" : "s"} found`
			: "";
	};

	searchBar.addEventListener("input", () => {
		applyFilter(searchBar.value);
		syncQueryParam(searchBar.value);
	});

	// "/" focuses the search bar (common list-page convention); ignored while
	// typing or while any dialog/lightbox is open (F3b).
	document.addEventListener("keydown", (e) => {
		if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
		const el = document.activeElement;
		if (
			el instanceof HTMLElement &&
			(el.isContentEditable || el.matches("input, textarea, select"))
		)
			return;
		if (
			document.querySelector(".modal-overlay.visible, .image-overlay.active")
		)
			return;
		e.preventDefault();
		searchBar.focus();
	});

	// Escape in the search bar clears the filter (type="search" only clears the text).
	searchBar.addEventListener("keydown", (e) => {
		if (e.key !== "Escape" || !searchBar.value) return;
		e.stopPropagation(); // don't also close a modal
		searchBar.value = "";
		applyFilter("");
		syncQueryParam("");
	});

	// "Clear search" button inside the no-results message
	document.getElementById("clear-search")?.addEventListener("click", () => {
		searchBar.value = "";
		applyFilter("");
		syncQueryParam("");
		searchBar.focus();
	});

	// Honour ?q= so the JSON-LD SearchAction (and shared search links) work.
	const initialQuery = new URLSearchParams(window.location.search).get("q");
	if (initialQuery) {
		searchBar.value = initialQuery;
		applyFilter(initialQuery);
	}
}

let syncTimer = 0;
/** Debounced: mirror the search term into ?q= so results are shareable. */
function syncQueryParam(term: string): void {
	window.clearTimeout(syncTimer);
	syncTimer = window.setTimeout(() => {
		try {
			const url = new URL(window.location.href);
			const q = term.trim();
			if (q) url.searchParams.set("q", q);
			else url.searchParams.delete("q");
			// Preserve history.state — a modal entry pushed within the debounce
			// window must survive the ?q= sync (F4).
			window.history.replaceState(window.history.state, "", url);
		} catch {
			// Non-fatal — search still works without ?q= sync.
		}
	}, 400);
}
