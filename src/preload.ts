import { contextBridge, ipcRenderer } from "electron";

// -------------------------------------------------------------
// NOTIFICATION & CHROME VERSION FIXES
// -------------------------------------------------------------
function overrideNotification() {
    try {
        const win = window as any;
        const NativeNotification = win.Notification;
        win.Notification = class extends NativeNotification {
            constructor(title: string, options?: NotificationOptions) {
                super(title, options);
                this.onclick = () => {
                    window.postMessage("covenant-notification-click", location.origin);
                };
            }
        };
    } catch (e) {
        console.error("Failed to override Notification", e);
    }
}

function handleChromeVersionBug() {
    window.addEventListener("DOMContentLoaded", () => {
        if (document.getElementsByClassName("landing-title version-title").length !== 0) {
            ipcRenderer.send("chrome-version-bug");
        }
    });
}

// -------------------------------------------------------------
// BACKGROUND OPTIMIZATIONS (ZERO CONFIGURATION REQUIRED)
// -------------------------------------------------------------

// 1. WebRTC Privacy Shield (Prevents local network/IP candidate leakage)
function installWebRTCShield() {
    try {
        const win = window as any;
        const originalRTCPeerConnection = win.RTCPeerConnection || win.webkitRTCPeerConnection;
        if (!originalRTCPeerConnection) return;

        const patchedRTCPeerConnection = function(...args: any[]) {
            const pc = new originalRTCPeerConnection(...args);
            const originalAddIceCandidate = pc.addIceCandidate;
            pc.addIceCandidate = function(candidate: any, successCallback: any, failureCallback: any) {
                if (candidate && candidate.candidate) {
                    if (candidate.candidate.includes("typ host") || candidate.candidate.includes("typ srflx")) {
                        candidate.candidate = candidate.candidate.replace(/([0-9]{1,3}\.){3}[0-9]{1,3}/g, "0.0.0.0");
                        candidate.candidate = candidate.candidate.replace(/[0-9a-fA-F]{1,4}(:[0-9a-fA-F]{0,4}){2,7}/g, "::");
                    }
                }
                if (arguments.length > 1) {
                    return originalAddIceCandidate.apply(this, arguments);
                } else {
                    return originalAddIceCandidate.call(this, candidate)
                        .then(successCallback)
                        .catch(failureCallback);
                }
            };
            return pc;
        };

        patchedRTCPeerConnection.prototype = originalRTCPeerConnection.prototype;
        try { win.RTCPeerConnection = patchedRTCPeerConnection; } catch(e) {}
        try { win.webkitRTCPeerConnection = patchedRTCPeerConnection; } catch(e) {}
        console.log("[Covenant] WebRTC Privacy Shield active.");
    } catch (err) {
        console.warn("[Covenant] Could not install WebRTC shield", err);
    }
}

// 2. Ctrl+Arrow Word Navigation Fix for WhatsApp Web Message Input
function installCtrlArrowVisualNavigationFix() {
    document.addEventListener("keydown", function(e) {
        if (!e.ctrlKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        const el = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? (sel.anchorNode as Element) : sel.anchorNode.parentElement);
        if (!el || !el.closest('[contenteditable="true"]')) return;

        e.preventDefault();
        e.stopImmediatePropagation();

        const direction = e.key === "ArrowLeft" ? "left" : "right";
        const alter = e.shiftKey ? "extend" : "move";
        (sel as any).modify(alter, direction, "word");
    }, true);
    console.log("[Covenant] Ctrl+Arrow visual navigation fix active.");
}

// 3. Direct PDF & Document Click Controller (Routes downloads cleanly without trapped preview)
function installPdfClickController() {
    const PDF = /\.pdf(?:\b|$)/i;
    const DOWNLOAD = /(?:download|baixar|descargar|télécharger|herunterladen)/i;
    const isDownloadButton = (node: any) => {
        if (!node || !node.getAttribute) return false;
        if (node.matches && node.matches("a[download]")) return true;
        const fields = [
            node.getAttribute("aria-label") || "",
            node.getAttribute("title") || "",
            node.getAttribute("data-testid") || "",
            node.getAttribute("data-icon") || ""
        ].join(" ");
        return DOWNLOAD.test(fields) || !!node.querySelector('[data-icon*="download"], [data-testid*="download"]');
    };

    const findPdfCard = (target: any) => {
        if (!target || !target.closest) return null;
        const message = target.closest("[data-id], [data-testid='msg-container']");
        const documentCard = target.closest('[data-testid*="document"], [data-testid*="file"]');
        const root = documentCard || message;
        if (!root) return null;
        const marksDocument = !!documentCard || !!root.querySelector('[data-testid*="document"], [data-icon*="document"]');
        if (!marksDocument) return null;
        const label = ((documentCard && documentCard.innerText) || (message && message.innerText) || "").slice(0, 500);
        return PDF.test(label) ? (documentCard || message) : null;
    };

    document.addEventListener("click", (event) => {
        if (!event.isTrusted || !(event.target instanceof Element)) return;
        if (event.target.closest("button, [role='button'], a[download]") &&
            isDownloadButton(event.target.closest("button, [role='button'], a[download]"))) {
            return;
        }
        const card = findPdfCard(event.target);
        if (!card) return;
        const root = event.target.closest("[data-id], [data-testid='msg-container']") || card;
        const direct = Array.from(root.querySelectorAll("button, [role='button'], a[download]")).find(isDownloadButton) as HTMLElement;
        if (direct && !direct.contains(event.target)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            direct.click();
        }
    }, true);
    console.log("[Covenant] PDF click download controller active.");
}

