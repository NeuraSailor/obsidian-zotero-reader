/**
 * Stand-ins for the handful of Obsidian APIs the Markdown annotation
 * modules import — just enough for the regression harness to run the real
 * controller, popups and annotations pane in a plain browser page.
 * Layout comes from Obsidian's own stylesheet, which the harness loads.
 */

/** Lucide paths of the icons the annotation UI asks for. */
const ICONS: Record<string, string> = {
    eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
    "eye-off":
        '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
    "panel-right":
        '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
    trash:
        '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    tag: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
};

export function setIcon(el: HTMLElement, icon: string): void {
    const path = ICONS[icon] ?? "";
    el.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="svg-icon lucide">${path}</svg>`;
}

export class Notice {
    constructor(public message: string | DocumentFragment, timeout?: number) {
        const el = document.createElement("div");
        el.className = "notice";
        el.textContent = typeof message === "string" ? message : "";
        document.body.append(el);
        setTimeout(() => el.remove(), timeout ?? 5000);
    }
}

export class MenuItem {
    readonly dom: HTMLElement;

    constructor(private readonly menu: Menu) {
        this.dom = document.createElement("div");
        this.dom.className = "menu-item";
        this.dom.append(
            Object.assign(document.createElement("div"), { className: "menu-item-icon" }),
            Object.assign(document.createElement("div"), { className: "menu-item-title" }),
        );
    }

    setTitle(title: string | DocumentFragment): this {
        const el = this.dom.querySelector(".menu-item-title")!;
        if (typeof title === "string") el.textContent = title;
        else el.append(title);
        return this;
    }

    setIcon(icon: string): this {
        setIcon(this.dom.querySelector(".menu-item-icon")!, icon);
        return this;
    }

    onClick(callback: () => void): this {
        this.dom.addEventListener("click", () => {
            callback();
            this.menu.hide();
        });
        return this;
    }
}

export class Menu {
    readonly el: HTMLElement;

    constructor() {
        this.el = document.createElement("div");
        this.el.className = "menu";
    }

    addItem(callback: (item: MenuItem) => unknown): this {
        const item = new MenuItem(this);
        callback(item);
        this.el.append(item.dom);
        return this;
    }

    addSeparator(): this {
        this.el.append(Object.assign(document.createElement("div"), { className: "menu-separator" }));
        return this;
    }

    showAtPosition(position: { x: number; y: number }): void {
        document.body.append(this.el);
        this.el.style.left = `${Math.round(position.x)}px`;
        this.el.style.top = `${Math.round(position.y)}px`;
        // Like Obsidian: any press elsewhere closes the menu.
        setTimeout(() => {
            document.addEventListener(
                "mousedown",
                () => this.hide(),
                { capture: true, once: true },
            );
        }, 0);
    }

    hide(): void {
        this.el.remove();
    }
}

/** The controller only reads its view; the harness passes a plain object. */
export class MarkdownView {}

/** Base of the annotations pane view: `contentEl` is all it needs. */
export class ItemView {
    app?: unknown;

    constructor(private readonly leaf: { containerEl: HTMLElement }) {}

    get contentEl(): HTMLElement {
        return this.leaf.containerEl;
    }
}
