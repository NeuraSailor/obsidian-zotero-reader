// Unit tests for the annotation store's handling of the sidecar file
// (what it takes over, what it leaves alone, what it drops). No DOM needed.
// Run via `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";

import { AnnotationStore } from "../src/markdown/annotation-store.ts";

const STAMP = "2026-01-01T00:00:00.000Z";

const annotation = (id, type, position, extra = {}) => ({
    id,
    type,
    color: "#ffd400",
    sortIndex: "",
    pageLabel: "",
    text: "",
    comment: "",
    tags: [],
    dateCreated: STAMP,
    dateModified: STAMP,
    authorName: "",
    position,
    ...extra,
});

const textQuote = (text, line) => ({
    type: "TextQuote",
    fragments: [{ line, text, offset: 0 }],
});

/** A sidecar file in memory, with the store's load/save interface in front. */
function sidecar(initial) {
    let content = structuredClone(initial);
    const writes = [];
    return {
        writes,
        io: {
            load: async () => structuredClone(content),
            save: async (list) => {
                content = structuredClone(list);
                writes.push(content.map((ann) => ann.id));
            },
        },
        ids: () => content.map((ann) => ann.id),
        get: () => content,
    };
}

const win = { setTimeout, clearTimeout };

const open = (path, file) => AnnotationStore.open(path, file.io, win);

test("anchors of earlier versions are dropped from the file at once", async () => {
    const file = sidecar([
        annotation("OLD01", "highlight", {
            type: "CssSelector",
            value: "#zr-abc",
            refinedBy: [],
        }),
        annotation("OLD02", "note", undefined),
        annotation("OWN01", "highlight", textQuote("变压器是利用电磁感应原理", 2)),
    ]);
    const store = await open("notes/电机学.md", file);
    assert.deepEqual(store.list().map((ann) => ann.id), ["OWN01"]);
    // Gone from the file when it was opened, not at the first edit.
    assert.deepEqual(file.ids(), ["OWN01"]);
    assert.equal(file.writes.length, 1);
    store.dispose();
});

test("page annotations that share the file are neither shown nor lost", async () => {
    const pdf = annotation("PDF01", "highlight", { pageIndex: 4, rects: [[1, 2, 3, 4]] }, {
        text: "PDF 里的一段话",
        comment: "PDF 上的评论",
    });
    const file = sidecar([pdf, annotation("OWN01", "underline", textQuote("油箱：容纳绝缘油", 8))]);
    const store = await open("课本/电机学.md", file);
    assert.deepEqual(store.list().map((ann) => ann.id), ["OWN01"]);
    assert.equal(store.get("PDF01"), undefined);
    // Nothing to drop: the file is not touched on open.
    assert.equal(file.writes.length, 0);
    assert.deepEqual(file.ids(), ["PDF01", "OWN01"]);
    // The next save of the note's own annotations writes the page back as it was.
    store.add(
        annotation("OWN02", "note", {
            type: "BlockAnchor",
            block: "本章介绍变压器的基本原理与等效电路",
            line: 6,
            x: 0.5,
            y: 0.5,
        }),
    );
    await store.flush();
    assert.deepEqual([...file.ids()].sort(), ["OWN01", "OWN02", "PDF01"]);
    assert.deepEqual(file.get().find((ann) => ann.id === "PDF01"), pdf);
    store.dispose();
});