// -------------------------------------------------------------
// INITIALIZATION
// -------------------------------------------------------------
function findNavigationRail(): HTMLElement | undefined {
    return Array.from(document.querySelectorAll<HTMLElement>("header")).find(header => {
        const rect = header.getBoundingClientRect();
        return rect.left >= 0 && rect.left < 100 && rect.width >= 40 &&
            rect.width < 110 && rect.height >= Math.min(250, innerHeight * .6);
    });
}

function installChatDivider() {
    if (location.hostname !== "web.whatsapp.com" || window !== window.top) return;

    const key = "covenant.chatListWidth";
    const min = 300;
    let preferred = 0;
    try { preferred = Number(localStorage.getItem(key)) || 0; } catch {}
    let panel: HTMLElement;
    const resized = new Set<HTMLElement>();
    let max = 0;
    let drag: { id: number, offset: number, initial: number } | undefined;

    const style = document.createElement("style");
    style.textContent = `
        [data-cv-gutter="padding"] { padding-left:12px !important }
        [data-cv-gutter="margin"] { margin-left:12px !important; width:auto !important; max-width:none !important; flex-grow:1 !important }
        #main footer [data-cv-compose] { justify-content:flex-start !important; column-gap:0 !important }
        /* Business assigns equal flex growth to the emoji wrapper and the editor. */
        #main footer [data-cv-compose] > :has(+ [data-cv-entry]) {
            flex:0 0 40px !important; width:40px !important; min-width:40px !important; max-width:40px !important;
        }
        #main footer [data-cv-compose] > [data-cv-entry] {
            flex:1 1 0% !important; min-width:0 !important; max-width:none !important;
            margin-inline:0 !important; text-align:start !important;
        }
        /* Keep the native sticky anchor and expand equally on either side.
           At 28px the avatar grows 4px per side, leaving 8px to the bubble. */
        #main [data-cv-participant] {
            scale:var(--cv-avatar-scale) !important;
            transform-origin:center top !important;
            border-radius:50% !important;
            outline:1px solid rgba(128,128,128,.36) !important;
            outline-offset:-1px !important;
        }
        #main [data-cv-in] { translate:var(--cv-inset) 0 !important }
        [data-covenant-width] {
            flex: 0 0 var(--covenant-width) !important;
            width: var(--covenant-width) !important;
            min-width: var(--covenant-width) !important;
            max-width: var(--covenant-width) !important;
        }
        #covenant-divider {
            position: fixed; width: 12px; cursor: col-resize; touch-action: none;
            user-select: none; z-index: 2147483647 !important; pointer-events: auto !important; outline: none;
        }
        #covenant-divider::before, #covenant-divider::after {
            content: ""; position: absolute; left: 4px; inset-block: 0;
            width: 2px; background: #00a884; opacity: 0; transition: opacity .15s;
        }
        #covenant-divider::after {
            left: 2px; width: 6px; height: 48px; margin: auto; border-radius: 4px; opacity: .75;
        }
        #covenant-divider:is(:hover,:focus-visible,:active)::before { opacity: .45 }
        #covenant-divider:is(:hover,:focus-visible,:active)::after { opacity: 1 }
    `;
    // Use a constructed sheet so page restrictions on inline style tags
    // do not disable the drag target or the column constraints.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(style.textContent);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    const bar = document.createElement("div");
    bar.id = "covenant-divider";
    bar.hidden = true;
    bar.tabIndex = 0;
    bar.title = "Arraste ou use as setas para ajustar. Clique duas vezes para restaurar.";
    bar.setAttribute("role", "separator");
    bar.setAttribute("aria-orientation", "vertical");
    bar.setAttribute("aria-label", "Largura do painel lateral");
    bar.setAttribute("aria-valuemin", String(min));
    document.body.append(bar);

    function resetColumn(column: HTMLElement) {
        column?.removeAttribute("data-covenant-width");
        column?.style.removeProperty("--covenant-width");
    }

    function clearWidth() {
        resized.forEach(resetColumn);
        resized.clear();
    }

    // The tab, the underlying chat list and the border may live in separate
    // full-window layers. Resize only the left column of each layer.
    function columnsFor(rail: HTMLElement) {
        const edge = rail.getBoundingClientRect();
        const root = rail.parentElement;
        const bounds = root.getBoundingClientRect();
        const columns = new Set<HTMLElement>();
        function visit(parent: HTMLElement, depth: number) {
            for (const el of Array.from(parent.children)) {
                if (!(el instanceof HTMLElement) || el === rail) continue;
                const r = el.getBoundingClientRect();
                if (r.height < edge.height * .9 || r.left > edge.right + 3) continue;
                if (Math.abs(r.left - edge.right) <= 3 && r.width >= 72 &&
                    r.right < bounds.right - 100) {
                    columns.add(el);
                } else if (depth < 5 && r.right >= bounds.right - 12) {
                    visit(el, depth + 1);
                }
            }
        }
        visit(root, 0);
        return columns;
    }

    // Measure the visible scrollport, excluding the scrollbar. Account for compact zoom
    // and the previous offset so repeated layout passes never accumulate a shift.
    function centerAvatars(list: HTMLElement) {
        if (!list.clientWidth) return;
        // The first virtual row may be a placeholder while scrolling.
        const avatar = Array.from(list.querySelectorAll<HTMLElement>(
            ':is([role="row"],[role="listitem"]) :is(img,[data-icon*="default-"],svg)'
        )).find(el => {
            const {width,height} = el.getBoundingClientRect();
            return width >= 24 && width <= 70 && Math.abs(width - height) < 2;
        });
        if (!avatar) return;
        const row = avatar.closest<HTMLElement>('[role="row"],[role="listitem"]');
        const picture = avatar.getBoundingClientRect();
        const bounds = list.getBoundingClientRect();
        const scale = bounds.width / list.offsetWidth;
        if (!scale) return;
        const target = bounds.left + (list.clientLeft + list.clientWidth / 2) * scale;
        const current = parseFloat(getComputedStyle(row).translate) || 0;
        const shift = Math.round(current + (target - picture.left - picture.width / 2) / scale);
        if (Math.abs(shift) < 60 && shift !== current)
            list.style.setProperty("--cv-shift", shift + "px");
    }

    // WhatsApp recycles chat rows as the user scrolls. Only trust unread markers,
    // never numbers found in contact names, dates or message previews.
    let watchedList: HTMLElement | null = null;
    const unreadObserver = new MutationObserver(schedule);
    function updateBadges(list: HTMLElement | null) {
        if (watchedList !== list) {
            unreadObserver.disconnect();
            watchedList?.querySelectorAll("[data-cv-unread]").forEach(el => el.removeAttribute("data-cv-unread"));
            watchedList = list;
            if (list) unreadObserver.observe(list, {
                subtree: true, characterData: true, attributes: true,
                attributeFilter: ["aria-label","data-testid","aria-hidden"]
            });
        }
        if (!list) return;
        const edge = list.clientWidth / 2 + 29;
        list.style.setProperty("--cv-edge", edge + "px");
        for (const row of list.querySelectorAll<HTMLElement>('[role="row"],[role="listitem"]')) {
            let badge: string | null = null;
            const markers = row.querySelectorAll<HTMLElement>(
                '[aria-label*="não lid" i],[aria-label*="unread" i],[aria-label*="no leíd" i],[data-testid="icon-unread-count"]'
            );
            for (const marker of markers) {
                if (marker.getAttribute("aria-hidden") === "true") continue;
                const label = marker.getAttribute("aria-label")?.trim() || "";
                const match = label.match(/^(?:(\d+\+?)\s+)?(?:mensage(?:m|ns) não lidas?|unread messages?|mensajes? no leídos?)[.!]?$/i);
                if (!match && marker.dataset.testid !== "icon-unread-count") continue;
                const value = match?.[1] || marker.textContent.trim();
                if (/^\d+\+?$/.test(value)) {
                    const n = parseInt(value,10);
                    badge = n > 99 ? "99+" : n > 0 ? value : null;
                } else badge = "";
                break;
            }
            if (badge === null) row.removeAttribute("data-cv-unread");
            else if (row.dataset.cvUnread !== badge) row.dataset.cvUnread = badge;
        }
    }

    // Only adjust the outer gutter of the composer. Keep the send button anchored.
    let adjusted: HTMLElement;
    function alignComposer() {
        const main = document.getElementById("main");
        const footer = main?.querySelector("footer");
        const editor = footer?.querySelector<HTMLElement>('[contenteditable="true"]');
        if (adjusted && !adjusted.contains(editor || null)) {
            adjusted.removeAttribute("data-cv-gutter");
            adjusted = null;
        }
        if (!editor) return;
        // The editable area takes the free space, keeping the buttons together.
        for (let child = editor; child && child !== footer; child = child.parentElement) {
            const parent = child.parentElement;
            if (parent.children.length < 3 || !child.previousElementSibling || !child.nextElementSibling) continue;
            const style = getComputedStyle(parent);
            if (style.display === "flex" && style.flexDirection === "row" && parent.offsetWidth > 250) {
                parent.setAttribute("data-cv-compose","");
                child.setAttribute("data-cv-entry","");
                break;
            }
        }
        if (adjusted) return;
        const bounds = main.getBoundingClientRect();
        for (let node = footer; node && node.contains(editor);) {
            const rect = node.getBoundingClientRect();
            const css = getComputedStyle(node);
            if (rect.width < bounds.width * .55) break;
            if (parseFloat(css.paddingLeft) > 28 && rect.left < bounds.left + 24) {
                node.setAttribute("data-cv-gutter","padding");
                adjusted = node;
                break;
            }
            if (rect.left > bounds.left + 28 && node.parentElement.getBoundingClientRect().left < bounds.left + 24) {
                node.setAttribute("data-cv-gutter","margin");
                adjusted = node;
                break;
            }
            node = Array.from(node.children).find(child => child.contains(editor)) as HTMLElement;
        }
    }

    // Business Web centers the history independently of the composer. Measure
    // the actual bubble inside each row, including both levels of indentation.
    const adjustedRows = new Set<HTMLElement>();
    // A participant avatar can be outside the translated message wrapper.
    // Preserve the native group gutter, including consecutive messages without photos.
    function hasParticipantGutter(main: HTMLElement) {
        if (main.querySelector([
            '[data-id*="@g.us"]', 'header [data-icon*="group"]',
            '[role="row"] [data-testid="author-name"]', '[role="row"] [data-testid="avatar"]',
            '[role="row"] [data-icon*="default-user"]'
        ].join(","))) return true;

        // Some Business layouts use opaque row IDs and unlabelled avatar images.
        for (const image of main.querySelectorAll('[role="row"] img, [role="row"] [role="img"]')) {
            const rect = image.getBoundingClientRect();
            if (rect.width < 24 || rect.width > 44 || Math.abs(rect.width - rect.height) > 2) continue;
            const row = image.closest('[role="row"]');
            const frame = row.getBoundingClientRect();
            const shifted = image.closest<HTMLElement>("[data-cv-in]");
            const offset = shifted ? parseFloat(shifted.style.getPropertyValue("--cv-inset")) : 0;
            const left = rect.left - offset - frame.left;
            if (left >= -2 && left < 52 && frame.width > 160) return true;
        }
        return false;
    }

    function sizeParticipants(main: HTMLElement) {
        let found = false;
        for (const button of main.querySelectorAll<HTMLElement>('[role="button"]')) {
            const size = button.offsetWidth;
            const participant = size >= 24 && size <= 44 && Math.abs(button.offsetHeight - size) <= 2 &&
                !button.closest("header, footer") && getComputedStyle(button).position === "sticky";
            if (participant) found = true;
            if (participant && size <= 36 && button.querySelector('img, svg, [role="img"], [data-icon]')) {
                const scale = String(Math.min(36, size + 8) / size);
                if (button.style.getPropertyValue("--cv-avatar-scale") !== scale) {
                    button.style.setProperty("--cv-avatar-scale", scale);
                    button.setAttribute("data-cv-participant", "");
                }
            } else if (button.hasAttribute("data-cv-participant")) {
                button.removeAttribute("data-cv-participant");
                button.style.removeProperty("--cv-avatar-scale");
            }
        }
        return found;
    }

    function alignIncoming() {
        const main = document.getElementById("main");
        const footer = main?.querySelector("footer");
        const active = new Map<HTMLElement,number>();
        if (footer && main && !sizeParticipants(main) && !hasParticipantGutter(main)) {
            const bounds = main.getBoundingClientRect();
            let target = bounds.left + 24;
            for (let el = footer.querySelector<HTMLElement>('[contenteditable="true"]');
                 el && el !== footer; el = el.parentElement) {
                const rect = el.getBoundingClientRect();
                if (rect.width > bounds.width / 2 && parseFloat(getComputedStyle(el).borderRadius) >= 18) {
                    target = rect.left;
                    break;
                }
            }
            for (const row of main.querySelectorAll<HTMLElement>('[role="row"] > [data-id], .message-in')) {
                if (row.matches(".message-out") || row.querySelector(".message-out, .message-in")) continue;
                const frame = row.getBoundingClientRect();
                if (frame.bottom < bounds.top - 200 || frame.top > bounds.bottom + 200) continue;
                const previous = adjustedRows.has(row) ? parseFloat(row.style.getPropertyValue("--cv-inset")) : 0;
                let bubble: HTMLElement = row.matches(".message-in") ? row : null;
                if (!bubble) {
                    // The message box is a rounded child of the full-width flex line.
                    for (const child of row.querySelectorAll<HTMLElement>(":scope > div > div > div > div")) {
                        const rect = child.getBoundingClientRect();
                        if (rect.width < 16 || rect.width > frame.width * .95 || rect.height < 16) continue;
                        if (parseFloat(getComputedStyle(child).borderBottomLeftRadius) > 0) {
                            bubble = child;
                            break;
                        }
                    }
                }
                if (!bubble) continue;
                const box = bubble.getBoundingClientRect();
                const original = box.left - previous;
                // Skip centered status notices and right-aligned outgoing messages.
                if (original > bounds.left + bounds.width / 2 ||
                    original - (frame.left - previous) > Math.min(130,frame.width * .24) ||
                    box.right - previous > frame.right - previous - 8 && bubble !== row) continue;
                const delta = Math.min(0, Math.round(target - original));
                if (delta) active.set(row,delta);
            }
        }
        for (const row of adjustedRows) if (!active.has(row)) {
            row.removeAttribute("data-cv-in");
            row.style.removeProperty("--cv-inset");
            adjustedRows.delete(row);
        }
        for (const [row,delta] of active) {
            if (row.style.getPropertyValue("--cv-inset") !== delta + "px") {
                row.style.setProperty("--cv-inset",delta + "px");
                row.setAttribute("data-cv-in","");
            }
            adjustedRows.add(row);
        }
    }

    const fullScreen = matchMedia("(display-mode: fullscreen)");
    function activeColumn(rail: HTMLElement, columns: Set<HTMLElement>) {
        if (document.fullscreenElement || fullScreen.matches) return null;
        const rect = rail.getBoundingClientRect();
        const tools = document.getElementById("covenant-tools");
        for (const fraction of [0.5, 0.25, 0.8]) {
            const front = document.elementsFromPoint(rect.right + 32,
                rect.top + rect.height * fraction).find(el => el !== tools && el !== bar);
            if (!front) continue;
            for (const column of columns) if (column.contains(front)) return column;
        }
        return null;
    }
    function suspendControls() {
        // Navigation stays usable even when another tab replaces the chat DOM.
        const rail = findNavigationRail();
        const r = rail?.getBoundingClientRect();
        const keepMenu = !!r && !document.fullscreenElement && !fullScreen.matches &&
            [0.1,0.5,0.9].some(y => rail.contains(document.elementsFromPoint(
                r.left + r.width / 2, r.top + r.height * y
            ).find(el => el.id !== "covenant-tools")));
        if (drag) {
            const {id,initial} = drag;
            drag = undefined;
            preferred = initial;
            if (bar.hasPointerCapture(id)) bar.releasePointerCapture(id);
        }
        bar.hidden = true;
        document.documentElement.toggleAttribute("data-cv-covered", !keepMenu);
        window.dispatchEvent(new Event("covenant-position"));
    }

    function layout() {
        alignComposer();
        alignIncoming();
        const rail = findNavigationRail();
        const columns = rail ? columnsFor(rail) : new Set<HTMLElement>();
        const next = rail && activeColumn(rail, columns);
        // A viewer can cover the sidebar without removing it. Keep its layout underneath.
        if (!next && panel?.isConnected) {
            suspendControls();
            return;
        }
        if (next !== panel) {
            panel?.removeAttribute("data-cv-list");
            observer.disconnect();
            panel = next;
            if (panel) {
                panel.setAttribute("data-cv-list","");
                observer.observe(panel);
                observer.observe(rail.parentElement);
            }
        }
        if (!panel) {
            clearWidth();
            updateBadges(null);
            suspendControls();
            return;
        }
        document.documentElement.removeAttribute("data-cv-covered");
        const available = rail.parentElement.getBoundingClientRect().right - rail.getBoundingClientRect().right;
        max = Math.min(660, Math.floor(available - 400));
        const side = panel.querySelector<HTMLElement>('#pane-side, [data-testid="chat-list"]');
        const avatars = !!side && document.documentElement.hasAttribute("data-cv-avatars");
        const width = avatars ? "76px" : Math.min(max, Math.max(min, preferred)) + "px";
        if ((preferred || avatars) && max >= min) {
            for (const column of resized) if (!columns.has(column)) {
                resetColumn(column);
                resized.delete(column);
            }
            for (const column of columns) {
                if (column.style.getPropertyValue("--covenant-width") !== width)
                    column.style.setProperty("--covenant-width", width);
                column.setAttribute("data-covenant-width", "");
                resized.add(column);
            }
        } else clearWidth();
        const rect = panel.getBoundingClientRect();
        if (rect.right >= innerWidth - 10) { bar.hidden = true; return; }
        Object.assign(bar.style, { left: rect.right - 5 + "px", top: rect.top + "px", height: rect.height + "px" });
        bar.setAttribute("aria-valuemax", String(max));
        bar.setAttribute("aria-valuenow", String(Math.round(rect.width)));
        bar.hidden = avatars || max < min;
        if (avatars) centerAvatars(side);
        updateBadges(avatars ? side : null);
        window.dispatchEvent(new Event("covenant-position"));
    }

    function save() {
        try {
            if (preferred) localStorage.setItem(key, String(preferred));
            else localStorage.removeItem(key);
        } catch {}
    }
    function adjust(width: number) {
        preferred = Math.min(max, Math.max(min, Math.round(width)));
        layout();
    }
    bar.addEventListener("pointerdown", e => {
        if (e.button !== 0 || drag) return;
        e.preventDefault();
        e.stopPropagation();
        bar.setPointerCapture(e.pointerId);
        drag = { id: e.pointerId, offset: panel.getBoundingClientRect().right - e.clientX, initial: preferred };
    }, true);
    window.addEventListener("pointermove", e => {
        if (drag?.id === e.pointerId && panel && !bar.hidden)
            adjust(e.clientX + drag.offset - panel.getBoundingClientRect().left);
    }, true);
    bar.onpointercancel = () => {
        if (drag) preferred = drag.initial;
        drag = undefined;
        layout();
    };
    bar.onlostpointercapture = () => {
        if (drag) save();
        drag = undefined;
    };
    bar.ondblclick = () => {
        preferred = 0;
        layout();
        save();
    };
    bar.onkeydown = e => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        e.stopPropagation();
        adjust(panel.offsetWidth + (e.key === "ArrowLeft" ? -10 : 10));
        save();
    };
    let frame = 0;
    function schedule() {
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; layout(); });
    }
    const observer = new ResizeObserver(schedule);
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    document.addEventListener("load", e => {
        if (e.target instanceof HTMLImageElement && e.target.closest("#pane-side, #main [role=row]")) schedule();
    }, true);
    fullScreen.addEventListener("change", schedule);
    document.addEventListener("fullscreenchange", schedule);
    document.addEventListener("transitionend", schedule, true);
    document.addEventListener("animationend", schedule, true);
    document.addEventListener("click", schedule, true);
    document.addEventListener("keyup", schedule, true);
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", e => {
        if (e.target instanceof Element && e.target.closest("#main")) schedule();
    }, true);
    window.addEventListener("covenant-layout", layout);
    layout();
}

function initOptimizations() {
    contextBridge.executeInMainWorld({func: installWebRTCShield});
    installCtrlArrowVisualNavigationFix();
    installPdfClickController();
    installChatDivider();
    if (location.origin === "https://web.whatsapp.com" && window === window.top) installCovenant();
}

if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", initOptimizations);
} else {
    initOptimizations();
}

window.addEventListener("message", e => {
    if (e.source === window && e.origin === "https://web.whatsapp.com" && e.data === "covenant-notification-click") ipcRenderer.send("notification-click");
});
contextBridge.executeInMainWorld({func: overrideNotification});
handleChromeVersionBug();

async function installCovenant() {
    let prefs = await ipcRenderer.invoke("covenant");
    if (!prefs) return;
    const host = document.createElement("div");
    host.id = "covenant-tools";
    host.style.cssText = "position:fixed;display:none;align-items:center;justify-content:center;width:40px;height:40px;z-index:2147483646";
    document.body.append(host);
    const root = host.attachShadow({ mode: "closed" });
    const css = new CSSStyleSheet();
    css.replaceSync(`
        :host{font:14px/1.35 system-ui,sans-serif}
        *{box-sizing:border-box} [hidden]{display:none!important}
        button,select{color:inherit;font:inherit;cursor:pointer;background:none;border:0}
        button{display:flex;align-items:center;justify-content:center}
        button:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
        #launch,.back{width:40px;height:40px;border-radius:50%;padding:4px}
        #launch:hover,#launch[aria-expanded=true],.back:hover,.row:hover,summary:hover{background:var(--hover)}
        img{display:block;width:32px;height:32px;object-fit:contain}
        section{position:fixed;z-index:2147483646;overflow:auto;overscroll-behavior:contain;
            color:var(--fg);background:var(--bg);border-right:1px solid var(--line);text-align:left}
        header{position:sticky;top:0;background:var(--bg);display:flex;align-items:center;
            padding:12px;gap:10px;z-index:1;border-bottom:1px solid var(--line)}
        h2{font-size:21px;font-weight:600;margin:0}
        h3{color:var(--accent);font-size:13px;font-weight:600;margin:19px 20px 6px}
        .row{width:100%;text-align:left;display:flex;align-items:center;justify-content:space-between;
            padding:12px 20px;gap:12px;font-size:15px}
        small,p{font-size:12px;line-height:1.45;color:var(--muted);display:block;margin:4px 0 0}
        .switch{width:36px;height:21px;border-radius:20px;background:#879197;flex:none;padding:3px}
        .switch:after{content:"";display:block;width:15px;height:15px;border-radius:50%;background:white;transition:transform .15s}
        [aria-checked=true] .switch{background:var(--accent)}
        [aria-checked=true] .switch:after{transform:translateX(15px)}
        select{background:var(--bg);padding:7px;border:1px solid var(--line);border-radius:9px}
        .colors{display:flex;gap:12px;padding:8px 21px 14px}
        .colors button{width:28px;height:28px;border-radius:50%;color:white;font-weight:bold}
        details{margin:12px 0;border-top:1px solid var(--line)}
        summary{cursor:pointer;padding:16px 20px}
        p{padding:0 20px 12px} a{color:var(--accent)} .back{font-size:24px}
        #error{color:#d74242}
    `);
    root.adoptedStyleSheets = [css];
    function make<K extends keyof HTMLElementTagNameMap>(tag: K, parent: Node, text = "") {
        const el = document.createElement(tag);
        if (text) el.textContent = text;
        parent.appendChild(el);
        return el;
    }
    const launch = make("button",root);
    launch.id = "launch";
    launch.title = "Covenant";
    launch.setAttribute("aria-label","Covenant");
    launch.setAttribute("aria-expanded","false");
    const image = make("img",launch);
    image.alt = "";
    image.src = prefs.icon;
    const menu = make("section",root);
    menu.hidden = true;
    menu.setAttribute("aria-label","Covenant");
    const head = make("header",menu);
    const back = make("button",head,"←");
    back.className = "back";
    back.title = "Voltar";
    make("h2",head,"Covenant");
    const error = make("p",menu);
    error.id = "error";
    error.hidden = true;
    const controls = new Map<string,HTMLButtonElement>();
    async function change(key:string,value:unknown) {
        try {
            prefs = await ipcRenderer.invoke("covenant",key,value);
            error.hidden = true;
            render();
        } catch {
            error.textContent = "Não foi possível salvar essa opção. Verifique as permissões do sistema.";
            error.hidden = false;
        }
    }
    function toggle(key:string,label:string,hint:string) {
        const btn = make("button",menu);
        btn.className = "row";
        btn.setAttribute("role","switch");
        const title = make("span",btn,label);
        make("small",title,hint);
        make("span",btn).className = "switch";
        btn.onclick = e => { if (e.isTrusted) change(key,!prefs[key]); };
        controls.set(key,btn);
    }
    make("h3",menu,"Conversas");
    toggle("privacy","Modo privacidade","Desfoca contatos e mensagens. Passe o mouse para revelar.");
    toggle("compact","Modo compacto","Mostra mais conversas na lista.");
    toggle("avatars","Só avatares","Recolhe a lista. Use o ícone Covenant para voltar.");
    make("h3",menu,"Aplicativo");
    toggle("pin","Sempre no topo","Mantém esta janela à frente das outras.");
    toggle("startup","Iniciar com o sistema","Abre na bandeja ao entrar no Linux.");
    const line = make("label",menu);
    line.className = "row";
    make("span",line,"Não perturbe");
    const period = make("select",line);
    for (const [value,label] of [["0","Desligado"],["30","30 min"],["60","1 hora"],["480","8 horas"]]) {
        make("option",period,label).value = value;
    }
    period.onchange = e => { if (e.isTrusted) change("minutes",Number(period.value)); };
    const status = make("p",menu);
    ipcRenderer.on("covenant-expired",()=>{prefs.until=0;render();});
    make("h3",menu,"Cor de destaque");
    const colors = make("div",menu);
    colors.className = "colors";
    for (const [color,label] of [["#008069","Verde"],["#2563eb","Azul"],["#8754cf","Violeta"],["#b56a04","Dourado"]]) {
        const swatch = make("button",colors);
        swatch.title = label;
        swatch.setAttribute("aria-label",label);
        swatch.dataset.color = color;
        swatch.style.backgroundColor = color;
        swatch.onclick = e => { if (e.isTrusted) change("accent",color); };
    }
    const about = make("details",menu);
    make("summary",about,"Sobre o Covenant");
    make("p",about,"WhatsApp Desktop • Covenant " + prefs.version + "\nCliente não oficial para Linux. Desenvolvido por Anderson (Covenant).");

    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets,sheet];
    sheet.replaceSync(`
      html[data-cv-private] :is(#pane-side [role=row],#pane-side [role=listitem],#main [role="row"] > [data-id],#main header):not(:hover){filter:blur(6px)}
      html[data-cv-compact] #pane-side{zoom:.84}
      html[data-cv-avatars] [data-cv-list]{overflow:hidden!important}
      html[data-cv-avatars] #side{width:100%!important;min-width:0!important;overflow:hidden!important}
      html[data-cv-avatars] [data-cv-list]:has(#pane-side) > :not(#pane-side):not(:has(#pane-side)),
      html[data-cv-avatars] [data-cv-list] :has(#pane-side) > :not(#pane-side):not(:has(#pane-side)){display:none!important}
      html[data-cv-avatars] [data-cv-list] :has(#pane-side){min-height:0!important;flex:1 1 auto!important}
      html[data-cv-avatars] #pane-side{overflow-x:hidden!important;scrollbar-width:thin;min-width:0!important;flex:1 1 auto!important}
      html[data-cv-avatars] #pane-side :is([role=row],[role=listitem]){
          min-width:340px!important;translate:var(--cv-shift, -12px) 0!important
      }
      html[data-cv-avatars] #pane-side [role=gridcell] ~ [role=gridcell]{visibility:hidden!important}
      html[data-cv-avatars] #pane-side [data-cv-unread]::after{
          content:attr(data-cv-unread);position:absolute;z-index:4;pointer-events:none;
          left:calc(var(--cv-edge) - var(--cv-shift, -12px));transform:translateX(-100%);
          top:calc(50% - 30px);box-sizing:border-box;display:grid;place-items:center;
          min-width:22px;height:22px;padding:0 4px;border-radius:18px;
          background:#00875a;color:white;border:2px solid var(--panel-background,#fff);
          font:700 11px/1 system-ui,sans-serif;letter-spacing:0;
      }
      html[data-cv-avatars] #pane-side [data-cv-unread=""]::after{
          min-width:13px;height:13px;padding:0
      }
      #covenant-divider::before,#covenant-divider::after{background:var(--cv-accent)!important}
      #pane-side [aria-selected=true]{background:color-mix(in srgb,var(--cv-accent) 14%,transparent)!important}
    `);
    function render() {
        const html = document.documentElement;
        for (const [key,btn] of controls) btn.setAttribute("aria-checked",String(prefs[key]));
        html.toggleAttribute("data-cv-private",prefs.privacy);
        html.toggleAttribute("data-cv-compact",prefs.compact);
        html.toggleAttribute("data-cv-avatars",prefs.avatars);
        html.style.setProperty("--cv-accent",prefs.accent);
        host.style.setProperty("--accent",prefs.accent);
        for (const swatch of colors.querySelectorAll("button")) {
            const active = swatch.dataset.color === prefs.accent;
            swatch.textContent = active ? "✓" : "";
            swatch.setAttribute("aria-pressed",String(active));
        }
        const minutes = (prefs.until-Date.now())/60000;
        period.value = minutes <= 0 ? "0" : minutes <= 30 ? "30" : minutes <= 60 ? "60" : "480";
        status.textContent = "Silencia notificações e todo o áudio desta janela" +
            (minutes>0 ? " até " + new Date(prefs.until).toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"}) : "") + ".";
        window.dispatchEvent(new Event("covenant-layout"));
        position();
    }
    function position() {
        if (document.documentElement.hasAttribute("data-cv-covered")) {
            menu.hidden = true;
            launch.setAttribute("aria-expanded","false");
            host.style.display = "none";
            return;
        }
        const panel = document.querySelector<HTMLElement>("[data-cv-list]");
        const rail = panel?.parentElement.querySelector<HTMLElement>(":scope > header") || findNavigationRail();
        if (!rail) { host.style.display = "none"; return; }
        // Keep the native horizontal header and its nested toolbar untouched.
        // Place the launcher in the largest free interval between native controls.
        const box = rail.getBoundingClientRect();
        const occupied = Array.from(rail.querySelectorAll(
            'button, a, [role="button"], [role="tab"], [tabindex], [data-icon], img, svg'
        ), el => el.getBoundingClientRect()).filter(r =>
            r.width > 0 && r.height > 0 && r.height <= 100 && r.right > box.left &&
            r.left < box.right && r.bottom > box.top && r.top < box.bottom
        ).sort((a,b) => a.top - b.top);
        let end = box.top, gap = 0, top = end;
        for (const r of [...occupied, {top:box.bottom, bottom:box.bottom}]) {
            if (r.top - end > gap) {
                gap = r.top - end;
                top = end;
            }
            end = Math.max(end,r.bottom);
        }
        const fits = box.width >= 40 && gap >= 48;
        host.style.display = fits || !menu.hidden ? "flex" : "none";
        launch.style.display = fits ? "flex" : "none";
        host.style.left = Math.round(box.left + (box.width - 40)/2) + "px";
        host.style.top = Math.round(top + Math.min(12,(gap - 40)/2)) + "px";
        const bounds = panel?.getBoundingClientRect() ??
            {left:box.right, top:box.top, height:box.height, width:400};
        const bg = getComputedStyle(panel || rail).backgroundColor;
        const rgb = bg.match(/\d+/g)?.map(Number);
        const dark = rgb && rgb.length === 3 ? rgb[0] < 125 : document.body.classList.contains("dark") || matchMedia("(prefers-color-scheme: dark)").matches;
        for (const [key,value] of Object.entries(dark ?
            {bg:"#161717",fg:"#fafafa",muted:"#abb4b8",line:"#333638",hover:"#ffffff10"} :
            {bg:"#fff",fg:"#161717",muted:"#626b70",line:"#e9edef",hover:"#f5f6f6"})) host.style.setProperty("--"+key,value);
        Object.assign(menu.style,{left:bounds.left+"px",top:bounds.top+"px",height:bounds.height+"px",
            width:Math.min(innerWidth-bounds.left,Math.max(330,bounds.width))+"px"});
    }
    function open(show:boolean) {
        menu.hidden = !show;
        launch.setAttribute("aria-expanded",String(show));
        position();
        (show ? back : launch).focus();
    }
    launch.onclick = () => open(menu.hidden);
    back.onclick = () => open(false);
    window.addEventListener("keydown",e=>{
        if (document.documentElement.hasAttribute("data-cv-covered")) return;
        if (e.ctrlKey && e.shiftKey && e.code === "Comma") {
            e.preventDefault();
            e.stopPropagation();
            open(menu.hidden);
            return;
        }
        if (!menu.hidden && e.key==="Escape") {e.stopPropagation();open(false);}
    },true);
    document.addEventListener("pointerdown",e=>{
        if (!menu.hidden && !e.composedPath().includes(host)) open(false);
    },true);
    window.addEventListener("covenant-position",position);
    render();
}
